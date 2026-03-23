/**
 * RAG Pipeline — BM25 Search Engine
 *
 * Implements BM25 (Best Matching 25) ranking algorithm for text search.
 * BM25 is the same algorithm used by Elasticsearch and is highly effective
 * for code search where exact keyword matching matters.
 *
 * Features:
 * - Code-aware tokenization (camelCase, snake_case splitting)
 * - IDF-weighted scoring with document length normalization
 * - Supports multi-term queries with term-level scoring
 */

import { Chunk, SearchResult, RagConfig, DEFAULT_RAG_CONFIG } from './rag-types';

/** Stop words to ignore during tokenization */
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
  'of', 'with', 'by', 'from', 'is', 'it', 'this', 'that', 'as', 'be',
  'are', 'was', 'were', 'been', 'has', 'have', 'had', 'do', 'does', 'did',
  'will', 'would', 'could', 'should', 'may', 'might', 'can', 'not', 'no',
  'if', 'else', 'then', 'so', 'up', 'out', 'just', 'about', 'into',
]);

/**
 * Code-aware tokenizer.
 * Splits on whitespace, punctuation, camelCase, and snake_case boundaries.
 * Returns lowercased tokens with stop words removed.
 */
export function tokenize(text: string): string[] {
  // Split camelCase: insertBefore → insert, Before
  let expanded = text.replace(/([a-z])([A-Z])/g, '$1 $2');
  // Split snake_case: my_var → my var
  expanded = expanded.replace(/_/g, ' ');
  // Split on non-alphanumeric (keep numbers)
  const rawTokens = expanded.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // Remove stop words and very short tokens
  return rawTokens.filter(t => t.length > 1 && !STOP_WORDS.has(t));
}

/**
 * BM25 Search Engine
 *
 * Call `buildIndex(chunks)` first, then `search(query, topK)`.
 * The index is held in memory for fast queries.
 */
export class BM25Engine {
  /** All indexed chunks */
  private chunks: Chunk[] = [];
  /** chunk ID → index in chunks array */
  private chunkIndex = new Map<string, number>();
  /** term → set of chunk indices that contain it */
  private invertedIndex = new Map<string, Set<number>>();
  /** Per-chunk token data: [tokens array, term frequency map, doc length] */
  private docData: Array<{ tokens: string[]; termFreqs: Map<string, number>; length: number }> = [];
  /** Average document length across corpus */
  private avgDocLength = 0;
  /** Total number of documents */
  private totalDocs = 0;
  /** BM25 parameters */
  private k1: number;
  private b: number;

  constructor(config: RagConfig = DEFAULT_RAG_CONFIG) {
    this.k1 = config.bm25K1;
    this.b = config.bm25B;
  }

  /** Number of indexed chunks */
  get size(): number {
    return this.chunks.length;
  }

  /**
   * Build the BM25 index from a set of chunks.
   * Replaces any existing index.
   */
  buildIndex(chunks: Chunk[]): void {
    this.chunks = chunks;
    this.chunkIndex.clear();
    this.invertedIndex.clear();
    this.docData = [];
    this.totalDocs = chunks.length;

    let totalLength = 0;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      this.chunkIndex.set(chunk.id, i);

      // Tokenize: content + symbol name (boosted) + file path
      const contentTokens = tokenize(chunk.content);
      const symbolTokens = chunk.symbol ? tokenize(chunk.symbol) : [];
      const pathTokens = tokenize(chunk.filePath);

      // Boost symbol tokens by repeating them (effectively increases their tf)
      const allTokens = [
        ...contentTokens,
        ...symbolTokens, ...symbolTokens, ...symbolTokens, // 3x boost
        ...pathTokens,
      ];

      // Build term frequency map
      const termFreqs = new Map<string, number>();
      for (const token of allTokens) {
        termFreqs.set(token, (termFreqs.get(token) || 0) + 1);
      }

      // Update inverted index
      for (const term of termFreqs.keys()) {
        if (!this.invertedIndex.has(term)) {
          this.invertedIndex.set(term, new Set());
        }
        this.invertedIndex.get(term)!.add(i);
      }

      this.docData.push({
        tokens: allTokens,
        termFreqs,
        length: allTokens.length,
      });

      totalLength += allTokens.length;
    }

    this.avgDocLength = this.totalDocs > 0 ? totalLength / this.totalDocs : 0;
  }

  /**
   * Add chunks to the existing index incrementally.
   */
  addChunks(newChunks: Chunk[]): void {
    const startIdx = this.chunks.length;

    for (let j = 0; j < newChunks.length; j++) {
      const chunk = newChunks[j];
      const i = startIdx + j;
      this.chunks.push(chunk);
      this.chunkIndex.set(chunk.id, i);

      const contentTokens = tokenize(chunk.content);
      const symbolTokens = chunk.symbol ? tokenize(chunk.symbol) : [];
      const pathTokens = tokenize(chunk.filePath);
      const allTokens = [
        ...contentTokens,
        ...symbolTokens, ...symbolTokens, ...symbolTokens,
        ...pathTokens,
      ];

      const termFreqs = new Map<string, number>();
      for (const token of allTokens) {
        termFreqs.set(token, (termFreqs.get(token) || 0) + 1);
      }

      for (const term of termFreqs.keys()) {
        if (!this.invertedIndex.has(term)) {
          this.invertedIndex.set(term, new Set());
        }
        this.invertedIndex.get(term)!.add(i);
      }

      this.docData.push({ tokens: allTokens, termFreqs, length: allTokens.length });
    }

    this.totalDocs = this.chunks.length;
    // Recalculate average doc length
    const totalLength = this.docData.reduce((sum, d) => sum + d.length, 0);
    this.avgDocLength = this.totalDocs > 0 ? totalLength / this.totalDocs : 0;
  }

  /**
   * Remove all chunks belonging to a specific file.
   * After removal, rebuild the index.
   */
  removeFile(filePath: string): void {
    const remaining = this.chunks.filter(c => c.filePath !== filePath);
    this.buildIndex(remaining);
  }

  /**
   * Search the index with a natural language query.
   * Returns the top-K results ranked by BM25 score.
   */
  search(query: string, topK?: number): SearchResult[] {
    const k = topK || DEFAULT_RAG_CONFIG.topK;
    const queryTokens = tokenize(query);

    if (queryTokens.length === 0 || this.totalDocs === 0) {
      return [];
    }

    // Score each candidate document
    const scores = new Map<number, { score: number; matchedTerms: Set<string> }>();

    for (const term of queryTokens) {
      const postings = this.invertedIndex.get(term);
      if (!postings) continue;

      // IDF: log((N - df + 0.5) / (df + 0.5) + 1)
      const df = postings.size;
      const idf = Math.log((this.totalDocs - df + 0.5) / (df + 0.5) + 1);

      for (const docIdx of postings) {
        const doc = this.docData[docIdx];
        const tf = doc.termFreqs.get(term) || 0;

        // BM25 score for this term in this document
        const numerator = tf * (this.k1 + 1);
        const denominator = tf + this.k1 * (1 - this.b + this.b * (doc.length / this.avgDocLength));
        const termScore = idf * (numerator / denominator);

        if (!scores.has(docIdx)) {
          scores.set(docIdx, { score: 0, matchedTerms: new Set() });
        }
        const entry = scores.get(docIdx)!;
        entry.score += termScore;
        entry.matchedTerms.add(term);
      }
    }

    // Sort by score descending, take top-K
    const sorted = [...scores.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, k);

    // Normalize scores to 0-1 range
    const maxScore = sorted.length > 0 ? sorted[0][1].score : 1;

    return sorted.map(([docIdx, { score, matchedTerms }]) => ({
      chunk: this.chunks[docIdx],
      score: maxScore > 0 ? score / maxScore : 0,
      matchedTerms: [...matchedTerms],
    }));
  }

  /**
   * Get all unique terms in the index (useful for debugging).
   */
  getVocabularySize(): number {
    return this.invertedIndex.size;
  }

  /**
   * Serialize the index to a JSON-friendly format for persistence.
   */
  serialize(): { chunks: Chunk[] } {
    return { chunks: this.chunks };
  }

  /**
   * Restore index from serialized data.
   */
  static deserialize(data: { chunks: Chunk[] }, config?: RagConfig): BM25Engine {
    const engine = new BM25Engine(config);
    engine.buildIndex(data.chunks);
    return engine;
  }
}
