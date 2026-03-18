/**
 * WhisperService — local speech-to-text using whisper-cli (whisper.cpp)
 *
 * Expects `whisper-cli` on PATH and a GGML model file.
 * Converts audio to WAV 16kHz mono via ffmpeg, then runs whisper-cli.
 */

import { execFile, execSync } from 'child_process';
import { writeFileSync, unlinkSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import * as log from 'electron-log';

// Default model path — user can override via WHISPER_MODEL env var
const DEFAULT_MODEL_PATHS = [
  join(process.env.HOME || '~', '.local', 'share', 'whisper', 'ggml-base.en.bin'),
  join(process.env.HOME || '~', 'whisper-models', 'ggml-base.en.bin'),
  '/usr/local/share/whisper/ggml-base.en.bin',
];

export class WhisperService {
  private whisperPath: string | null = null;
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
      // Find whisper-cli (could be whisper-cli or whisper)
      for (const name of ['whisper-cli', 'whisper']) {
        try {
          const path = execSync(`which ${name}`, { encoding: 'utf-8' }).trim();
          if (path) {
            this.whisperPath = path;
            log.info(`[WhisperService] Found whisper at: ${path}`);
            break;
          }
        } catch {
          // not found, try next
        }
      }

      // Find ffmpeg
      try {
        this.ffmpegPath = execSync('which ffmpeg', { encoding: 'utf-8' }).trim();
        log.info(`[WhisperService] Found ffmpeg at: ${this.ffmpegPath}`);
      } catch {
        log.warn('[WhisperService] ffmpeg not found — will try raw WAV');
      }

      // Find model
      const envModel = process.env.WHISPER_MODEL;
      if (envModel && existsSync(envModel)) {
        this.modelPath = envModel;
      } else {
        for (const p of DEFAULT_MODEL_PATHS) {
          if (existsSync(p)) {
            this.modelPath = p;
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

      // Convert to WAV 16kHz mono (required by whisper.cpp)
      if (this.ffmpegPath) {
        await this.runCommand(this.ffmpegPath, [
          '-y', '-i', tmpInput,
          '-ar', '16000',
          '-ac', '1',
          '-c:a', 'pcm_s16le',
          tmpWav,
        ]);
      } else {
        // If no ffmpeg, hope the input is already WAV
        // This won't work for webm — ffmpeg is really needed
        return { success: false, error: 'ffmpeg required for audio conversion' };
      }

      // Run whisper
      const result = await this.runCommand(this.whisperPath, [
        '-m', this.modelPath,
        '-f', tmpWav,
        '--no-timestamps',
        '-t', '4',           // threads
        '--language', 'en',
      ]);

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

  private runCommand(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { timeout: 30000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`${cmd} failed: ${stderr || err.message}`));
        } else {
          resolve({ stdout, stderr });
        }
      });
    });
  }
}
