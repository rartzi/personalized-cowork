/**
 * RAG Pipeline — Smart File Chunker
 *
 * Splits files into semantically meaningful chunks for indexing.
 * Uses language-aware strategies:
 * - TypeScript/JavaScript: Split by functions, classes, interfaces
 * - Markdown: Split by headings
 * - Generic: Split by blank-line-separated blocks with overlap
 *
 * Small files (< smallFileLines) are kept as a single chunk.
 */

import * as crypto from 'crypto';
import * as path from 'path';
import {
  Chunk, ChunkType, RagConfig, DEFAULT_RAG_CONFIG, LANGUAGE_MAP,
} from './rag-types';
import type { PdfPage } from './rag-pdf-extractor';
import type { DocxElement } from './rag-docx-extractor';

/** Compute a short content hash for change detection */
function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/** Detect language from file extension */
export function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return LANGUAGE_MAP[ext] || 'unknown';
}

/** Generate a unique chunk ID from file path and line range */
function chunkId(filePath: string, startLine: number, endLine: number): string {
  const hash = crypto.createHash('sha256')
    .update(`${filePath}:${startLine}-${endLine}`)
    .digest('hex').slice(0, 12);
  return hash;
}

/**
 * Chunk a file into semantically meaningful pieces.
 * Returns an array of Chunks ready for indexing.
 */
export function chunkFile(
  filePath: string,
  content: string,
  config: RagConfig = DEFAULT_RAG_CONFIG,
): Chunk[] {
  const lines = content.split('\n');
  const language = detectLanguage(filePath);

  // Small files: keep as single chunk
  if (lines.length <= config.smallFileLines) {
    return [{
      id: chunkId(filePath, 1, lines.length),
      filePath,
      startLine: 1,
      endLine: lines.length,
      content,
      type: 'full-file',
      language,
      contentHash: hashContent(content),
    }];
  }

  // Language-specific chunking
  switch (language) {
    case 'typescript':
    case 'javascript':
      return chunkTypeScript(filePath, lines, language, config);
    case 'markdown':
      return chunkMarkdown(filePath, lines, language, config);
    case 'python':
      return chunkPython(filePath, lines, language, config);
    default:
      return chunkGeneric(filePath, lines, language, config);
  }
}

/**
 * Chunk pre-extracted PDF pages into searchable chunks.
 *
 * Each page becomes one or more chunks. Large pages (>maxChunkLines of text)
 * are sub-chunked with overlap. Page numbers are stored in startLine/endLine
 * (both set to the page number for single-page chunks).
 *
 * @param filePath - Path to the source PDF file
 * @param pages - Pre-extracted pages from PdfExtraction
 * @param config - RAG configuration
 */
export function chunkPdfPages(
  filePath: string,
  pages: PdfPage[],
  metadata?: Record<string, string>,
  config: RagConfig = DEFAULT_RAG_CONFIG,
): Chunk[] {
  const chunks: Chunk[] = [];
  const language = 'pdf';

  // Add a metadata chunk if we have title/author info
  if (metadata && Object.keys(metadata).length > 0) {
    const metaLines = Object.entries(metadata)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n');
    const metaContent = `[PDF Metadata]\n${metaLines}`;
    chunks.push({
      id: chunkId(filePath, 0, 0),
      filePath,
      startLine: 0,
      endLine: 0,
      content: metaContent,
      type: 'page',
      symbol: metadata.title || 'metadata',
      language,
      contentHash: hashContent(metaContent),
    });
  }

  for (const page of pages) {
    if (!page.text.trim()) continue; // skip blank pages

    const pageLines = page.text.split('\n');
    const pageHeader = `[Page ${page.pageNumber}]`;

    if (pageLines.length <= config.maxChunkLines) {
      // Page fits in one chunk
      const content = `${pageHeader}\n${page.text}`;
      chunks.push({
        id: chunkId(filePath, page.pageNumber, page.pageNumber),
        filePath,
        startLine: page.pageNumber,
        endLine: page.pageNumber,
        content,
        type: 'page',
        symbol: `Page ${page.pageNumber}`,
        language,
        contentHash: hashContent(content),
      });
    } else {
      // Large page — sub-chunk with overlap
      const step = config.maxChunkLines - config.overlapLines;
      let partNum = 0;

      for (let i = 0; i < pageLines.length; i += step) {
        partNum++;
        const end = Math.min(i + config.maxChunkLines, pageLines.length);
        const subText = pageLines.slice(i, end).join('\n');
        const content = `${pageHeader} (part ${partNum})\n${subText}`;

        chunks.push({
          id: chunkId(filePath, page.pageNumber, page.pageNumber * 1000 + partNum),
          filePath,
          startLine: page.pageNumber,
          endLine: page.pageNumber,
          content,
          type: 'page',
          symbol: `Page ${page.pageNumber} (part ${partNum})`,
          language,
          contentHash: hashContent(content),
        });

        if (end >= pageLines.length) break;
      }
    }
  }

  return chunks;
}


/**
 * Chunk a Word document (.docx) by sections.
 *
 * Groups content by headings: each heading + the paragraphs/tables/lists
 * below it (until the next heading of equal or higher level) become one chunk.
 * This mirrors how people read documents — by section.
 *
 * If the document has no headings, falls back to paragraph-group chunking
 * with the configured max chunk size.
 *
 * @param filePath - Path to the source .docx file
 * @param elements - Pre-extracted structural elements from DocxExtraction
 * @param metadata - Document metadata (title, author, etc.)
 * @param config - RAG configuration
 */
export function chunkDocxSections(
  filePath: string,
  elements: DocxElement[],
  metadata?: Record<string, string>,
  config: RagConfig = DEFAULT_RAG_CONFIG,
): Chunk[] {
  const chunks: Chunk[] = [];
  const language = 'docx';

  // Add a metadata chunk if we have title/author info
  if (metadata && Object.keys(metadata).length > 0) {
    const metaLines = Object.entries(metadata)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n');
    const metaContent = `[Document Metadata]\n${metaLines}`;
    chunks.push({
      id: chunkId(filePath, 0, 0),
      filePath,
      startLine: 0,
      endLine: 0,
      content: metaContent,
      type: 'section',
      symbol: metadata.title || 'metadata',
      language,
      contentHash: hashContent(metaContent),
    });
  }

  // Check if the document has any headings
  const hasHeadings = elements.some(e => e.type === 'heading');

  if (hasHeadings) {
    // Section-based chunking: group by headings
    let sectionStart = -1;
    let sectionHeading = '';
    let sectionLevel = 0;
    let sectionLines: string[] = [];
    let sectionIdx = 0;

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];

      if (el.type === 'heading') {
        // Flush previous section
        if (sectionLines.length > 0) {
          sectionIdx++;
          pushDocxSection(chunks, filePath, sectionLines, sectionIdx,
            sectionHeading, language, config);
        }
        sectionStart = i;
        sectionHeading = el.text;
        sectionLevel = el.level || 1;
        sectionLines = [`${'#'.repeat(sectionLevel)} ${el.text}`];
      } else {
        // Add to current section (or pre-heading content)
        const prefix = el.type === 'list-item' ? '- ' :
                       el.type === 'table-row' ? '| ' : '';
        sectionLines.push(`${prefix}${el.text}`);
      }
    }

    // Flush last section
    if (sectionLines.length > 0) {
      sectionIdx++;
      pushDocxSection(chunks, filePath, sectionLines, sectionIdx,
        sectionHeading, language, config);
    }
  } else {
    // No headings — chunk by paragraph groups (like generic chunking)
    let currentLines: string[] = [];
    let groupIdx = 0;

    for (const el of elements) {
      const prefix = el.type === 'list-item' ? '- ' :
                     el.type === 'table-row' ? '| ' : '';
      currentLines.push(`${prefix}${el.text}`);

      // Split when we accumulate enough lines
      if (currentLines.length >= config.maxChunkLines) {
        groupIdx++;
        pushDocxSection(chunks, filePath, currentLines, groupIdx,
          `Section ${groupIdx}`, language, config);
        currentLines = [];
      }
    }

    // Flush remaining
    if (currentLines.length > 0) {
      groupIdx++;
      pushDocxSection(chunks, filePath, currentLines, groupIdx,
        `Section ${groupIdx}`, language, config);
    }
  }

  return chunks;
}

/**
 * Helper: create a chunk from a docx section, splitting if too large.
 */
function pushDocxSection(
  chunks: Chunk[],
  filePath: string,
  lines: string[],
  sectionIdx: number,
  symbol: string,
  language: string,
  config: RagConfig,
): void {
  const content = lines.join('\n');
  if (!content.trim()) return;

  if (lines.length <= config.maxChunkLines * 1.5) {
    // Section fits in one chunk
    chunks.push({
      id: chunkId(filePath, sectionIdx, sectionIdx),
      filePath,
      startLine: sectionIdx,
      endLine: sectionIdx,
      content,
      type: 'section',
      symbol,
      language,
      contentHash: hashContent(content),
    });
  } else {
    // Large section — sub-chunk with overlap
    const step = config.maxChunkLines - config.overlapLines;
    let partNum = 0;

    for (let i = 0; i < lines.length; i += step) {
      partNum++;
      const end = Math.min(i + config.maxChunkLines, lines.length);
      const subText = lines.slice(i, end).join('\n');
      const subContent = `[${symbol} - part ${partNum}]\n${subText}`;

      chunks.push({
        id: chunkId(filePath, sectionIdx, sectionIdx * 1000 + partNum),
        filePath,
        startLine: sectionIdx,
        endLine: sectionIdx,
        content: subContent,
        type: 'section',
        symbol: `${symbol} (part ${partNum})`,
        language,
        contentHash: hashContent(subContent),
      });

      if (end >= lines.length) break;
    }
  }
}


/**
 * TypeScript/JavaScript chunker — splits by declarations AND methods.
 * Detects: functions, classes, interfaces, type aliases, exports, imports.
 * For large classes, also splits on individual methods/properties.
 */
function chunkTypeScript(
  filePath: string, lines: string[], language: string, config: RagConfig,
): Chunk[] {
  const chunks: Chunk[] = [];
  const importBlockStart = /^import\s+/;
  // Top-level declaration (brace depth 0)
  const topLevelDecl = /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var|abstract\s+class)\s+(\w+)/;
  // Method/property inside a class (brace depth 1): indented, with name(
  const methodPattern = /^\s+(?:(?:private|protected|public|static|async|readonly|abstract|get|set)\s+)*(\w+)\s*[\(<:=]/;
  // JSDoc/block comment start — used to group comments with their declaration
  const commentStart = /^\s*(?:\/\*\*|\/\/)/;

  let importStart = -1;
  let importEnd = -1;
  let braceDepth = 0;
  let currentStart = 0;
  let currentSymbol: string | undefined;
  let currentType: ChunkType = 'block';
  let inClass = false;
  let classStartLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // --- Track imports ---
    if (importBlockStart.test(trimmed) && braceDepth === 0) {
      if (importStart === -1) importStart = i;
      importEnd = i;
      if (!trimmed.includes(';') && !trimmed.includes("'") && !trimmed.endsWith("\"")) {
        while (i < lines.length - 1 && !lines[i].includes(';')) { i++; importEnd = i; }
      }
      continue;
    }

    // --- Track brace depth (before checking patterns) ---
    let prevDepth = braceDepth;
    for (const ch of trimmed) {
      if (ch === '{') braceDepth++;
      if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    }

    // --- Top-level declarations (depth 0) ---
    if (prevDepth === 0 && !inClass) {
      const match = trimmed.match(topLevelDecl);
      if (match) {
        // Flush previous
        if (currentStart < i) {
          const content = lines.slice(currentStart, i).join('\n');
          if (content.trim()) {
            pushChunk(chunks, filePath, lines, currentStart, i - 1,
              currentType, currentSymbol, language, config);
          }
        }
        currentStart = i;
        currentSymbol = match[1];
        currentType = detectChunkType(trimmed);
        if (/\bclass\b/.test(trimmed)) {
          inClass = true;
          classStartLine = i;
        }
      }
    }

    // --- Method-level splitting inside classes (depth 1) ---
    if (inClass && prevDepth === 1 && braceDepth >= 1) {
      const methodMatch = trimmed.match(methodPattern);
      // Also detect if the previous line is a comment (group comment with method)
      if (methodMatch && i > currentStart + 1) {
        // Look back for JSDoc comments
        let methodStart = i;
        while (methodStart > currentStart + 1 && commentStart.test(lines[methodStart - 1].trim())) {
          methodStart--;
        }
        // Only split if we have accumulated enough lines
        if (methodStart > currentStart + 2) {
          pushChunk(chunks, filePath, lines, currentStart, methodStart - 1,
            currentType, currentSymbol, language, config);
          currentStart = methodStart;
          currentSymbol = methodMatch[1];
          currentType = 'function';
        }
      }
    }

    // --- Close back to depth 0: end of top-level declaration ---
    if (inClass && braceDepth === 0 && trimmed.includes('}')) {
      pushChunk(chunks, filePath, lines, currentStart, i,
        currentType, currentSymbol, language, config);
      inClass = false;
      currentStart = i + 1;
      currentSymbol = undefined;
      currentType = 'block';
    } else if (!inClass && prevDepth > 0 && braceDepth === 0 && trimmed.includes('}')) {
      pushChunk(chunks, filePath, lines, currentStart, i,
        currentType, currentSymbol, language, config);
      currentStart = i + 1;
      currentSymbol = undefined;
      currentType = 'block';
    }
  }

  // Flush remaining
  if (currentStart < lines.length) {
    const content = lines.slice(currentStart).join('\n');
    if (content.trim()) {
      pushChunk(chunks, filePath, lines, currentStart, lines.length - 1,
        currentType, currentSymbol, language, config);
    }
  }

  // Add imports chunk at the beginning
  if (importStart !== -1) {
    const importContent = lines.slice(importStart, importEnd + 1).join('\n');
    if (importContent.trim()) {
      chunks.unshift({
        id: chunkId(filePath, importStart + 1, importEnd + 1),
        filePath,
        startLine: importStart + 1,
        endLine: importEnd + 1,
        content: importContent,
        type: 'import',
        language,
        contentHash: hashContent(importContent),
      });
    }
  }

  return chunks.length > 0 ? chunks : chunkGeneric(filePath, lines, language, config);
}

/** Detect chunk type from a TypeScript declaration line */
function detectChunkType(line: string): ChunkType {
  if (/\bfunction\b/.test(line)) return 'function';
  if (/\bclass\b/.test(line)) return 'class';
  if (/\binterface\b/.test(line)) return 'interface';
  if (/\btype\b/.test(line)) return 'type';
  if (/\bexport\b/.test(line)) return 'export';
  return 'block';
}

/**
 * Python chunker — splits by top-level def/class/decorators.
 */
function chunkPython(
  filePath: string, lines: string[], language: string, config: RagConfig,
): Chunk[] {
  const chunks: Chunk[] = [];
  const topLevelPattern = /^(?:def|class|async\s+def)\s+(\w+)/;
  const decoratorPattern = /^@\w+/;

  let currentStart = 0;
  let currentSymbol: string | undefined;
  let currentType: ChunkType = 'block';
  let inBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();

    // Check for top-level declaration (no leading whitespace)
    if (lines[i] === trimmed || lines[i].match(/^@/)) {
      const declMatch = trimmed.match(topLevelPattern);
      const isDecorator = decoratorPattern.test(trimmed);

      if (declMatch && !isDecorator) {
        // Flush previous
        if (inBlock && currentStart < i) {
          pushChunk(chunks, filePath, lines, currentStart, i - 1,
            currentType, currentSymbol, language, config);
        }
        // Look back for decorators
        let declStart = i;
        while (declStart > currentStart && decoratorPattern.test(lines[declStart - 1].trim())) {
          declStart--;
        }
        currentStart = declStart;
        currentSymbol = declMatch[1];
        currentType = trimmed.startsWith('class') ? 'class' : 'function';
        inBlock = true;
      }
    }
  }

  // Flush remaining
  if (currentStart < lines.length) {
    pushChunk(chunks, filePath, lines, currentStart, lines.length - 1,
      currentType, currentSymbol, language, config);
  }

  return chunks.length > 0 ? chunks : chunkGeneric(filePath, lines, language, config);
}

/**
 * Markdown chunker — splits by headings (# ## ###).
 * Each section includes the heading + content until the next heading.
 */
function chunkMarkdown(
  filePath: string, lines: string[], language: string, config: RagConfig,
): Chunk[] {
  const chunks: Chunk[] = [];
  const headingPattern = /^(#{1,6})\s+(.+)/;

  let sectionStart = 0;
  let sectionHeading: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(headingPattern);
    if (match && i > 0) {
      // Flush previous section
      if (sectionStart < i) {
        pushChunk(chunks, filePath, lines, sectionStart, i - 1,
          'heading', sectionHeading, language, config);
      }
      sectionStart = i;
      sectionHeading = match[2];
    } else if (i === 0 && match) {
      sectionHeading = match[2];
    }
  }

  // Flush last section
  if (sectionStart < lines.length) {
    pushChunk(chunks, filePath, lines, sectionStart, lines.length - 1,
      'heading', sectionHeading, language, config);
  }

  return chunks.length > 0 ? chunks : chunkGeneric(filePath, lines, language, config);
}

/**
 * Generic chunker — splits by blank-line-separated paragraphs/blocks.
 * Falls back to fixed-size windows with overlap.
 */
function chunkGeneric(
  filePath: string, lines: string[], language: string, config: RagConfig,
): Chunk[] {
  const chunks: Chunk[] = [];
  let blockStart = 0;

  // First try: split on blank lines
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '' && (i - blockStart) >= config.maxChunkLines * 0.5) {
      pushChunk(chunks, filePath, lines, blockStart, i,
        'block', undefined, language, config);
      blockStart = i + 1;
    }
  }

  // Flush remaining
  if (blockStart < lines.length) {
    pushChunk(chunks, filePath, lines, blockStart, lines.length - 1,
      'block', undefined, language, config);
  }

  // If chunks are still too big, split with fixed windows
  const finalChunks: Chunk[] = [];
  for (const chunk of chunks) {
    const chunkLines = chunk.content.split('\n');
    if (chunkLines.length > config.maxChunkLines * 1.5) {
      // Split into overlapping windows
      const subChunks = splitWithOverlap(
        filePath, chunkLines, chunk.startLine, language, config,
      );
      finalChunks.push(...subChunks);
    } else {
      finalChunks.push(chunk);
    }
  }

  return finalChunks;
}

/**
 * Split a large block into overlapping fixed-size windows.
 */
function splitWithOverlap(
  filePath: string,
  lines: string[],
  baseStartLine: number,
  language: string,
  config: RagConfig,
): Chunk[] {
  const chunks: Chunk[] = [];
  const step = config.maxChunkLines - config.overlapLines;

  for (let i = 0; i < lines.length; i += step) {
    const end = Math.min(i + config.maxChunkLines, lines.length);
    const chunkLines = lines.slice(i, end);
    const content = chunkLines.join('\n');
    const startLine = baseStartLine + i;
    const endLine = baseStartLine + end - 1;

    chunks.push({
      id: chunkId(filePath, startLine, endLine),
      filePath,
      startLine,
      endLine,
      content,
      type: 'block',
      language,
      contentHash: hashContent(content),
    });

    if (end >= lines.length) break;
  }

  return chunks;
}

/**
 * Helper: create a chunk from a line range, splitting if too large.
 */
function pushChunk(
  chunks: Chunk[],
  filePath: string,
  lines: string[],
  startIdx: number,
  endIdx: number,
  type: ChunkType,
  symbol: string | undefined,
  language: string,
  config: RagConfig,
): void {
  // Skip empty ranges
  const content = lines.slice(startIdx, endIdx + 1).join('\n');
  if (!content.trim()) return;

  const startLine = startIdx + 1; // Convert 0-based to 1-based
  const endLine = endIdx + 1;
  const lineCount = endLine - startLine + 1;

  // If the chunk is too large, split it
  if (lineCount > config.maxChunkLines * 1.5) {
    const subChunks = splitWithOverlap(
      filePath, lines.slice(startIdx, endIdx + 1), startLine, language, config,
    );
    // Preserve symbol name on first sub-chunk
    if (subChunks.length > 0 && symbol) {
      subChunks[0].symbol = symbol;
      subChunks[0].type = type;
    }
    chunks.push(...subChunks);
  } else {
    chunks.push({
      id: chunkId(filePath, startLine, endLine),
      filePath,
      startLine,
      endLine,
      content,
      type,
      symbol,
      language,
      contentHash: hashContent(content),
    });
  }
}
