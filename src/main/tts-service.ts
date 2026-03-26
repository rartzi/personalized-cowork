/**
 * TTS Service — Text-to-Speech via Google Chirp on AI Gateway
 *
 * Calls the OpenAI-compatible /audio/speech endpoint with the Chirp 3 model.
 * Returns MP3 audio which is played via macOS `afplay`.
 * Falls back to macOS `say` command if the API call fails.
 *
 * Supports pipelined playback: while one block plays, the next block's audio
 * is being generated in parallel, minimising perceived latency.
 *
 * Uses a generation counter + AbortController to prevent overlapping speech:
 * each new speak()/stop() call cancels any in-flight API request from a previous call.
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
   * Generation counter: incremented on every speak()/stop() call.
   * After an async operation (API call, file write), the caller checks
   * whether the generation has changed; if so, it means a newer speak()
   * or stop() has been issued and the current one should bail out.
   */
  private generation = 0;

  /** AbortController for the in-flight Chirp API fetch */
  private currentAbort: AbortController | null = null;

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

  /** Get the current generation (for external cancellation checks) */
  getGeneration(): number {
    return this.generation;
  }

  /**
   * Speak text aloud using Chirp API, with fallback to macOS `say`.
   * Cancels any previous in-flight speak (API download or audio playback).
   */
  async speak(text: string): Promise<{ text: string }> {
    const gen = ++this.generation;
    log.info(`[TTS] speak() called, gen=${gen}, text length=${text.length}`);
    await this.killAudio();

    if (this.config?.gatewayUrl && this.config?.apiKey) {
      try {
        const audioBuffer = await this.callChirpApi(text, undefined, gen);
        if (gen !== this.generation) {
          log.info(`[TTS] speak() cancelled after API call (gen ${gen} vs ${this.generation})`);
          return { text: '[TTS cancelled]' };
        }
        await this.playAudioBuffer(audioBuffer, gen);
        return { text: `Spoke (Chirp): "${text.substring(0, 100)}${text.length > 100 ? '...' : ''}"` };
      } catch (err: any) {
        if (gen !== this.generation) return { text: '[TTS cancelled]' };
        log.warn(`[TTS] Chirp API failed, falling back to macOS say: ${err.message}`);
      }
    }

    if (gen !== this.generation) return { text: '[TTS cancelled]' };
    await this.speakWithSay(text);
    return { text: `Spoke (say): "${text.substring(0, 100)}${text.length > 100 ? '...' : ''}"` };
  }

  /**
   * Generate audio from text via Chirp API (public, for pipelined use).
   * Returns the audio buffer without playing it.
   * Checks generation for cancellation.
   */
  async generateAudio(text: string, gen: number): Promise<Buffer | null> {
    if (gen !== this.generation) return null;
    if (!this.config?.gatewayUrl || !this.config?.apiKey) return null;

    try {
      const buffer = await this.callChirpApi(text, undefined, gen);
      if (gen !== this.generation) return null;
      return buffer;
    } catch (err: any) {
      if (gen !== this.generation) return null;
      log.warn(`[TTS] generateAudio failed: ${err.message}`);
      return null;
    }
  }

  /**
   * Play a pre-generated audio buffer (public, for pipelined use).
   * Returns a promise that resolves when playback finishes.
   * Checks generation for cancellation.
   */
  async playBuffer(buffer: Buffer, gen: number): Promise<void> {
    if (gen !== this.generation) return;
    await this.playAudioBuffer(buffer, gen);
  }

  /**
   * Start a new pipeline session: bumps generation and kills any playing audio.
   * Returns the new generation number for callers to use in subsequent calls.
   */
  async startPipeline(): Promise<number> {
    const gen = ++this.generation;
    log.info(`[TTS] startPipeline() gen=${gen}`);
    await this.killAudio();
    return gen;
  }

  /**
   * Preview a specific voice by playing sample text.
   * Cancels any currently playing audio first.
   */
  async previewVoice(voiceId: string, text: string): Promise<void> {
    const gen = ++this.generation;
    await this.killAudio();

    if (!this.config?.gatewayUrl || !this.config?.apiKey) {
      throw new Error('TTS service not configured');
    }

    const audioBuffer = await this.callChirpApi(text, voiceId, gen);
    if (gen !== this.generation) return;
    await this.playAudioBuffer(audioBuffer, gen);
  }

  /**
   * Stop any currently playing or in-flight TTS.
   * Bumps the generation so any in-flight speak() will bail out,
   * aborts the fetch, and kills audio processes.
   */
  async stop(): Promise<void> {
    this.generation++;
    await this.killAudio();
  }

  /**
   * Kill running audio processes and abort in-flight fetch.
   * Does NOT bump generation — callers that need cancellation should bump first.
   */
  private async killAudio(): Promise<void> {
    // Abort any in-flight API fetch
    if (this.currentAbort) {
      this.currentAbort.abort();
      this.currentAbort = null;
    }

    // Kill playback process
    if (this.currentProcess && !this.currentProcess.killed) {
      this.currentProcess.kill('SIGTERM');
      this.currentProcess = null;
    }

    try {
      await execPromise('killall afplay 2>/dev/null || true', { env: { ...process.env, PATH: FULL_PATH } });
      await execPromise('killall say 2>/dev/null || true', { env: { ...process.env, PATH: FULL_PATH } });
    } catch {
      // Ignore — no process to kill
    }
  }

  /**
   * Call the Chirp API. Accepts optional voice override for previews.
   * Uses an AbortController so the fetch can be cancelled by a newer speak().
   */
  private async callChirpApi(text: string, voiceOverride?: string, gen?: number): Promise<Buffer> {
    const model = this.config!.model || DEFAULT_TTS_MODEL;
    const voice = voiceOverride || this.config!.voice || DEFAULT_TTS_VOICE;
    const url = `${this.config!.gatewayUrl}/audio/speech`;

    log.info(`[TTS] Calling Chirp API: model=${model}, voice=${voice}, text="${text.substring(0, 60)}..."`);

    // Create an abort controller for this request
    const abort = new AbortController();
    this.currentAbort = abort;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `JWT ${this.config!.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model, input: text, voice }),
        signal: abort.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Chirp API returned ${response.status}: ${errorText.substring(0, 200)}`);
      }

      // Check generation before reading the (potentially large) response body
      if (gen !== undefined && gen !== this.generation) {
        throw new Error('TTS cancelled by newer request');
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      log.info(`[TTS] Received ${buffer.length} bytes of audio`);
      return buffer;
    } finally {
      // Clear the abort controller if it's still ours
      if (this.currentAbort === abort) {
        this.currentAbort = null;
      }
    }
  }

  /**
   * Play an audio buffer by writing to temp file and using afplay.
   * Checks generation before starting playback.
   */
  private async playAudioBuffer(buffer: Buffer, gen?: number): Promise<void> {
    await fs.mkdir(TTS_TEMP_DIR, { recursive: true });
    const tempFile = path.join(TTS_TEMP_DIR, `tts-${Date.now()}.mp3`);
    await fs.writeFile(tempFile, buffer);
    log.info(`[TTS] Audio written to temp file: ${tempFile} (${buffer.length} bytes)`);

    // Bail out if a newer speak() was issued while writing the file
    if (gen !== undefined && gen !== this.generation) {
      log.info(`[TTS] Playback cancelled — generation changed (${gen} vs ${this.generation})`);
      fs.unlink(tempFile).catch(() => {});
      return;
    }

    try {
      log.info(`[TTS] Starting playback via afplay...`);
      await this.playFile(tempFile);
      log.info(`[TTS] Playback completed`);
    } catch (err: any) {
      log.error(`[TTS] Playback error: ${err.message}`);
    } finally {
      fs.unlink(tempFile).catch(() => {});
    }
  }

  /**
   * Play an audio file using afplay (macOS).
   */
  private playFile(filePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      log.info(`[TTS] Spawning afplay for: ${filePath}`);
      const child = exec(
        `afplay "${filePath}"`,
        { env: { ...process.env, PATH: FULL_PATH } },
        (error) => {
          this.currentProcess = null;
          if (error) {
            if (error.killed || error.signal === 'SIGTERM' || error.code === 137) {
              log.info(`[TTS] afplay killed (signal=${error.signal}, killed=${error.killed})`);
              resolve();
            } else {
              log.error(`[TTS] afplay error: code=${error.code}, signal=${error.signal}, msg=${error.message}`);
              reject(error);
            }
          } else {
            log.info(`[TTS] afplay finished normally`);
            resolve();
          }
        }
      );
      this.currentProcess = child;
      log.info(`[TTS] afplay spawned, pid=${child.pid}`);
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
