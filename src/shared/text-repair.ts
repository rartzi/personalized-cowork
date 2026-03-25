/**
 * text-repair.ts — Detect and repair Unicode mojibake (UTF-8 decoded as cp1252/Latin-1).
 *
 * Common corruption pattern:
 *   🌿 (U+1F33F, UTF-8: F0 9F 8C BF) → "ðŸŒ¿" (each byte interpreted as cp1252)
 *   — (U+2014, UTF-8: E2 80 94)       → "â€"" (each byte interpreted as cp1252)
 *
 * This module provides functions to detect and repair such corruption.
 */

/**
 * Map of cp1252 code points (0x80–0x9F) that differ from Latin-1.
 * cp1252 maps these to visible characters, while Latin-1 leaves them as control chars.
 */
const CP1252_MAP: Record<number, number> = {
  0x80: 0x20AC, // €
  0x82: 0x201A, // ‚
  0x83: 0x0192, // ƒ
  0x84: 0x201E, // „
  0x85: 0x2026, // …
  0x86: 0x2020, // †
  0x87: 0x2021, // ‡
  0x88: 0x02C6, // ˆ
  0x89: 0x2030, // ‰
  0x8A: 0x0160, // Š
  0x8B: 0x2039, // ‹
  0x8C: 0x0152, // Œ
  0x8E: 0x017D, // Ž
  0x91: 0x2018, // '
  0x92: 0x2019, // '
  0x93: 0x201C, // "
  0x94: 0x201D, // "
  0x95: 0x2022, // •
  0x96: 0x2013, // –
  0x97: 0x2014, // —
  0x98: 0x02DC, // ˜
  0x99: 0x2122, // ™
  0x9A: 0x0161, // š
  0x9B: 0x203A, // ›
  0x9C: 0x0153, // œ
  0x9E: 0x017E, // ž
  0x9F: 0x0178, // Ÿ
};

/** Reverse map: cp1252 Unicode code point → original byte value */
const REVERSE_CP1252: Map<number, number> = new Map();
for (const [byte, unicode] of Object.entries(CP1252_MAP)) {
  REVERSE_CP1252.set(unicode, Number(byte));
}

/**
 * Convert a character to its original byte value, reversing cp1252 decoding.
 * Characters in 0x00–0xFF range map directly; cp1252 specials are reverse-mapped.
 */
function charToByte(ch: string): number | null {
  const code = ch.charCodeAt(0);
  // Direct Latin-1 range (0x00–0xFF excluding 0x80–0x9F which may be cp1252)
  if (code <= 0xFF) {
    // Check if this code point is in the cp1252 gap (0x80-0x9F)
    // These are control chars in Latin-1 but mapped in cp1252
    return code;
  }
  // Check reverse cp1252 map
  const byte = REVERSE_CP1252.get(code);
  if (byte !== undefined) return byte;
  return null;
}

/**
 * Detect whether a string contains mojibake patterns (UTF-8 decoded as cp1252/Latin-1).
 *
 * Looks for sequences of characters in the 0x80–0xFF/cp1252 range that form valid
 * UTF-8 multi-byte sequences when interpreted as bytes.
 */
export function hasMojibake(text: string): boolean {
  // Quick heuristic: check for common mojibake patterns using Unicode escapes
  // These detect cp1252 characters that appear when UTF-8 bytes are misread
  const mojibakePatterns = [
    /\u00C3[\u0080-\u00BF]/,          // 2-byte UTF-8 lead C3 + continuation
    /\u00C2[\u0080-\u00BF]/,          // 2-byte UTF-8 lead C2 + continuation
    /\u00E2[\u0080-\u00BF]{2}/,       // 3-byte UTF-8 lead E2 + 2 continuations
    /\u00F0[\u009F\u0178][\u0080-\u00BF]{2}/, // 4-byte emoji (F0 9F XX XX)
  ];

  return mojibakePatterns.some(p => p.test(text));
}

/**
 * Attempt to repair mojibake by reversing the cp1252/Latin-1 misinterpretation.
 *
 * Strategy: scan for sequences of high-byte characters that could be valid UTF-8
 * when interpreted as raw bytes, and decode them as UTF-8.
 *
 * Returns the original string if no mojibake is detected or repair fails.
 */
export function repairMojibake(text: string): string {
  if (!text || !hasMojibake(text)) return text;

  try {
    // Convert each character back to its byte value (reversing cp1252 decoding)
    const bytes: number[] = [];
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      const byte = charToByte(ch);
      if (byte !== null && byte <= 0xFF) {
        bytes.push(byte);
      } else if (code <= 0x7F) {
        // ASCII — pass through
        bytes.push(code);
      } else {
        // Character that doesn't map to a single byte — can't be part of mojibake
        // This means the text is a mix of mojibake and real Unicode
        // Fall back to pattern-based repair
        return patternRepair(text);
      }
    }

    // Try decoding as UTF-8
    const uint8 = new Uint8Array(bytes);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const repaired = decoder.decode(uint8);

    // Sanity check: the repaired text should be shorter (fewer characters)
    // and shouldn't contain the same mojibake patterns
    if (repaired.length < text.length && !hasMojibake(repaired)) {
      return repaired;
    }
  } catch {
    // UTF-8 decoding failed — try pattern-based repair
  }

  return patternRepair(text);
}

/**
 * Pattern-based repair: fix mojibake sequences using byte-level reconstruction.
 * This handles mixed content (some mojibake, some valid Unicode) by finding
 * sequences that look like misinterpreted UTF-8 bytes and re-decoding them.
 *
 * Strategy: use regex to find multi-byte UTF-8 patterns where each byte was
 * decoded as a separate cp1252/Latin-1 character, then reconstruct the original
 * bytes and decode as UTF-8.
 */
function patternRepair(text: string): string {
  let result = text;

  // Fix 4-byte emoji sequences (F0 9F XX XX pattern)
  // \u00F0 = byte F0, \u0178 or \u009F = byte 9F (cp1252)
  // Bytes 3 & 4 are in 0x80-0xBF range
  result = result.replace(
    /\u00F0[\u009F\u0178]([\u0080-\u00BF])([\u0080-\u00BF])/g,
    (_match, b3: string, b4: string) => {
      try {
        const byte3 = charToByte(b3);
        const byte4 = charToByte(b4);
        if (byte3 !== null && byte4 !== null) {
          const uint8 = new Uint8Array([0xF0, 0x9F, byte3, byte4]);
          return new TextDecoder('utf-8', { fatal: true }).decode(uint8);
        }
      } catch { /* ignore */ }
      return _match;
    }
  );

  // Fix 3-byte sequences: \u00E2 (byte E2) + 2 continuation bytes
  result = result.replace(
    /\u00E2([\u0080-\u00BF])([\u0080-\u00BF])/g,
    (_match, b2: string, b3: string) => {
      try {
        const byte2 = charToByte(b2);
        const byte3 = charToByte(b3);
        if (byte2 !== null && byte3 !== null) {
          const uint8 = new Uint8Array([0xE2, byte2, byte3]);
          return new TextDecoder('utf-8', { fatal: true }).decode(uint8);
        }
      } catch { /* ignore */ }
      return _match;
    }
  );

  // Fix 2-byte sequences: \u00C3 (byte C3) + continuation byte
  result = result.replace(
    /\u00C3([\u0080-\u00BF])/g,
    (_match, b2: string) => {
      try {
        const byte2 = charToByte(b2);
        if (byte2 !== null) {
          const uint8 = new Uint8Array([0xC3, byte2]);
          return new TextDecoder('utf-8', { fatal: true }).decode(uint8);
        }
      } catch { /* ignore */ }
      return _match;
    }
  );

  // Fix \u00C2 (byte C2) + continuation byte (U+0080-U+00BF range)
  result = result.replace(
    /\u00C2([\u0080-\u00BF])/g,
    (_match, b2: string) => {
      try {
        const byte2 = charToByte(b2);
        if (byte2 !== null) {
          const uint8 = new Uint8Array([0xC2, byte2]);
          return new TextDecoder('utf-8', { fatal: true }).decode(uint8);
        }
      } catch { /* ignore */ }
      return _match;
    }
  );

  return result;
}
