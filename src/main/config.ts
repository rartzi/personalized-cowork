/**
 * Shared configuration constants.
 *
 * AZ_AVATAR_DIR — the root data directory for this avatar instance.
 * Defaults to ~/.az-avatar but can be overridden via the AZ_AVATAR_DIR
 * environment variable so that multiple instances can run side by side,
 * each with its own settings, memory, skills, and token cache.
 */
import * as os from 'os';
import * as path from 'path';

export const AZ_AVATAR_DIR =
  process.env.AZ_AVATAR_DIR || path.join(os.homedir(), '.az-avatar');
