/**
 * TTS Service — Text-to-Speech via Google Chirp on AI Gateway
 *
 * Calls the OpenAI-compatible /audio/speech endpoint with the Chirp 3 model.
 * Returns MP3 audio which is played via macOS `afplay`.
 * Falls back to macOS `say` command if the API call fails.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { exec, ChildProcess } from 'child_process';
import { promisify } from 'util';
import * as log from 'electron-log';

const execPromise = promisify(exec);

/** Default Chirp model on the AI Gateway */
const DEFAULT_TTS_MODEL = 'google-vertex-4682/chirp_3';

/** Default voice for Chirp */
const DEFAULT_TTS_VOICE = 'en-US-Chirp3-HD-Charon';

/** Fallback macOS voice and rate */
const FALLBACK_VOICE = 'Daniel';
const FALLBACK_RATE = 175;

/** Temp directory for audio files */
const TTS_TEMP_DIR = path.join(os.tmpdir(), 'az-avatar-tts');

/** Full PATH for macOS Electron (Finder launches with minimal PATH) */
const FULL_PATH = [
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  process.env.PATH || '',
].join(':');

export interface TtsConfig {
  gatewayUrl: string;
  apiKey: string;
  model?: string;
  voice?: string;
}

export class TtsService {
  private config: TtsConfig | null = null;
  private currentProcess: ChildProcess | null = null;

  /**
   * Configure the TTS service with AI Gateway credentials.
   * Must be called before speak() can use the Chirp API.
   */
  configure(config: TtsConfig): void {
    this.config = config;
    log.info(`[TTS] Configured: model=${config.model || DEFAULT_TTS_MODEL}, voice=${config.voice || DEFAULT_TTS_VOICE}`);
  }

  /** Get the currently configured voice ID */
  getVoice(): string {
    return this.config?.voice || DEFAULT_TTS_VOICE;
  }

  /** Update the voice (persists only in memory; caller saves to settings.json) */
  setVoice(voiceId: string): void {
    if (this.config) {
      this.config.voice = voiceId;
      log.info(`[TTS] Voice changed to: ${voiceId}`);
    }
  }

  /**
   * Speak text aloud using Chirp API, with fallback to macOS `say`.
   * Kills any currently playing audio first to prevent overlap.
   */
  async speak(text: string): Promise<{ text: string }> {
    await this.stop();

    if (this.config?.gatewayUrl && this.config?.apiKey) {
      try {
        const audioBuffer = await this.callChirpApi(text);
        await this.playAudioBuffer(audioBuffer);
        return { text: `Spoke (Chirp): "${text.substring(0, 100)}${text.length > 100 ? '...' : ''}"` };
      } catch (err: any) {
        log.warn(`[TTS] Chirp API failed, falling back to macOS say: ${err.message}`);
      }
    }

    await this.speakWithSay(text);
    return { text: `Spoke (say): "${text.substring(0, 100)}${text.length > 100 ? '...' : ''}"` };
  }

  /**
   * Preview a specific voice by playing sample text.
   * Stops any currently playing audio first.
   * @param voiceId - The voice ID to preview (e.g. "en-US-Chirp3-HD-Charon")
   * @param text - The sample text to speak
   */
  async previewVoice(voiceId: string, text: string): Promise<void> {
    await this.stop();

    if (!this.config?.gatewayUrl || !this.config?.apiKey) {
      throw new Error('TTS service not configured');
    }

    const audioBuffer = await this.callChirpApi(text, voiceId);
    await this.playAudioBuffer(audioBuffer);
  }

  /**
   * Stop any currently playing audio (both afplay and say).
   */
  async stop(): Promise<void> {
    try {
      if (this.currentProcess && !this.currentProcess.killed) {
        this.currentProcess.kill('SIGTERM');
        this.currentProcess = null;
      }
      await execPromise('killall afplay 2>/dev/null || true', { env: { ...process.env, PATH: FULL_PATH } });
      await execPromise('killall say 2>/dev/null || true', { env: { ...process.env, PATH: FULL_PATH } });
    } catch {
      // Ignore — no process to kill
    }
  }

  /**
   * Call the Chirp API. Accepts optional voice override for previews.
   */
  private async callChirpApi(text: string, voiceOverride?: string): Promise<Buffer> {
    const model = this.config!.model || DEFAULT_TTS_MODEL;
    const voice = voiceOverride || this.config!.voice || DEFAULT_TTS_VOICE;
    const url = `${this.config!.gatewayUrl}/audio/speech`;

    log.info(`[TTS] Calling Chirp API: model=${model}, voice=${voice}, text="${text.substring(0, 60)}..."`);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `JWT ${this.config!.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, input: text, voice }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Chirp API returned ${response.status}: ${errorText.substring(0, 200)}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    log.info(`[TTS] Received ${buffer.length} bytes of audio`);
    return buffer;
  }

  /**
   * Play an audio buffer by writing to temp file and using afplay.
   */
  private async playAudioBuffer(buffer: Buffer): Promise<void> {
    await fs.mkdir(TTS_TEMP_DIR, { recursive: true });
    const tempFile = path.join(TTS_TEMP_DIR, `tts-${Date.now()}.mp3`);
    await fs.writeFile(tempFile, buffer);

    try {
      await this.playFile(tempFile);
    } finally {
      fs.unlink(tempFile).catch(() => {});
    }
  }

  /**
   * Play an audio file using afplay (macOS).
   */
  private playFile(filePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = exec(
        `afplay "${filePath}"`,
        { env: { ...process.env, PATH: FULL_PATH } },
        (error) => {
          this.currentProcess = null;
          if (error && !error.killed && error.code !== null) {
            if (error.signal === 'SIGTERM' || error.code === 137) {
              resolve();
            } else {
              reject(error);
            }
          } else {
            resolve();
          }
        }
      );
      this.currentProcess = child;
    });
  }

  /**
   * Fallback: speak using macOS `say` command.
   */
  private speakWithSay(text: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const sanitizedText = text.replace(/'/g, "'\\''");
      const cmd = `say -v "${FALLBACK_VOICE}" -r ${FALLBACK_RATE} '${sanitizedText}'`;

      const child = exec(
        cmd,
        { env: { ...process.env, PATH: FULL_PATH } },
        (error) => {
          this.currentProcess = null;
          if (error && !error.killed && error.code !== null) {
            if (error.signal === 'SIGTERM') {
              resolve();
            } else {
              log.error(`[TTS] say error: ${error.message}`);
              reject(error);
            }
          } else {
            resolve();
          }
        }
      );
      this.currentProcess = child;
    });
  }
}

/** Singleton TTS service instance */
export const ttsService = new TtsService();
