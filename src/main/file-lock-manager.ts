import * as path from 'path';

/**
 * File Lock Manager — prevents concurrent file writes across conversations.
 *
 * When a conversation writes to a file, it acquires a hard lock.
 * Other conversations are BLOCKED from writing to that file until
 * the lock is released (when the conversation's streaming ends).
 *
 * This is an in-memory singleton — locks don't persist across app restarts.
 */

interface LockEntry {
  conversationId: string;
  conversationTitle?: string;
  acquiredAt: number;
}

/** Resolve a file path to a canonical form for lock comparison */
function canonicalize(filePath: string): string {
  if (filePath.startsWith('~')) {
    filePath = filePath.replace(/^~/, process.env.HOME || '');
  }
  return path.resolve(filePath);
}

/** Tools that perform file write operations */
export const WRITE_TOOLS = new Set([
  'write_file',
  'replace_in_file',
  'insert_at_line',
  'delete_lines',
  'save_editor_to_file',
  'docx_create',
  'xlsx_create',
]);

/**
 * Extract the file path from tool arguments for write operations.
 * Returns null if no path can be extracted.
 */
export function extractFilePath(toolName: string, args: Record<string, unknown>): string | null {
  if (!WRITE_TOOLS.has(toolName)) return null;
  const filePath = args.path as string | undefined;
  return filePath ? canonicalize(filePath) : null;
}

class FileLockManager {
  /** Map of canonical file path → lock entry */
  private locks = new Map<string, LockEntry>();

  /**
   * Try to acquire a lock on a file for a conversation.
   * Returns { ok: true } if the lock was acquired (or already held by this conversation).
   * Returns { ok: false, holder, title } if another conversation holds the lock.
   */
  acquireLock(
    filePath: string,
    conversationId: string,
    conversationTitle?: string
  ): { ok: true } | { ok: false; holder: string; title?: string } {
    const canonical = canonicalize(filePath);
    const existing = this.locks.get(canonical);

    if (!existing) {
      // No lock — acquire it
      this.locks.set(canonical, { conversationId, conversationTitle, acquiredAt: Date.now() });
      console.log(`🔒 Lock acquired: ${path.basename(canonical)} → conv ${conversationId.substring(0, 20)}`);
      return { ok: true };
    }

    if (existing.conversationId === conversationId) {
      // Already held by this conversation — OK
      return { ok: true };
    }

    // Locked by another conversation
    console.log(`🔒 Lock BLOCKED: ${path.basename(canonical)} held by conv ${existing.conversationId.substring(0, 20)}, requested by ${conversationId.substring(0, 20)}`);
    return { ok: false, holder: existing.conversationId, title: existing.conversationTitle };
  }

  /** Release a specific file lock (only if held by the given conversation) */
  releaseLock(filePath: string, conversationId: string): void {
    const canonical = canonicalize(filePath);
    const existing = this.locks.get(canonical);
    if (existing && existing.conversationId === conversationId) {
      this.locks.delete(canonical);
      console.log(`🔓 Lock released: ${path.basename(canonical)} by conv ${conversationId.substring(0, 20)}`);
    }
  }

  /** Release ALL locks held by a conversation (called when streaming ends) */
  releaseAllForConversation(conversationId: string): void {
    const released: string[] = [];
    for (const [filePath, entry] of this.locks) {
      if (entry.conversationId === conversationId) {
        released.push(path.basename(filePath));
        this.locks.delete(filePath);
      }
    }
    if (released.length > 0) {
      console.log(`🔓 Released ${released.length} lock(s) for conv ${conversationId.substring(0, 20)}: ${released.join(', ')}`);
    }
  }

  /** Get the conversation ID holding a lock on a file, or undefined */
  getLockHolder(filePath: string): LockEntry | undefined {
    return this.locks.get(canonicalize(filePath));
  }

  /** Get all files locked by a conversation */
  getLocksForConversation(conversationId: string): string[] {
    const result: string[] = [];
    for (const [filePath, entry] of this.locks) {
      if (entry.conversationId === conversationId) {
        result.push(filePath);
      }
    }
    return result;
  }

  /** Get total number of active locks (for debugging) */
  get size(): number {
    return this.locks.size;
  }
}

/** Singleton instance */
export const fileLockManager = new FileLockManager();
