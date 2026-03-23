/**
 * RAG Pipeline — Word Document (.docx) Text Extractor
 *
 * Extracts text from .docx files with structural awareness:
 * - Headings (with level) for section-based chunking
 * - Paragraphs with style info
 * - Table text (row by row)
 * - Lists (bulleted and numbered)
 *
 * Uses JSZip to read the .docx archive and parse word/document.xml.
 * No external dependencies beyond JSZip (already in the project).
 */

import * as fs from 'fs/promises';
import * as path from 'path';

/** A structural element extracted from the document */
export interface DocxElement {
  /** Element type */
  type: 'heading' | 'paragraph' | 'table-row' | 'list-item';
  /** The text content */
  text: string;
  /** Heading level (1-6) for heading elements */
  level?: number;
  /** Original style name from the document */
  style?: string;
}

/** Result of extracting a full .docx file */
export interface DocxExtraction {
  /** Ordered list of structural elements */
  elements: DocxElement[];
  /** Plain text (all elements joined) */
  fullText: string;
  /** Total paragraph count */
  paragraphCount: number;
  /** Document metadata */
  metadata: Record<string, string>;
}

/**
 * Extract structured text from a Word (.docx) file.
 *
 * Parses the underlying XML to identify headings, paragraphs,
 * tables, and lists — preserving document structure for smart chunking.
 */
export async function extractDocxText(filePath: string): Promise<DocxExtraction> {
  const JSZip = require('jszip');
  const resolvedPath = path.resolve(filePath.replace(/^~/, process.env.HOME || ''));
  const buffer = await fs.readFile(resolvedPath);
  const zip = await JSZip.loadAsync(buffer);

  // Parse main document XML
  const docXml = await zip.file('word/document.xml')?.async('text');
  if (!docXml) {
    throw new Error('Not a valid .docx file (missing word/document.xml)');
  }

  // Parse styles to map style IDs → heading levels
  const headingStyles = await parseStyles(zip);

  // Extract elements from document body
  const elements = parseDocumentXml(docXml, headingStyles);

  // Extract metadata from core.xml
  const metadata = await parseMetadata(zip);

  const fullText = elements.map(e => e.text).join('\n');

  return {
    elements,
    fullText,
    paragraphCount: elements.filter(e => e.type === 'paragraph').length,
    metadata,
  };
}

/** Heading level for a style ID, e.g. "Heading1" → 1 */
type HeadingStyleMap = Map<string, number>;

/**
 * Parse word/styles.xml to build a map of style ID → heading level.
 * This handles both standard ("Heading1") and custom heading styles.
 */
async function parseStyles(zip: any): Promise<HeadingStyleMap> {
  const map: HeadingStyleMap = new Map();

  // Standard heading patterns (handles Heading1, Heading2, etc.)
  for (let i = 1; i <= 9; i++) {
    map.set(`Heading${i}`, i);
    map.set(`heading${i}`, i);
    map.set(`heading ${i}`, i);
  }

  // Also parse styles.xml for custom mappings
  try {
    const stylesXml = await zip.file('word/styles.xml')?.async('text');
    if (stylesXml) {
      // Look for styles with outlineLevel (outlineLvl) — these are heading styles
      const styleRegex = /<w:style[^>]*w:styleId="([^"]+)"[^>]*>[\s\S]*?<\/w:style>/g;
      const outlineLvlRegex = /<w:outlineLvl w:val="(\d+)"/;

      let match;
      while ((match = styleRegex.exec(stylesXml)) !== null) {
        const styleId = match[1];
        const styleBlock = match[0];
        const lvlMatch = outlineLvlRegex.exec(styleBlock);
        if (lvlMatch) {
          const level = parseInt(lvlMatch[1], 10) + 1; // outlineLvl is 0-based
          if (level >= 1 && level <= 9) {
            map.set(styleId, level);
          }
        }
      }
    }
  } catch {
    // Styles parsing failed — fall back to standard heading names only
  }

  return map;
}

/**
 * Parse document metadata from docProps/core.xml.
 */
async function parseMetadata(zip: any): Promise<Record<string, string>> {
  const metadata: Record<string, string> = {};

  try {
    const coreXml = await zip.file('docProps/core.xml')?.async('text');
    if (coreXml) {
      const extract = (tag: string): string | null => {
        const regex = new RegExp(`<(?:dc:|cp:|dcterms:)?${tag}[^>]*>([\\s\\S]*?)<\\/`, 'i');
        const m = regex.exec(coreXml);
        return m ? m[1].trim() : null;
      };

      const title = extract('title');
      const creator = extract('creator');
      const subject = extract('subject');
      const description = extract('description');
      const keywords = extract('keywords');

      if (title) metadata.title = title;
      if (creator) metadata.author = creator;
      if (subject) metadata.subject = subject;
      if (description) metadata.description = description;
      if (keywords) metadata.keywords = keywords;
    }
  } catch {
    // Metadata not available — that's fine
  }

  return metadata;
}

/**
 * Parse the document.xml to extract structural elements.
 * Single-pass approach: processes top-level elements in document order,
 * handling both paragraphs and tables as they appear.
 */
function parseDocumentXml(docXml: string, headingStyles: HeadingStyleMap): DocxElement[] {
  const elements: DocxElement[] = [];

  // Find the document body (<w:body>)
  const bodyMatch = /<w:body>([\s\S]*)<\/w:body>/.exec(docXml);
  if (!bodyMatch) return elements;
  const bodyXml = bodyMatch[1];

  // Match top-level elements: paragraphs (<w:p>) and tables (<w:tbl>) in order
  // This regex captures both, preserving document order
  const topLevelRegex = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g;
  let match;

  while ((match = topLevelRegex.exec(bodyXml)) !== null) {
    const xml = match[0];

    if (xml.startsWith('<w:tbl>')) {
      // Table — extract rows
      extractTableRows(xml, elements);
    } else {
      // Paragraph
      const text = extractParagraphText(xml);
      if (!text.trim()) continue;

      const styleMatch = /<w:pStyle w:val="([^"]+)"/.exec(xml);
      const style = styleMatch ? styleMatch[1] : undefined;
      const headingLevel = style ? headingStyles.get(style) : undefined;
      const isList = /<w:numPr>/.test(xml);

      if (headingLevel) {
        elements.push({ type: 'heading', text, level: headingLevel, style });
      } else if (isList) {
        elements.push({ type: 'list-item', text, style });
      } else {
        elements.push({ type: 'paragraph', text, style });
      }
    }
  }

  return elements;
}

/**
 * Extract text from a single paragraph XML element.
 * Concatenates all <w:t> text runs.
 */
function extractParagraphText(pXml: string): string {
  let text = '';
  const tRegex = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
  let tMatch;
  while ((tMatch = tRegex.exec(pXml)) !== null) {
    text += tMatch[1];
  }
  // Handle tab characters
  text = text.replace(/<w:tab\/>/g, '\t');
  return text;
}

/**
 * Extract rows from a table XML element and add them as table-row elements.
 * Strips XML properties to extract only human-readable text.
 */
function extractTableRows(tableXml: string, elements: DocxElement[]): void {
  const rowRegex = /<w:tr[ >][\s\S]*?<\/w:tr>/g;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(tableXml)) !== null) {
    const rowXml = rowMatch[0];
    const cellTexts: string[] = [];
    // Match cell content — extract paragraphs within each cell
    const cellRegex = /<w:tc[ >]([\s\S]*?)<\/w:tc>/g;
    let cellMatch;

    while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
      // Extract text from all paragraphs in this cell
      const cellXml = cellMatch[1];
      let cellText = '';
      const pRegex = /<w:p[ >][\s\S]*?<\/w:p>/g;
      let pMatch;
      while ((pMatch = pRegex.exec(cellXml)) !== null) {
        const pText = extractParagraphText(pMatch[0]);
        if (pText.trim()) {
          cellText += (cellText ? ' ' : '') + pText.trim();
        }
      }
      cellTexts.push(cellText);
    }

    const rowText = cellTexts.join(' | ');
    if (rowText.replace(/\|/g, '').trim()) {
      elements.push({ type: 'table-row', text: rowText });
    }
  }
}
