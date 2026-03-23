/**
 * RAG Pipeline — Tool Definitions & Handlers
 *
 * Exposes the RAG pipeline as MCP tools that the LLM can use:
 * - rag_index: Index a directory/codebase
 * - rag_search: Semantic search across indexed content
 * - rag_status: Show indexing status
 * - rag_read_smart: Enhanced file read that uses RAG for large files
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { RagIndexer } from './rag-indexer';
import { RagStore } from './rag-store';
import { SearchResult, DEFAULT_RAG_CONFIG } from './rag-types';

/** Singleton instances */
let store: RagStore | null = null;
let indexer: RagIndexer | null = null;

/** Lazy-initialize the RAG system */
async function getIndexer(): Promise<RagIndexer> {
  if (!indexer) {
    store = new RagStore();
    await store.init();
    indexer = new RagIndexer(store);
  }
  return indexer;
}

/** Resolve ~ in paths */
function resolvePath(p: string): string {
  if (p.startsWith('~')) {
    return path.resolve(p.replace(/^~/, process.env.HOME || ''));
  }
  return path.resolve(p);
}

// ─── Tool Definitions ─────────────────────────────────────────────

export const RAG_TOOL_DEFINITIONS = [
  {
    name: 'rag_index',
    description: 'Index a directory or codebase for semantic search. Files are chunked intelligently (by function/class for code, by heading for markdown, by page for PDFs, by section for Word documents). After indexing, use rag_search to find relevant code. Supports incremental updates (only re-indexes changed files). Use force=true to rebuild from scratch. PDFs and Word documents (.docx) are automatically extracted and indexed.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Directory path to index (e.g., "~/Documents/code/my-project")',
        },
        name: {
          type: 'string',
          description: 'Human-readable project name (optional, defaults to directory name)',
        },
        force: {
          type: 'boolean',
          description: 'Force full re-index, ignoring cache (default: false)',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'rag_search',
    description: 'Search indexed codebases using natural language or keywords. Returns the most relevant code chunks with file paths and line numbers. Use this INSTEAD of read_file when you need to find specific code in a large codebase. Much more context-efficient than reading entire files. Also searches indexed PDFs and Word documents — returns only the relevant sections, not the entire document.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query — natural language or keywords (e.g., "authentication middleware", "handleSubmit function", "database connection setup")',
        },
        project: {
          type: 'string',
          description: 'Project root path to search in (optional — searches all indexed projects if omitted)',
        },
        topK: {
          type: 'number',
          description: 'Number of results to return (default: 10, max: 30)',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'rag_status',
    description: 'Show the status of all indexed projects, including file counts, chunk counts, and last update time.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
];

// ─── Tool Handlers ────────────────────────────────────────────────

export async function handleRagIndex(args: {
  path: string;
  name?: string;
  force?: boolean;
}): Promise<string> {
  const idx = await getIndexer();
  const resolvedPath = resolvePath(args.path);

  // Verify directory exists
  try {
    const stat = await fs.stat(resolvedPath);
    if (!stat.isDirectory()) {
      return JSON.stringify({ error: `${args.path} is not a directory` });
    }
  } catch {
    return JSON.stringify({ error: `Directory not found: ${args.path}` });
  }

  const result = await idx.indexDirectory(resolvedPath, {
    name: args.name,
    force: args.force,
  });

  return JSON.stringify({
    success: true,
    project: args.name || path.basename(resolvedPath),
    path: resolvedPath,
    ...result,
    message: result.isIncremental
      ? `Incremental update: ${result.filesIndexed} files re-indexed, ${result.filesSkipped} unchanged, ${result.chunksCreated} total chunks (${result.durationMs}ms)`
      : `Full index: ${result.filesIndexed} files indexed, ${result.chunksCreated} chunks created (${result.durationMs}ms)`,
  });
}

export async function handleRagSearch(args: {
  query: string;
  project?: string;
  topK?: number;
}): Promise<string> {
  const idx = await getIndexer();
  const topK = Math.min(args.topK || 10, 30);
  const projectRoot = args.project ? resolvePath(args.project) : undefined;

  try {
    const results = idx.search(args.query, projectRoot, topK);
    return formatSearchResults(results, args.query);
  } catch (err: any) {
    return JSON.stringify({ error: err.message });
  }
}

export async function handleRagStatus(): Promise<string> {
  const idx = await getIndexer();
  const projects = await idx.getStore().listProjects();

  if (projects.length === 0) {
    return JSON.stringify({
      message: 'No projects indexed yet. Use rag_index to index a directory.',
      projects: [],
    });
  }

  return JSON.stringify({
    projects: projects.map(p => ({
      name: p.name,
      path: p.rootPath,
      files: p.fileCount,
      chunks: p.chunkCount,
      lastUpdate: p.lastUpdate,
      lastFullIndex: p.lastFullIndex,
    })),
  });
}

// ─── Result Formatting ────────────────────────────────────────────

/**
 * Format search results for the LLM in a context-efficient way.
 * Shows file path, line range, relevance, and the actual code.
 */
function formatSearchResults(results: SearchResult[], query: string): string {
  if (results.length === 0) {
    return JSON.stringify({
      query,
      results: [],
      message: 'No results found. Try different keywords or index the project first with rag_index.',
    });
  }

  const formatted = results.map((r, i) => {
    // Truncate very long chunks to save context
    const maxContentLength = 2000;
    let content = r.chunk.content;
    if (content.length > maxContentLength) {
      content = content.slice(0, maxContentLength) + '\n... [truncated]';
    }

    return {
      rank: i + 1,
      file: r.chunk.filePath,
      lines: `${r.chunk.startLine}-${r.chunk.endLine}`,
      type: r.chunk.type,
      symbol: r.chunk.symbol || undefined,
      score: Math.round(r.score * 100) / 100,
      matched: r.matchedTerms,
      content,
    };
  });

  return JSON.stringify({ query, resultCount: results.length, results: formatted });
}
