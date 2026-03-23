/**
 * RAG Pipeline — Persistent Store
 *
 * Stores indexed chunks and metadata on disk using JSON files.
 * Uses a simple file-based approach (no SQLite dependency needed).
 *
 * Storage layout:
 *   ~/.az-avatar/rag/
 *     {project-hash}/
 *       metadata.json   — IndexMetadata
 *       chunks.json     — All Chunk objects (the BM25 engine rebuilds from these)
 *       file-states.json — Per-file mtime/hash for incremental updates
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import * as crypto from 'crypto';
import { Chunk, IndexMetadata, FileState } from './rag-types';
import { BM25Engine } from './rag-search';

const RAG_BASE_DIR = path.join(
  process.env.HOME || process.env.USERPROFILE || '.',
  '.az-avatar', 'rag',
);

/** Create a short hash from a project root path to use as directory name */
function projectHash(rootPath: string): string {
  return crypto.createHash('sha256').update(rootPath).digest('hex').slice(0, 12);
}

/** Get the storage directory for a project */
function projectDir(rootPath: string): string {
  return path.join(RAG_BASE_DIR, projectHash(rootPath));
}

/**
 * RAG Store — manages persistence for one or more indexed projects.
 */
export class RagStore {
  /** In-memory BM25 engines per project root path */
  private engines = new Map<string, BM25Engine>();
  /** Loaded metadata per project */
  private metadata = new Map<string, IndexMetadata>();
  /** Loaded file states per project */
  private fileStates = new Map<string, Map<string, FileState>>();

  /**
   * Ensure the base RAG directory exists.
   */
  async init(): Promise<void> {
    await fs.mkdir(RAG_BASE_DIR, { recursive: true });
  }

  /**
   * Load a project index from disk into memory.
   * Returns true if a cached index was found, false if starting fresh.
   */
  async loadProject(rootPath: string): Promise<boolean> {
    const dir = projectDir(rootPath);

    try {
      const metaRaw = await fs.readFile(path.join(dir, 'metadata.json'), 'utf-8');
      const meta: IndexMetadata = JSON.parse(metaRaw);
      this.metadata.set(rootPath, meta);

      const chunksRaw = await fs.readFile(path.join(dir, 'chunks.json'), 'utf-8');
      const chunks: Chunk[] = JSON.parse(chunksRaw);

      const engine = new BM25Engine();
      engine.buildIndex(chunks);
      this.engines.set(rootPath, engine);

      const statesRaw = await fs.readFile(path.join(dir, 'file-states.json'), 'utf-8');
      const statesArr: FileState[] = JSON.parse(statesRaw);
      const stateMap = new Map<string, FileState>();
      for (const s of statesArr) stateMap.set(s.filePath, s);
      this.fileStates.set(rootPath, stateMap);

      console.log(`RAG: Loaded index for ${rootPath} (${chunks.length} chunks, ${meta.fileCount} files)`);
      return true;
    } catch {
      // No cached index — start fresh
      return false;
    }
  }

  /**
   * Save a project index to disk.
   */
  async saveProject(rootPath: string): Promise<void> {
    const dir = projectDir(rootPath);
    await fs.mkdir(dir, { recursive: true });

    const meta = this.metadata.get(rootPath);
    if (meta) {
      await fs.writeFile(path.join(dir, 'metadata.json'), JSON.stringify(meta, null, 2));
    }

    const engine = this.engines.get(rootPath);
    if (engine) {
      const { chunks } = engine.serialize();
      await fs.writeFile(path.join(dir, 'chunks.json'), JSON.stringify(chunks));
    }

    const states = this.fileStates.get(rootPath);
    if (states) {
      await fs.writeFile(
        path.join(dir, 'file-states.json'),
        JSON.stringify([...states.values()]),
      );
    }
  }

  /**
   * Set/update the BM25 engine for a project (after indexing).
   */
  setEngine(rootPath: string, engine: BM25Engine): void {
    this.engines.set(rootPath, engine);
  }

  /**
   * Get the BM25 engine for a project.
   */
  getEngine(rootPath: string): BM25Engine | undefined {
    return this.engines.get(rootPath);
  }

  /**
   * Set/update metadata for a project.
   */
  setMetadata(rootPath: string, meta: IndexMetadata): void {
    this.metadata.set(rootPath, meta);
  }

  /**
   * Get metadata for a project.
   */
  getMetadata(rootPath: string): IndexMetadata | undefined {
    return this.metadata.get(rootPath);
  }

  /**
   * Get file states map for a project.
   */
  getFileStates(rootPath: string): Map<string, FileState> {
    if (!this.fileStates.has(rootPath)) {
      this.fileStates.set(rootPath, new Map());
    }
    return this.fileStates.get(rootPath)!;
  }

  /**
   * List all indexed projects.
   */
  async listProjects(): Promise<IndexMetadata[]> {
    try {
      const entries = await fs.readdir(RAG_BASE_DIR, { withFileTypes: true });
      const projects: IndexMetadata[] = [];

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const metaPath = path.join(RAG_BASE_DIR, entry.name, 'metadata.json');
          const raw = await fs.readFile(metaPath, 'utf-8');
          projects.push(JSON.parse(raw));
        } catch {
          // Skip corrupted entries
        }
      }

      return projects;
    } catch {
      return [];
    }
  }

  /**
   * Delete a project's index from disk and memory.
   */
  async deleteProject(rootPath: string): Promise<void> {
    const dir = projectDir(rootPath);
    this.engines.delete(rootPath);
    this.metadata.delete(rootPath);
    this.fileStates.delete(rootPath);

    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch {
      // Already gone
    }
  }

  /**
   * Search across ALL loaded projects.
   * Results are merged and re-ranked by score.
   */
  searchAll(query: string, topK: number = 10): { results: Array<{ project: string } & import('./rag-types').SearchResult> } {
    const allResults: Array<{ project: string } & import('./rag-types').SearchResult> = [];

    for (const [rootPath, engine] of this.engines) {
      const results = engine.search(query, topK);
      for (const r of results) {
        allResults.push({ project: rootPath, ...r });
      }
    }

    // Sort by score descending
    allResults.sort((a, b) => b.score - a.score);
    return { results: allResults.slice(0, topK) };
  }
}
