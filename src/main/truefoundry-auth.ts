import * as msal from '@azure/msal-node';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BrowserWindow } from 'electron';
import { AZ_AVATAR_DIR } from './config';

// Azure AD public client registration for TrueFoundry AI Gateway access
const TFY_CLIENT_ID = 'f567f96d-27de-4037-95f0-3d0483eb6c65';
const AUTHORITY = 'https://login.microsoftonline.com/af8e89a3-d9ac-422f-ad06-cc4eb4214314';
const REDIRECT_URI = 'https://login.microsoftonline.com/common/oauth2/nativeapp';
const SCOPES = ['openid', 'profile', 'email'];

const AUTH_TIMEOUT_MS = 120_000;
const TOKEN_CACHE_PATH = path.join(AZ_AVATAR_DIR, 'gateway-token-cache.json');

/**
 * TrueFoundry authentication via Azure AD ID token.
 *
 * Uses a public client with auth code + PKCE flow:
 * 1. Try silent token refresh from cached refresh token
 * 2. If silent fails, open Azure AD login in a BrowserWindow
 * 3. Capture the authorization code from the redirect
 * 4. Exchange the code for an ID token using MSAL
 * 5. The ID token is used directly as the AI Gateway key
 *
 * Token cache is persisted to ~/.az-avatar/gateway-token-cache.json
 * so refresh tokens survive app restarts.
 */
export class TrueFoundryAuth {
  private mainWindow: BrowserWindow | null = null;
  private pca: msal.PublicClientApplication;
  private account: msal.AccountInfo | null = null;

  constructor() {
    this.pca = new msal.PublicClientApplication({
      auth: {
        clientId: TFY_CLIENT_ID,
        authority: AUTHORITY,
      },
      cache: {
        cachePlugin: {
          beforeCacheAccess: async (ctx: msal.TokenCacheContext) => {
            try {
              if (fs.existsSync(TOKEN_CACHE_PATH)) {
                ctx.tokenCache.deserialize(fs.readFileSync(TOKEN_CACHE_PATH, 'utf-8'));
              }
            } catch { /* ignore */ }
          },
          afterCacheAccess: async (ctx: msal.TokenCacheContext) => {
            if (ctx.cacheHasChanged) {
              const dir = path.dirname(TOKEN_CACHE_PATH);
              if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(TOKEN_CACHE_PATH, ctx.tokenCache.serialize());
            }
          },
        },
      },
    });
  }

  setMainWindow(window: BrowserWindow): void {
    this.mainWindow = window;
  }

  /**
   * Authenticate via Azure AD and return the ID token + user profile from token claims.
   * Tries silent refresh first (from cached refresh token), falls back to interactive login.
   */
  async authenticate(): Promise<{
    idToken: string;
    profile: { name: string; email: string; id: string };
  }> {
    console.log('[TrueFoundryAuth] Starting authentication...');

    // Try silent token refresh first
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    if (accounts.length > 0) {
      this.account = accounts[0];
      try {
        const result = await this.pca.acquireTokenSilent({
          account: this.account,
          scopes: SCOPES,
        });
        if (result?.idToken) {
          console.log('[TrueFoundryAuth] Token refreshed silently');
          return this.extractResult(result);
        }
      } catch {
        console.log('[TrueFoundryAuth] Silent refresh failed, will try interactive login');
      }
    }

    // Interactive login via BrowserWindow
    const verifier = this.generateCodeVerifier();
    const challenge = this.generateCodeChallenge(verifier);

    const authUrl = await this.pca.getAuthCodeUrl({
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
    });

    console.log('[TrueFoundryAuth] Opening Azure AD login...');
    const authCode = await this.openAuthPopup(authUrl);
    console.log('[TrueFoundryAuth] Authorization code captured, exchanging for token...');

    const result = await this.pca.acquireTokenByCode({
      code: authCode,
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
      codeVerifier: verifier,
    });

    if (!result?.idToken) {
      throw new Error('Azure AD did not return an ID token');
    }

    if (result.account) {
      this.account = result.account;
    }

    console.log('[TrueFoundryAuth] ID token obtained via interactive login');
    return this.extractResult(result);
  }

  /**
   * Silently refresh the ID token using the cached refresh token.
   * Returns null if no cached account or refresh fails.
   */
  async refreshToken(): Promise<string | null> {
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    if (accounts.length === 0) return null;

    try {
      const result = await this.pca.acquireTokenSilent({
        account: accounts[0],
        scopes: SCOPES,
        forceRefresh: true,
      });
      if (result?.idToken) {
        console.log('[TrueFoundryAuth] Token refreshed silently');
        return result.idToken;
      }
    } catch (e) {
      console.warn('[TrueFoundryAuth] Silent token refresh failed:', e);
    }
    return null;
  }

  private extractResult(result: msal.AuthenticationResult): {
    idToken: string;
    profile: { name: string; email: string; id: string };
  } {
    const claims = result.idTokenClaims as Record<string, any> || {};
    const email = claims.email || claims.preferred_username || claims.upn || '';
    return {
      idToken: result.idToken,
      profile: {
        name: claims.name || '',
        email,
        id: email.split('@')[0],
      },
    };
  }

  private generateCodeVerifier(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  private generateCodeChallenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  /**
   * Open a BrowserWindow for Azure AD login and capture the auth code.
   * Same popup pattern as OutlookAuth to avoid macOS black-screen bug.
   */
  private openAuthPopup(authUrl: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const mainBounds = this.mainWindow?.getBounds();
      const popupWidth = 500;
      const popupHeight = 700;
      const x = mainBounds
        ? Math.round(mainBounds.x + (mainBounds.width - popupWidth) / 2)
        : undefined;
      const y = mainBounds
        ? Math.round(mainBounds.y + (mainBounds.height - popupHeight) / 2)
        : undefined;

      const authWindow = new BrowserWindow({
        width: popupWidth,
        height: popupHeight,
        x,
        y,
        modal: false,
        show: false,
        closable: true,
        minimizable: false,
        maximizable: false,
        alwaysOnTop: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
        },
        title: 'Sign in — AI Gateway',
        backgroundColor: '#ffffff',
        autoHideMenuBar: true,
      });

      let settled = false;

      const finish = (error?: Error, code?: string) => {
        if (settled) return;
        settled = true;

        authWindow.removeAllListeners('closed');
        if (!authWindow.isDestroyed()) {
          authWindow.close();
        }
        this.restoreMainWindow();

        if (error) reject(error);
        else resolve(code!);
      };

      const timeout = setTimeout(() => {
        finish(new Error('Authentication timed out after 2 minutes'));
      }, AUTH_TIMEOUT_MS);

      authWindow.once('ready-to-show', () => authWindow.show());

      authWindow.on('closed', () => {
        clearTimeout(timeout);
        finish(new Error('Authentication cancelled — login window was closed'));
      });

      // Intercept redirects to capture the auth code
      const handleRedirect = (url: string) => {
        if (!url.startsWith(REDIRECT_URI)) return;
        try {
          const parsed = new URL(url);
          const error = parsed.searchParams.get('error');
          if (error) {
            const desc = parsed.searchParams.get('error_description') || error;
            clearTimeout(timeout);
            finish(new Error(`Azure AD error: ${desc}`));
            return;
          }
          const code = parsed.searchParams.get('code');
          if (code) {
            console.log('[TrueFoundryAuth] Captured auth code from redirect');
            clearTimeout(timeout);
            finish(undefined, code);
          }
        } catch (e) {
          console.warn('[TrueFoundryAuth] Error parsing redirect:', e);
        }
      };

      authWindow.webContents.on('will-redirect', (_event, url) => handleRedirect(url));
      authWindow.webContents.on('will-navigate', (_event, url) => handleRedirect(url));

      authWindow.loadURL(authUrl);
    });
  }

  /**
   * Restore main window focus to prevent macOS black screen.
   */
  private restoreMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    try {
      if (this.mainWindow.isMinimized()) this.mainWindow.restore();
      this.mainWindow.focus();
      const bounds = this.mainWindow.getBounds();
      this.mainWindow.setBounds({ ...bounds, width: bounds.width + 1 });
      setTimeout(() => {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.setBounds(bounds);
        }
      }, 50);
    } catch (e) {
      console.warn('[TrueFoundryAuth] Error restoring main window:', e);
    }
  }
}
