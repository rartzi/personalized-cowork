/**
 * RAG Pipeline — Indexer
 *
 * Orchestrates the full indexing pipeline:
 *   scan files → filter → read → chunk → index → persist
 *
 * Supports:
 * - Full re-index of a directory
 * - Incremental updates (only re-index changed files)
 * - Configurable include/exclude patterns
 */

import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  Chunk, FileState, IndexMetadata, RagConfig, DEFAULT_RAG_CONFIG, DEFAULT_EXCLUDES,
  LANGUAGE_MAP,
} from './rag-types';
import { chunkFile, chunkPdfPages, chunkDocxSections } from './rag-chunker';
import { extractPdfText } from './rag-pdf-extractor';
import { extractDocxText } from './rag-docx-extractor';
import { BM25Engine } from './rag-search';
import { RagStore } from './rag-store';

/** Check if a filename/path matches any of the exclude patterns */
function isExcluded(filePath: string, excludes: string[]): boolean {
  const basename = path.basename(filePath);
  const parts = filePath.split(path.sep);

  for (const pattern of excludes) {
    // Directory name match
    if (!pattern.includes('*') && !pattern.includes('.')) {
      if (parts.includes(pattern)) return true;
    }
    // Glob match (simple: *.ext)
    if (pattern.startsWith('*.')) {
      const ext = pattern.slice(1); // e.g., ".min.js"
      if (basename.endsWith(ext)) return true;
    }
    // Exact basename match
    if (basename === pattern) return true;
  }
  return false;
}

/** Check if a file extension is indexable */
function isIndexable(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  // Index known source code + text files
  if (LANGUAGE_MAP[ext]) return true;
  // Also index common config files without extensions
  const basename = path.basename(filePath);
  const configFiles = [
    'Makefile', 'Dockerfile', 'Procfile', '.env', '.env.example',
    '.gitignore', '.dockerignore', '.eslintrc', '.prettierrc',
    'tsconfig.json', 'package.json', 'Cargo.toml', 'go.mod',
  ];
  return configFiles.includes(basename);
}

/** Compute hash of file content */
function hashFile(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/** Check if a file is a PDF (needs special binary handling) */
function isPdfFile(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.pdf';
}

/** Check if a file is a Word document (needs special binary handling) */
function isDocxFile(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.docx';
}

/** Check if a file needs binary extraction (PDF or DOCX) */
function isBinaryDocument(filePath: string): boolean {
  return isPdfFile(filePath) || isDocxFile(filePath);
}

/** Max file size for PDFs (10MB — they compress well, text is small) */
const PDF_MAX_FILE_SIZE = 10_485_760;

/** Max file size for DOCX (10MB) */
const DOCX_MAX_FILE_SIZE = 10_485_760;

/**
 * Recursively scan a directory for indexable files.
 * Respects exclude patterns and max file size.
 */
async function scanDirectory(
  dirPath: string,
  excludes: string[],
  maxFileSize: number,
): Promise<string[]> {
  const files: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return; // Permission denied or broken symlink
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (isExcluded(fullPath, excludes)) continue;

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && isIndexable(fullPath)) {
        try {
          const stat = await fs.stat(fullPath);
          const sizeLimit = isPdfFile(fullPath) ? PDF_MAX_FILE_SIZE :
                           isDocxFile(fullPath) ? DOCX_MAX_FILE_SIZE : maxFileSize;
          if (stat.size <= sizeLimit) {
            files.push(fullPath);
          }
        } catch {
          // Skip inaccessible files
        }
      }
    }
  }

  await walk(dirPath);
  return files;
}

/**
 * RAG Indexer — the main orchestrator.
 */
export class RagIndexer {
  private store: RagStore;
  private config: RagConfig;

  constructor(store: RagStore, config: RagConfig = DEFAULT_RAG_CONFIG) {
    this.store = store;
    this.config = config;
  }

  /**
   * Index a directory (full or incremental).
   * Returns a summary of what was done.
   */
  async indexDirectory(
    rootPath: string,
    options?: {
      name?: string;
      force?: boolean;
      excludes?: string[];
    },
  ): Promise<{
    filesScanned: number;
    filesIndexed: number;
    filesSkipped: number;
    chunksCreated: number;
    isIncremental: boolean;
    durationMs: number;
  }> {
    const startTime = Date.now();
    const resolvedRoot = path.resolve(rootPath.replace(/^~/, process.env.HOME || ''));
    const projectName = options?.name || path.basename(resolvedRoot);
    const excludes = options?.excludes || DEFAULT_EXCLUDES;
    const force = options?.force || false;

    // Try to load existing index
    let loaded = false;
    if (!force) {
      loaded = await this.store.loadProject(resolvedRoot);
    }

    // Scan directory for files
    const filePaths = await scanDirectory(resolvedRoot, excludes, this.config.maxFileSize);
    const fileStates = this.store.getFileStates(resolvedRoot);

    let filesIndexed = 0;
    let filesSkipped = 0;
    const allChunks: Chunk[] = [];
    const newFileStates = new Map<string, FileState>();

    // Collect existing chunks for files that haven't changed
    const existingEngine = this.store.getEngine(resolvedRoot);
    const existingChunksByFile = new Map<string, Chunk[]>();
    if (loaded && existingEngine && !force) {
      const { chunks } = existingEngine.serialize();
      for (const chunk of chunks) {
        if (!existingChunksByFile.has(chunk.filePath)) {
          existingChunksByFile.set(chunk.filePath, []);
        }
        existingChunksByFile.get(chunk.filePath)!.push(chunk);
      }
    }

    // Process each file
    for (const filePath of filePaths) {
      try {
        const stat = await fs.stat(filePath);
        const mtime = stat.mtime.toISOString();
        const prevState = fileStates.get(filePath);

        // Check if file has changed (incremental mode)
        if (!force && prevState && prevState.mtime === mtime && prevState.size === stat.size) {
          // File unchanged — reuse existing chunks
          const cached = existingChunksByFile.get(filePath);
          if (cached) {
            allChunks.push(...cached);
            newFileStates.set(filePath, prevState);
            filesSkipped++;
            continue;
          }
        }

        // Read and chunk the file (PDF vs text)
        let chunks: Chunk[];

        if (isPdfFile(filePath)) {
          // PDF: binary extraction → page-level chunking
          try {
            const extraction = await extractPdfText(filePath);
            chunks = chunkPdfPages(filePath, extraction.pages, extraction.metadata, this.config);
            // For hash, use a summary string (avoid reading entire binary)
            const hashInput = `pdf:${extraction.totalPages}:${stat.size}:${stat.mtime.toISOString()}`;
            newFileStates.set(filePath, {
              filePath,
              mtime,
              size: stat.size,
              chunkCount: chunks.length,
              hash: hashFile(hashInput),
            });
          } catch (e) {
            console.warn(`RAG: Failed to extract PDF ${filePath}:`, e);
            continue; // Skip unreadable PDFs
          }
        } else if (isDocxFile(filePath)) {
          // Word: binary extraction → section-level chunking
          try {
            const extraction = await extractDocxText(filePath);
            chunks = chunkDocxSections(filePath, extraction.elements, extraction.metadata, this.config);
            const hashInput = `docx:${extraction.paragraphCount}:${stat.size}:${stat.mtime.toISOString()}`;
            newFileStates.set(filePath, {
              filePath,
              mtime,
              size: stat.size,
              chunkCount: chunks.length,
              hash: hashFile(hashInput),
            });
          } catch (e) {
            console.warn(`RAG: Failed to extract DOCX ${filePath}:`, e);
            continue; // Skip unreadable DOCX files
          }
        } else {
          // Text files: read as UTF-8 → language-aware chunking
          const content = await fs.readFile(filePath, 'utf-8');
          chunks = chunkFile(filePath, content, this.config);
          newFileStates.set(filePath, {
            filePath,
            mtime,
            size: stat.size,
            chunkCount: chunks.length,
            hash: hashFile(content),
          });
        }

        allChunks.push(...chunks);
        filesIndexed++;
      } catch {
        // Skip files that can't be read
      }
    }

    // Build/rebuild BM25 index
    const engine = new BM25Engine(this.config);
    engine.buildIndex(allChunks);
    this.store.setEngine(resolvedRoot, engine);

    // Update metadata
    const now = new Date().toISOString();
    const meta: IndexMetadata = {
      rootPath: resolvedRoot,
      name: projectName,
      lastFullIndex: force || !loaded ? now : (this.store.getMetadata(resolvedRoot)?.lastFullIndex || now),
      lastUpdate: now,
      fileCount: filePaths.length,
      chunkCount: allChunks.length,
      includePatterns: ['*'],
      excludePatterns: excludes,
    };
    this.store.setMetadata(resolvedRoot, meta);

    // Update file states
    const stateMap = this.store.getFileStates(resolvedRoot);
    stateMap.clear();
    for (const [k, v] of newFileStates) stateMap.set(k, v);

    // Persist to disk
    await this.store.saveProject(resolvedRoot);

    const durationMs = Date.now() - startTime;
    console.log(
      `RAG: Indexed ${resolvedRoot} — ${filesIndexed} files indexed, ` +
      `${filesSkipped} skipped, ${allChunks.length} chunks, ${durationMs}ms`,
    );

    return {
      filesScanned: filePaths.length,
      filesIndexed,
      filesSkipped,
      chunksCreated: allChunks.length,
      isIncremental: loaded && !force,
      durationMs,
    };
  }

  /**
   * Search indexed content by query.
   * If projectRoot is specified, searches only that project.
   * Otherwise, searches all loaded projects.
   */
  search(
    query: string,
    projectRoot?: string,
    topK?: number,
  ): import('./rag-types').SearchResult[] {
    const k = topK || this.config.topK;

    if (projectRoot) {
      const resolved = path.resolve(projectRoot.replace(/^~/, process.env.HOME || ''));
      const engine = this.store.getEngine(resolved);
      if (!engine) {
        throw new Error(`No index found for ${resolved}. Run rag_index first.`);
      }
      return engine.search(query, k);
    }

    // Search all projects
    const { results } = this.store.searchAll(query, k);
    return results;
  }

  /**
   * Get the store instance (for status queries, etc.)
   */
  getStore(): RagStore {
    return this.store;
  }
}
