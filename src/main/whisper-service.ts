/**
 * WhisperService — local speech-to-text using whisper-cli (whisper.cpp)
 *
 * Resolution order for binaries & model:
 * 1. Bundled in the app's `models/` directory (extraResources in packaged app, or repo root in dev)
 * 2. System PATH (e.g. `whisper-cli` installed via Homebrew)
 * 3. Common install locations
 *
 * Converts audio to WAV 16kHz mono via ffmpeg, then runs whisper-cli.
 */

import { execFile, execSync } from 'child_process';
import { writeFileSync, unlinkSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { app } from 'electron';
import * as log from 'electron-log';

/** Candidate paths for the whisper model file.
 *  Prefer larger models (better multilingual support) over smaller ones.
 *  User models in ~/.az-avatar/models/ are checked first so users can
 *  upgrade without rebuilding the app.
 */
function getModelCandidates(): string[] {
  const home = process.env.HOME || '~';
  const modelNames = ['ggml-base.bin'];
  const candidates: string[] = [];

  for (const model of modelNames) {
    // User data directory (highest priority — user can drop in a better model)
    candidates.push(join(process.env.AZ_AVATAR_DIR || join(home, '.az-avatar'), 'models', model));
    // Bundled with the app (packaged)
    candidates.push(join(process.resourcesPath || '', 'models', model));
    // Repo root (dev mode)
    candidates.push(join(app.getAppPath(), 'models', model));
  }

  return candidates;
}

/** Candidate paths for the whisper-cli binary */
function getWhisperCliCandidates(): string[] {
  return [
    // Bundled with the app (packaged)
    join(process.resourcesPath || '', 'models', 'whisper-cli'),
    // Repo root (dev mode)
    join(app.getAppPath(), 'models', 'whisper-cli'),
  ];
}

/** Get the directory containing shared libraries for whisper-cli */
function getWhisperLibDir(whisperPath: string): string {
  // The dylibs live alongside the whisper-cli binary
  return join(whisperPath, '..');
}

export class WhisperService {
  private whisperPath: string | null = null;
  private whisperLibDir: string | null = null;
  private ffmpegPath: string | null = null;
  private modelPath: string | null = null;
  private checked = false;

  /**
   * Check if whisper-cli and ffmpeg are available on the system
   */
  async isAvailable(): Promise<boolean> {
    if (this.checked) {
      return !!(this.whisperPath && this.modelPath);
    }
    this.checked = true;

    try {
      // 1. Find whisper-cli — try bundled first, then PATH
      for (const candidate of getWhisperCliCandidates()) {
        if (existsSync(candidate)) {
          this.whisperPath = candidate;
          this.whisperLibDir = getWhisperLibDir(candidate);
          log.info(`[WhisperService] Found bundled whisper-cli at: ${candidate}`);
          break;
        }
      }

      if (!this.whisperPath) {
        // Fall back to system PATH
        for (const name of ['whisper-cli', 'whisper']) {
          try {
            const found = execSync(`which ${name}`, { encoding: 'utf-8' }).trim();
            if (found) {
              this.whisperPath = found;
              log.info(`[WhisperService] Found whisper on PATH: ${found}`);
              break;
            }
          } catch {
            // not found, try next
          }
        }
      }

      // 2. Find ffmpeg on PATH
      try {
        this.ffmpegPath = execSync('which ffmpeg', { encoding: 'utf-8' }).trim();
        log.info(`[WhisperService] Found ffmpeg at: ${this.ffmpegPath}`);
      } catch {
        log.warn('[WhisperService] ffmpeg not found — will not be able to convert audio');
      }

      // 3. Find model — try env var first, then candidates
      const envModel = process.env.WHISPER_MODEL;
      if (envModel && existsSync(envModel)) {
        this.modelPath = envModel;
      } else {
        for (const candidate of getModelCandidates()) {
          if (existsSync(candidate)) {
            this.modelPath = candidate;
            break;
          }
        }
      }

      if (this.modelPath) {
        log.info(`[WhisperService] Using model: ${this.modelPath}`);
      } else {
        log.warn('[WhisperService] No whisper model found');
      }

      const available = !!(this.whisperPath && this.modelPath);
      log.info(`[WhisperService] Available: ${available}`);
      return available;
    } catch (err) {
      log.error('[WhisperService] Error checking availability:', err);
      return false;
    }
  }

  /**
   * Transcribe audio buffer to text
   * @param audioBuffer Raw audio data (webm/opus from MediaRecorder)
   * @param format Audio format/mime type (e.g. 'audio/webm')
   */
  async transcribe(audioBuffer: Buffer, format: string): Promise<{ success: boolean; text?: string; error?: string }> {
    if (!this.whisperPath || !this.modelPath) {
      return { success: false, error: 'Whisper not available' };
    }

    const id = randomUUID().slice(0, 8);
    const tmpInput = join(tmpdir(), `voice-${id}.webm`);
    const tmpWav = join(tmpdir(), `voice-${id}.wav`);

    try {
      // Write input audio to temp file
      writeFileSync(tmpInput, audioBuffer);
      log.info(`[WhisperService] Wrote ${audioBuffer.length} bytes to ${tmpInput}`);

      // Verify file was written correctly
      if (!existsSync(tmpInput)) {
        return { success: false, error: 'Failed to write temp audio file' };
      }

      // Convert to WAV 16kHz mono (required by whisper.cpp)
      if (this.ffmpegPath) {
        log.info(`[WhisperService] Converting ${tmpInput} to WAV...`);
        await this.runCommand(this.ffmpegPath, [
          '-y', '-i', tmpInput,
          '-ar', '16000',
          '-ac', '1',
          '-c:a', 'pcm_s16le',
          tmpWav,
        ]);
        log.info(`[WhisperService] WAV conversion done: ${tmpWav}`);
      } else {
        return { success: false, error: 'ffmpeg required for audio conversion' };
      }

      // Run whisper-cli with DYLD_LIBRARY_PATH set for bundled dylibs
      const env: Record<string, string> = { ...process.env } as Record<string, string>;
      if (this.whisperLibDir) {
        env.DYLD_LIBRARY_PATH = this.whisperLibDir + (env.DYLD_LIBRARY_PATH ? `:${env.DYLD_LIBRARY_PATH}` : '');
      }

      const result = await this.runCommand(this.whisperPath, [
        '-m', this.modelPath,
        '-f', tmpWav,
        '--no-timestamps',
        '-t', '4',           // threads
        '--language', 'auto',
      ], { env });

      const text = result.stdout.trim();
      log.info(`[WhisperService] Transcribed ${audioBuffer.length} bytes → "${text.substring(0, 100)}..."`);
      return { success: true, text };

    } catch (err: any) {
      log.error('[WhisperService] Transcription error:', err);
      return { success: false, error: err.message || 'Transcription failed' };
    } finally {
      // Cleanup temp files
      try { unlinkSync(tmpInput); } catch { /* ignore */ }
      try { unlinkSync(tmpWav); } catch { /* ignore */ }
    }
  }

  private runCommand(
    cmd: string,
    args: string[],
    options?: { env?: Record<string, string> }
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        env: options?.env,
      }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`${cmd} failed: ${stderr || err.message}`));
        } else {
          resolve({ stdout, stderr });
        }
      });
    });
  }
}
