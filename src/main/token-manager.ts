/**
 * Token Manager — Centralized JWT token lifecycle management.
 *
 * Handles both proactive and reactive token renewal:
 * - **Proactive**: Refreshes the token every REFRESH_INTERVAL_MS (45 min) on a timer
 * - **Reactive**: Detects 401/jwt-expired errors and refreshes on demand
 *
 * The manager owns the current API key and notifies the app when it changes
 * via a callback, so the OpenAI client and ToolDiscoveryService can be rebuilt.
 */

import fs from 'fs';
import path from 'path';
import { TrueFoundryAuth } from './truefoundry-auth';
import { AZ_AVATAR_DIR } from './config';

const SETTINGS_PATH = path.join(AZ_AVATAR_DIR, 'settings.json');

/** Refresh proactively every 45 minutes (Azure AD ID tokens expire after ~1 hour) */
const REFRESH_INTERVAL_MS = 45 * 60 * 1000;

/** Minimum time between reactive refreshes to avoid stampedes (10 seconds) */
const MIN_REFRESH_GAP_MS = 10_000;

/** Pattern to detect auth/token errors in error messages */
const AUTH_ERROR_PATTERN = /401|unauthorized|jwt expired|token expired|invalid token|authentication failed/i;

/**
 * Callback invoked when the token is refreshed.
 * The app should use this to rebuild the OpenAI client and update ToolDiscovery.
 */
export type OnTokenRefreshed = (newToken: string) => void;

export class TokenManager {
  private tfAuth: TrueFoundryAuth;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRefreshTime = 0;
  private refreshInProgress: Promise<string | null> | null = null;
  private onTokenRefreshed: OnTokenRefreshed;

  constructor(onTokenRefreshed: OnTokenRefreshed) {
    this.tfAuth = new TrueFoundryAuth();
    this.onTokenRefreshed = onTokenRefreshed;
  }

  /**
   * Start the proactive refresh timer.
   * Also performs an immediate refresh to ensure the token is fresh at startup.
   */
  start(): void {
    // Immediate refresh at startup
    this.proactiveRefresh();

    // Schedule periodic refresh
    this.timer = setInterval(() => this.proactiveRefresh(), REFRESH_INTERVAL_MS);
    console.log(`[TokenManager] Proactive refresh timer started (every ${REFRESH_INTERVAL_MS / 60000} min)`);
  }

  /** Stop the proactive refresh timer. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      console.log('[TokenManager] Proactive refresh timer stopped');
    }
  }

  /** Pass through to TrueFoundryAuth for popup-based login. */
  setMainWindow(window: import('electron').BrowserWindow): void {
    this.tfAuth.setMainWindow(window);
  }

  /**
   * Check if an error indicates an expired/invalid token.
   * Call this from catch blocks on API calls.
   */
  isAuthError(error: unknown): boolean {
    if (!error) return false;

    // OpenAI SDK APIError with status 401
    if (typeof error === 'object' && error !== null) {
      const err = error as Record<string, unknown>;
      if (err.status === 401) return true;
      if (typeof err.code === 'string' && AUTH_ERROR_PATTERN.test(err.code)) return true;
    }

    // String-based detection
    const msg = error instanceof Error ? error.message : String(error);
    return AUTH_ERROR_PATTERN.test(msg);
  }

  /**
   * Reactively refresh the token after a 401 error.
   *
   * Returns true if the token was successfully refreshed (caller should retry).
   * Returns false if refresh failed (caller should propagate the error).
   *
   * Coalesces concurrent refresh attempts — if a refresh is already in progress,
   * subsequent calls wait for the same result.
   */
  async refreshAfterAuthError(): Promise<boolean> {
    // Rate-limit: don't refresh more than once every MIN_REFRESH_GAP_MS
    const now = Date.now();
    if (now - this.lastRefreshTime < MIN_REFRESH_GAP_MS) {
      console.log('[TokenManager] Skipping reactive refresh — too soon since last refresh');
      return false;
    }

    const token = await this.doRefresh();
    return token !== null;
  }

  /**
   * Internal refresh logic with coalescing.
   * If a refresh is already in flight, returns the same promise.
   */
  private async doRefresh(): Promise<string | null> {
    if (this.refreshInProgress) {
      console.log('[TokenManager] Refresh already in progress — waiting for it');
      return this.refreshInProgress;
    }

    this.refreshInProgress = this.performRefresh();
    try {
      return await this.refreshInProgress;
    } finally {
      this.refreshInProgress = null;
    }
  }

  /**
   * Actually perform the token refresh and update settings.
   */
  private async performRefresh(): Promise<string | null> {
    try {
      console.log('[TokenManager] Refreshing token...');
      const newToken = await this.tfAuth.refreshToken();

      if (!newToken) {
        console.warn('[TokenManager] Token refresh returned null (no cached account?)');
        return null;
      }

      this.lastRefreshTime = Date.now();

      // Persist to settings.json
      this.persistToken(newToken);

      // Notify the app to rebuild clients
      this.onTokenRefreshed(newToken);

      console.log('[TokenManager] Token refreshed successfully');
      return newToken;
    } catch (error) {
      console.error('[TokenManager] Token refresh failed:', error instanceof Error ? error.message : error);
      return null;
    }
  }

  /**
   * Proactive refresh triggered by the timer.
   * Failures are logged but don't crash — the reactive path will catch it.
   */
  private async proactiveRefresh(): Promise<void> {
    try {
      await this.doRefresh();
    } catch (error) {
      console.warn('[TokenManager] Proactive refresh failed (will retry next interval):', error);
    }
  }

  /**
   * Update settings.json with the new token.
   */
  private persistToken(token: string): void {
    try {
      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      const settings = JSON.parse(raw);
      settings['AI Gateway']['AI Gateway Key'] = token;
      fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2), 'utf-8');
    } catch (error) {
      console.warn('[TokenManager] Failed to persist token to settings.json:', error);
    }
  }
}
