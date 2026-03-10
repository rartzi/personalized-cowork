import * as msal from '@azure/msal-node';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { shell } from 'electron';

const AZ_TENANT_ID = 'c68b5f74-00f0-4d0f-901c-44c6fce0d70c';
const PUBLIC_CLIENT_ID = 'd3590ed6-52b3-4102-aeff-aad2292ab01c';

const SCOPES = [
  'Mail.Read',
  'Mail.Send',
  'Calendars.ReadWrite',
  'User.Read',
];

const TOKEN_CACHE_PATH = path.join(os.homedir(), '.az-avatar', 'outlook-token-cache.json');

export class OutlookAuth {
  private pca: msal.PublicClientApplication;
  private account: msal.AccountInfo | null = null;
  private deviceCodeCallback: ((message: string) => void) | null = null;

  constructor() {
    const config: msal.Configuration = {
      auth: {
        clientId: PUBLIC_CLIENT_ID,
        authority: `https://login.microsoftonline.com/${AZ_TENANT_ID}`,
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

  setDeviceCodeCallback(cb: (message: string) => void) {
    this.deviceCodeCallback = cb;
  }

  async getToken(): Promise<string> {
    // Try silent first (cached token)
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    if (accounts.length > 0) {
      this.account = accounts[0];
      try {
        const result = await this.pca.acquireTokenSilent({
          account: this.account,
          scopes: SCOPES,
        });
        if (result?.accessToken) return result.accessToken;
      } catch (e) {
        // Silent failed, fall through to device code
      }
    }

    // Device code flow
    const result = await this.pca.acquireTokenByDeviceCode({
      scopes: SCOPES,
      deviceCodeCallback: (response: any) => {
        const msg = `🔐 Outlook Authentication Required\n\n${response.message}`;
        if (this.deviceCodeCallback) {
          this.deviceCodeCallback(msg);
        }
        // Auto-open the browser to the verification URL
        if (response.verificationUri) {
          shell.openExternal(response.verificationUri).catch(() => {});
        }
      },
    });

    if (result?.account) this.account = result.account;
    if (result?.accessToken) return result.accessToken;
    throw new Error('Authentication failed — no access token received');
  }
}
