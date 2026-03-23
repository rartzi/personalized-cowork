import * as msal from '@azure/msal-node';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BrowserWindow, shell } from 'electron';

// Use 'common' to allow any Azure AD tenant (or personal MS account).
// Azure AD will route to the correct tenant based on the user's credentials.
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
const REDIRECT_URI = `https://login.microsoftonline.com/common/oauth2/nativeapp`;

import { AZ_AVATAR_DIR } from '../config';

const TOKEN_CACHE_PATH = path.join(AZ_AVATAR_DIR, 'outlook-token-cache.json');

/**
 * Outlook Authentication using MSAL with interactive login.
 * 
 * Uses OAuth2 Authorization Code flow with PKCE via a popup BrowserWindow.
 * This provides a true SSO experience:
 * 1. On first use, opens a Microsoft login popup
 * 2. User signs in (or is auto-signed in via SSO)
 * 3. Token is cached and refreshed silently from then on
 * 4. No more device codes or manual intervention during agentic loops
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
            } catch (e) { /* ignore */ }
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

  /**
   * Set the main window reference (needed for positioning the auth popup)
   */
  setMainWindow(window: BrowserWindow) {
    this.mainWindow = window;
  }

  /**
   * Get an access token, using silent auth first, then interactive popup.
   * 
   * This is the main entry point. It:
   * 1. Tries to get a cached/refreshed token silently
   * 2. If that fails, opens an interactive login popup
   * 3. Deduplicates concurrent auth requests (only one popup at a time)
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
      } catch (e) {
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

  /**
   * Open a popup BrowserWindow for Microsoft SSO login.
   * 
   * Uses Authorization Code flow with PKCE:
   * - Opens Microsoft login page in a child window
   * - Captures the auth code from the redirect
   * - Exchanges it for tokens via MSAL
   * - Closes the popup automatically
   */
  private async acquireTokenInteractive(): Promise<string> {
    console.log('[OutlookAuth] Starting interactive authentication...');

    // Generate PKCE verifier and challenge
    const verifier = this.generateCodeVerifier();
    const challenge = this.generateCodeChallenge(verifier);

    // Build the auth URL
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

  /**
   * Build the Microsoft OAuth2 authorization URL with PKCE.
   */
  private async buildAuthUrl(codeChallenge: string): Promise<string> {
    const authCodeUrlParams: msal.AuthorizationUrlRequest = {
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
      codeChallenge,
      codeChallengeMethod: 'S256',
    };

    return await this.pca.getAuthCodeUrl(authCodeUrlParams);
  }

  /**
   * Open a BrowserWindow popup for the Microsoft login page.
   * Returns the authorization code captured from the redirect.
   */
  private openAuthPopup(authUrl: string): Promise<string> {
    return new Promise((resolve, reject) => {
      // Calculate popup position (center on main window or screen)
      const parentBounds = this.mainWindow?.getBounds();
      const popupWidth = 500;
      const popupHeight = 700;
      const x = parentBounds
        ? Math.round(parentBounds.x + (parentBounds.width - popupWidth) / 2)
        : undefined;
      const y = parentBounds
        ? Math.round(parentBounds.y + (parentBounds.height - popupHeight) / 2)
        : undefined;

      const authWindow = new BrowserWindow({
        width: popupWidth,
        height: popupHeight,
        x,
        y,
        parent: this.mainWindow || undefined,
        modal: false,
        show: false,
        closable: true,
        minimizable: false,
        maximizable: false,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
        },
        title: 'Sign in to Microsoft',
        backgroundColor: '#ffffff',
        autoHideMenuBar: true,
      });

      // Show once ready to avoid white flash
      authWindow.once('ready-to-show', () => {
        authWindow.show();
      });

      // Handle user closing the window
      authWindow.on('closed', () => {
        reject(new Error('Authentication cancelled — login window was closed'));
      });

      // Watch for the redirect that carries the auth code
      authWindow.webContents.on('will-redirect', (_event, url) => {
        this.handleRedirect(url, authWindow, resolve, reject);
      });

      // Also watch navigation events (some flows use navigation instead of redirect)
      authWindow.webContents.on('will-navigate', (_event, url) => {
        this.handleRedirect(url, authWindow, resolve, reject);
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
    authWindow: BrowserWindow,
    resolve: (code: string) => void,
    reject: (error: Error) => void,
  ) {
    try {
      const parsedUrl = new URL(url);

      // Check if this is our redirect URI
      if (!url.startsWith(REDIRECT_URI)) {
        return; // Not our redirect, ignore
      }

      // Check for errors
      const error = parsedUrl.searchParams.get('error');
      if (error) {
        const errorDescription = parsedUrl.searchParams.get('error_description') || error;
        authWindow.removeAllListeners('closed');
        authWindow.close();
        reject(new Error(`Authentication error: ${errorDescription}`));
        return;
      }

      // Extract the authorization code
      const code = parsedUrl.searchParams.get('code');
      if (code) {
        console.log('[OutlookAuth] Authorization code captured');
        authWindow.removeAllListeners('closed');
        authWindow.close();
        resolve(code);
        return;
      }
    } catch (e) {
      // URL parsing error — not our redirect
    }
  }

  /**
   * Generate a PKCE code verifier (random string, 43-128 chars).
   */
  private generateCodeVerifier(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  /**
   * Generate a PKCE code challenge from a verifier (S256 method).
   */
  private generateCodeChallenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  /**
   * Sign out: clear cached tokens and account.
   */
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

  /**
   * Check if user is currently authenticated (has cached account).
   */
  async isAuthenticated(): Promise<boolean> {
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    return accounts.length > 0;
  }

  /**
   * Get the current user's display info.
   */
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
}
