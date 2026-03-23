/**
 * RAG Pipeline — Type Definitions
 *
 * Types for the Retrieval-Augmented Generation system that enables
 * semantic search across codebases and documents.
 */

/** A chunk of text extracted from a file */
export interface Chunk {
  /** Unique ID for this chunk */
  id: string;
  /** Source file path (absolute) */
  filePath: string;
  /** Start line number (1-based) in source file */
  startLine: number;
  /** End line number (1-based, inclusive) */
  endLine: number;
  /** The actual text content */
  content: string;
  /** Type of chunk for context */
  type: ChunkType;
  /** Optional symbol name (function/class/export name) */
  symbol?: string;
  /** Language of the source file */
  language: string;
  /** Hash of content for change detection */
  contentHash: string;
}

export type ChunkType =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'import'
  | 'export'
  | 'comment'
  | 'block'       // generic code block
  | 'paragraph'   // markdown/text paragraph
  | 'heading'     // markdown heading + content
  | 'page'        // PDF page
  | 'section'     // document section (heading + content)
  | 'full-file';  // small files kept whole

/** Metadata about an indexed project/directory */
export interface IndexMetadata {
  /** Root directory path */
  rootPath: string;
  /** Human-readable project name */
  name: string;
  /** When the index was last fully rebuilt */
  lastFullIndex: string;
  /** When the index was last incrementally updated */
  lastUpdate: string;
  /** Total number of files indexed */
  fileCount: number;
  /** Total number of chunks */
  chunkCount: number;
  /** File patterns to include (globs) */
  includePatterns: string[];
  /** File patterns to exclude (globs) */
  excludePatterns: string[];
}

/** A file's indexing state for incremental updates */
export interface FileState {
  /** Absolute file path */
  filePath: string;
  /** File modification time (ISO string) */
  mtime: string;
  /** File size in bytes */
  size: number;
  /** Number of chunks from this file */
  chunkCount: number;
  /** Content hash for change detection */
  hash: string;
}

/** A search result with relevance scoring */
export interface SearchResult {
  /** The matched chunk */
  chunk: Chunk;
  /** Relevance score (0-1, higher is better) */
  score: number;
  /** Which terms matched */
  matchedTerms: string[];
}

/** BM25 term statistics for a single term in the corpus */
export interface TermStats {
  /** Number of documents containing this term */
  docFreq: number;
  /** Inverse document frequency (pre-computed) */
  idf: number;
}

/** Per-document term frequency data */
export interface DocTermFreqs {
  /** chunk ID */
  chunkId: string;
  /** term → frequency count */
  termFreqs: Map<string, number>;
  /** Total tokens in this document */
  docLength: number;
}

/** Configuration for the RAG pipeline */
export interface RagConfig {
  /** Max lines for a single chunk (default: 60) */
  maxChunkLines: number;
  /** Overlap lines between adjacent chunks (default: 5) */
  overlapLines: number;
  /** Max file size in bytes to index (default: 1MB) */
  maxFileSize: number;
  /** Small file threshold — files below this are kept whole (default: 50 lines) */
  smallFileLines: number;
  /** Number of search results to return (default: 10) */
  topK: number;
  /** BM25 k1 parameter (term frequency saturation) */
  bm25K1: number;
  /** BM25 b parameter (document length normalization) */
  bm25B: number;
}

/** Default RAG configuration */
export const DEFAULT_RAG_CONFIG: RagConfig = {
  maxChunkLines: 60,
  overlapLines: 5,
  maxFileSize: 1_048_576, // 1MB
  smallFileLines: 50,
  topK: 10,
  bm25K1: 1.5,
  bm25B: 0.75,
};

/** File extensions and their language mappings */
export const LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.java': 'java',
  '.rs': 'rust',
  '.go': 'go',
  '.rb': 'ruby',
  '.php': 'php',
  '.cs': 'csharp',
  '.cpp': 'cpp',
  '.c': 'c',
  '.h': 'c',
  '.hpp': 'cpp',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.scala': 'scala',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.txt': 'text',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.xml': 'xml',
  '.html': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.sql': 'sql',
  '.graphql': 'graphql',
  '.proto': 'protobuf',
  '.dockerfile': 'dockerfile',
  '.tf': 'terraform',
  '.hcl': 'terraform',
  '.pdf': 'pdf',
  '.docx': 'docx',
};

/** Default exclude patterns for indexing */
export const DEFAULT_EXCLUDES = [
  'node_modules', '.git', 'dist', 'build', '.next',
  '__pycache__', '.pytest_cache', 'venv', '.venv',
  'target', '.gradle', '.idea', '.vscode',
  'coverage', '.nyc_output', 'release',
  '*.min.js', '*.min.css', '*.map',
  '*.lock', 'package-lock.json',
  '*.png', '*.jpg', '*.jpeg', '*.gif', '*.svg', '*.ico',
  '*.woff', '*.woff2', '*.ttf', '*.eot',
  '*.zip', '*.tar', '*.gz',
  '*.bin', '*.dylib', '*.so', '*.dll', '*.exe',
  '.DS_Store', 'Thumbs.db',
];
