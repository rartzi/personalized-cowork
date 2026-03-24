import * as msal from '@azure/msal-node';
import * as crypto from 'crypto';
import * as fs from 'fs';
import https from 'https';
import * as path from 'path';
import { BrowserWindow } from 'electron';

// AstraZeneca tenant authority
const AUTHORITY_HOST = 'https://login.microsoftonline.com/af8e89a3-d9ac-422f-ad06-cc4eb4214314';
const PUBLIC_CLIENT_ID = '1a7b1c48-8d45-4a42-8c1a-88eafe365742';

const SCOPES = [
  'Mail.Read',
  'Mail.Send',
  'Calendars.ReadWrite',
  'User.Read',
  // SharePoint permissions (Graph API)
  'Sites.Read.All',
  'Sites.ReadWrite.All',
  'Files.ReadWrite.All',
];

// Redirect URI for Electron native app
const REDIRECT_URI = 'https://login.microsoftonline.com/common/oauth2/nativeapp';

import { AZ_AVATAR_DIR } from '../config';

const TOKEN_CACHE_PATH = path.join(AZ_AVATAR_DIR, 'outlook-token-cache.json');

/**
 * Outlook & SharePoint Authentication using MSAL with interactive login.
 *
 * Uses OAuth2 Authorization Code flow with PKCE via a popup BrowserWindow.
 * 1. On first use, opens a Microsoft login popup
 * 2. User signs in (or is auto-signed in via SSO)
 * 3. Token is cached and refreshed silently from then on
 */
export class OutlookAuth {
  private pca: msal.PublicClientApplication;
  private account: msal.AccountInfo | null = null;
  private mainWindow: BrowserWindow | null = null;
  private authInProgress: Promise<string> | null = null;

  constructor() {
    const config: msal.Configuration = {
      auth: {
        clientId: PUBLIC_CLIENT_ID,
        authority: AUTHORITY_HOST,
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
    };
    this.pca = new msal.PublicClientApplication(config);
  }

  /** Set the main window reference (for positioning the auth popup). */
  setMainWindow(window: BrowserWindow) {
    this.mainWindow = window;
  }

  /**
   * Get an access token — silent first, then interactive popup.
   * Deduplicates concurrent auth requests (only one popup at a time).
   */
  async getToken(): Promise<string> {
    // Try silent first (cached/refresh token)
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    if (accounts.length > 0) {
      this.account = accounts[0];
      try {
        const result = await this.pca.acquireTokenSilent({
          account: this.account,
          scopes: SCOPES,
        });
        if (result?.accessToken) {
          console.log('[OutlookAuth] Token acquired silently');
          return result.accessToken;
        }
      } catch {
        console.log('[OutlookAuth] Silent token acquisition failed, will try interactive');
      }
    }

    // Interactive login — deduplicate concurrent requests
    if (this.authInProgress) {
      console.log('[OutlookAuth] Auth already in progress, waiting...');
      return this.authInProgress;
    }

    this.authInProgress = this.acquireTokenInteractive()
      .finally(() => { this.authInProgress = null; });

    return this.authInProgress;
  }

  /** Open a popup BrowserWindow for Microsoft SSO login (PKCE flow). */
  private async acquireTokenInteractive(): Promise<string> {
    console.log('[OutlookAuth] Starting interactive authentication...');

    const verifier = this.generateCodeVerifier();
    const challenge = this.generateCodeChallenge(verifier);
    const authUrl = await this.buildAuthUrl(challenge);

    // Open login popup and capture the auth code
    const authCode = await this.openAuthPopup(authUrl);

    // Exchange auth code for tokens
    const result = await this.pca.acquireTokenByCode({
      code: authCode,
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
      codeVerifier: verifier,
    });

    if (result?.account) {
      this.account = result.account;
      console.log(`[OutlookAuth] Authenticated as: ${result.account.username}`);
    }

    if (result?.accessToken) {
      return result.accessToken;
    }

    throw new Error('Interactive authentication failed — no access token received');
  }

  private async buildAuthUrl(codeChallenge: string): Promise<string> {
    return await this.pca.getAuthCodeUrl({
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
      codeChallenge,
      codeChallengeMethod: 'S256',
    });
  }

  /**
   * Open a BrowserWindow popup for Microsoft login.
   * Returns the authorization code from the redirect.
   *
   * IMPORTANT: Do NOT set `parent` on macOS — it causes the main window
   * to go black when the popup closes (Electron rendering bug).
   * Instead we position the popup near the main window manually.
   */
  private openAuthPopup(authUrl: string): Promise<string> {
    return new Promise((resolve, reject) => {
      // Position popup centered on main window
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
        // Do NOT set parent — causes black screen on macOS when popup closes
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
        title: 'Sign in to Microsoft',
        backgroundColor: '#ffffff',
        autoHideMenuBar: true,
      });

      let settled = false;

      /** Safely resolve/reject exactly once, then restore main window focus. */
      const finish = (error?: Error, code?: string) => {
        if (settled) return;
        settled = true;

        // Remove listeners to prevent double-fire
        authWindow.removeAllListeners('closed');

        // Close popup if still open
        if (!authWindow.isDestroyed()) {
          authWindow.close();
        }

        // Always restore main window focus to prevent black screen
        this.restoreMainWindow();

        if (error) {
          reject(error);
        } else {
          resolve(code!);
        }
      };

      // Show once ready
      authWindow.once('ready-to-show', () => {
        authWindow.show();
      });

      // User closed the window manually
      authWindow.on('closed', () => {
        finish(new Error('Authentication cancelled — login window was closed'));
      });

      // Watch for redirects carrying the auth code
      authWindow.webContents.on('will-redirect', (_event, url) => {
        this.handleRedirect(url, finish);
      });

      authWindow.webContents.on('will-navigate', (_event, url) => {
        this.handleRedirect(url, finish);
      });

      // Load the auth URL
      authWindow.loadURL(authUrl);
    });
  }

  /**
   * Handle redirect URLs to capture the auth code or detect errors.
   */
  private handleRedirect(
    url: string,
    finish: (error?: Error, code?: string) => void,
  ) {
    try {
      const parsedUrl = new URL(url);

      if (!url.startsWith(REDIRECT_URI)) {
        return; // Not our redirect
      }

      // Check for errors from the auth server
      const error = parsedUrl.searchParams.get('error');
      if (error) {
        const desc = parsedUrl.searchParams.get('error_description') || error;
        finish(new Error(`Authentication error: ${desc}`));
        return;
      }

      // Extract the authorization code
      const code = parsedUrl.searchParams.get('code');
      if (code) {
        console.log('[OutlookAuth] Authorization code captured');
        finish(undefined, code);
      }
    } catch {
      // URL parsing error — not our redirect, ignore
    }
  }

  /**
   * Restore the main window after the auth popup closes.
   * Prevents black screen on macOS by ensuring the window is shown and focused.
   */
  private restoreMainWindow() {
    try {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        // On macOS, the main window can lose rendering after a child popup closes.
        // Force it to show, focus, and invalidate the shadow to trigger a repaint.
        if (this.mainWindow.isMinimized()) {
          this.mainWindow.restore();
        }
        this.mainWindow.show();
        this.mainWindow.focus();

        // Force a repaint by toggling shadow (macOS-specific fix)
        if (process.platform === 'darwin') {
          this.mainWindow.setHasShadow(false);
          this.mainWindow.setHasShadow(true);
        }
      }
    } catch (e) {
      console.error('[OutlookAuth] Error restoring main window:', e);
    }
  }

  private generateCodeVerifier(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  private generateCodeChallenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  /** Sign out: clear cached tokens and account. */
  async signOut(): Promise<void> {
    try {
      if (fs.existsSync(TOKEN_CACHE_PATH)) {
        fs.unlinkSync(TOKEN_CACHE_PATH);
      }
      this.account = null;
      console.log('[OutlookAuth] Signed out, token cache cleared');
    } catch (e) {
      console.error('[OutlookAuth] Error during sign out:', e);
    }
  }

  /** Check if user is currently authenticated (has cached account). */
  async isAuthenticated(): Promise<boolean> {
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    return accounts.length > 0;
  }

  /** Get the current user's display info. */
  async getAccountInfo(): Promise<{ username: string; name?: string } | null> {
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    if (accounts.length > 0) {
      return {
        username: accounts[0].username,
        name: accounts[0].name || undefined,
      };
    }
    return null;
  }

  /**
   * Fetch the authenticated user's profile from Microsoft Graph /me endpoint.
   * Requires the User.Read scope (already in SCOPES).
   */
  async getUserProfile(): Promise<{
    displayName: string;
    mail: string;
    userPrincipalName: string;
    jobTitle: string | null;
    department: string | null;
  }> {
    const token = await this.getToken();
    return new Promise((resolve, reject) => {
      const url = new URL(
        'https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName,jobTitle,department',
      );
      const req = https.request(
        {
          hostname: url.hostname,
          path: url.pathname + url.search,
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
          res.on('end', () => {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              try {
                const profile = JSON.parse(data);
                console.log('[OutlookAuth] User profile fetched:', profile.displayName);
                resolve({
                  displayName: profile.displayName || '',
                  mail: profile.mail || '',
                  userPrincipalName: profile.userPrincipalName || '',
                  jobTitle: profile.jobTitle || null,
                  department: profile.department || null,
                });
              } catch (e) {
                reject(new Error(`Failed to parse Graph /me response: ${e}`));
              }
            } else {
              reject(new Error(`Graph API /me returned ${res.statusCode}: ${data}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }
}
