/**
 * RAG Pipeline — PDF Text Extractor
 *
 * Extracts text from PDF files page-by-page using pdfjs-dist.
 * Used by the RAG indexer to chunk PDFs for search.
 * Runs in the main (Node) process — no canvas needed.
 */

import * as fs from 'fs/promises';
import * as path from 'path';

/** Extracted text from a single PDF page */
export interface PdfPage {
  /** 1-based page number */
  pageNumber: number;
  /** Extracted text content */
  text: string;
  /** Approximate line count of the extracted text */
  lineCount: number;
}

/** Result of extracting a full PDF */
export interface PdfExtraction {
  /** Total page count */
  totalPages: number;
  /** Extracted pages with text */
  pages: PdfPage[];
  /** PDF metadata (title, author, etc.) */
  metadata: Record<string, string>;
}

/**
 * Extract text from a PDF file, page by page.
 *
 * Uses pdfjs-dist in a Node.js context (no canvas/DOM required).
 * Returns structured page data for chunking.
 */
export async function extractPdfText(filePath: string): Promise<PdfExtraction> {
  // Dynamic import to avoid issues with ESM/CJS in Electron
  // pdfjs-dist ships a legacy build for Node.js
  const pdfjsLib = await loadPdfjs();

  const resolvedPath = path.resolve(filePath.replace(/^~/, process.env.HOME || ''));
  const data = await fs.readFile(resolvedPath);

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(data),
    // Disable worker in Node.js main process
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  const pages: PdfPage[] = [];

  // Extract metadata
  const meta = await pdf.getMetadata().catch(() => null);
  const metadata: Record<string, string> = {};
  if (meta?.info) {
    const info = meta.info as Record<string, unknown>;
    if (info.Title) metadata.title = String(info.Title);
    if (info.Author) metadata.author = String(info.Author);
    if (info.Subject) metadata.subject = String(info.Subject);
    if (info.Keywords) metadata.keywords = String(info.Keywords);
    if (info.Creator) metadata.creator = String(info.Creator);
  }

  // Extract text page by page
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();

    // Reconstruct text with line breaks based on Y-position changes
    const text = reconstructPageText(textContent.items as PdfTextItem[]);
    const lineCount = text.split('\n').filter(l => l.trim().length > 0).length;

    pages.push({
      pageNumber: i,
      text,
      lineCount,
    });
  }

  return {
    totalPages: pdf.numPages,
    pages,
    metadata,
  };
}

/** Minimal type for pdfjs text items */
interface PdfTextItem {
  str: string;
  dir: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

/**
 * Reconstruct readable text from PDF text items.
 * Groups items by Y-position to detect line breaks,
 * and adds paragraph breaks on large vertical gaps.
 */
function reconstructPageText(items: PdfTextItem[]): string {
  if (items.length === 0) return '';

  const lines: string[] = [];
  let currentLine = '';
  let lastY: number | null = null;
  let lastFontSize: number | null = null;

  for (const item of items) {
    const y = Math.round(item.transform[5]); // Y position
    const fontSize = Math.abs(item.transform[3]); // approximate font size

    if (lastY !== null) {
      const yDelta = Math.abs(y - lastY);
      const lineHeight = lastFontSize || fontSize || 12;

      if (yDelta > lineHeight * 0.5) {
        // New line detected
        if (currentLine.trim()) {
          lines.push(currentLine.trim());
        }
        // Large gap = paragraph break
        if (yDelta > lineHeight * 2.0) {
          lines.push('');
        }
        currentLine = item.str;
      } else {
        // Same line — append with space if needed
        if (item.str && !currentLine.endsWith(' ') && !item.str.startsWith(' ')) {
          currentLine += ' ';
        }
        currentLine += item.str;
      }
    } else {
      currentLine = item.str;
    }

    lastY = y;
    lastFontSize = fontSize;
  }

  // Push last line
  if (currentLine.trim()) {
    lines.push(currentLine.trim());
  }

  return lines.join('\n');
}

/**
 * Load pdfjs-dist dynamically.
 * Tries the legacy build first (Node-friendly), falls back to standard.
 */
let cachedPdfjs: unknown = null;

async function loadPdfjs(): Promise<any> {
  if (cachedPdfjs) return cachedPdfjs;

  try {
    // Try legacy build first (better for Node.js/Electron main process)
    cachedPdfjs = require('pdfjs-dist/legacy/build/pdf.mjs');
  } catch {
    try {
      cachedPdfjs = require('pdfjs-dist/legacy/build/pdf.js');
    } catch {
      try {
        cachedPdfjs = require('pdfjs-dist');
      } catch (e) {
        throw new Error(
          `Failed to load pdfjs-dist. Ensure it is installed: ${e}`
        );
      }
    }
  }

  return cachedPdfjs;
}
