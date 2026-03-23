import { OutlookAuth } from './outlook-auth';
import { BrowserWindow } from 'electron';
import https from 'https';
import * as fs from 'fs';
import * as path from 'path';

interface GraphResponse {
  value?: any[];
  [key: string]: any;
}

/**
 * SharePoint tools using Microsoft Graph API.
 * Reuses the OutlookAuth class (shared MSAL token with SharePoint scopes).
 */
export class SharePointTools {
  private auth: OutlookAuth;

  constructor(auth: OutlookAuth) {
    this.auth = auth;
  }

  // --- Tool definitions ---

  getToolDefinitions() {
    return [
      {
        name: 'sharepoint_list_sites',
        description: 'Search or list SharePoint sites. Returns site name, URL, and ID.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            query: {
              type: 'string',
              description: 'Search query to filter sites (optional — omit to list all followed sites)',
            },
            count: {
              type: 'number',
              description: 'Max results (default: 10)',
            },
          },
        },
      },
      {
        name: 'sharepoint_list_files',
        description: 'List files and folders in a SharePoint document library or folder. Returns name, type, size, and modified date.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            siteId: {
              type: 'string',
              description: 'SharePoint site ID (from sharepoint_list_sites)',
            },
            folderId: {
              type: 'string',
              description: 'Folder/item ID to browse into (optional — omit for root of default document library)',
            },
            driveId: {
              type: 'string',
              description: 'Drive ID (optional — omit to use the default document library)',
            },
          },
          required: ['siteId'],
        },
      },
      {
        name: 'sharepoint_list_drives',
        description: 'List all document libraries (drives) in a SharePoint site.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            siteId: {
              type: 'string',
              description: 'SharePoint site ID',
            },
          },
          required: ['siteId'],
        },
      },
      {
        name: 'sharepoint_download_file',
        description: 'Download a file from SharePoint and save it locally. Returns the local file path.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            siteId: {
              type: 'string',
              description: 'SharePoint site ID',
            },
            itemId: {
              type: 'string',
              description: 'File item ID (from sharepoint_list_files)',
            },
            localPath: {
              type: 'string',
              description: 'Local path to save the file (optional — defaults to ~/Downloads/{filename})',
            },
            driveId: {
              type: 'string',
              description: 'Drive ID (optional — omit to use the default document library)',
            },
          },
          required: ['siteId', 'itemId'],
        },
      },
      {
        name: 'sharepoint_upload_file',
        description: 'Upload a local file to a SharePoint document library.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            siteId: {
              type: 'string',
              description: 'SharePoint site ID',
            },
            localPath: {
              type: 'string',
              description: 'Local file path to upload',
            },
            remotePath: {
              type: 'string',
              description: 'Destination path in SharePoint (e.g. "Documents/reports/file.docx"). Relative to the drive root.',
            },
            driveId: {
              type: 'string',
              description: 'Drive ID (optional — omit to use the default document library)',
            },
          },
          required: ['siteId', 'localPath', 'remotePath'],
        },
      },
      {
        name: 'sharepoint_search',
        description: 'Search for files and content across SharePoint. Returns matching files with preview snippets.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            query: {
              type: 'string',
              description: 'Search query',
            },
            count: {
              type: 'number',
              description: 'Max results (default: 10)',
            },
          },
          required: ['query'],
        },
      },
    ];
  }

  // --- Tool routing ---

  async callTool(name: string, args: any): Promise<{ content: { type: string; text: string }[] }> {
    switch (name) {
      case 'sharepoint_list_sites':
        return this.listSites(args.query, args.count || 10);
      case 'sharepoint_list_files':
        return this.listFiles(args.siteId, args.folderId, args.driveId);
      case 'sharepoint_list_drives':
        return this.listDrives(args.siteId);
      case 'sharepoint_download_file':
        return this.downloadFile(args.siteId, args.itemId, args.localPath, args.driveId);
      case 'sharepoint_upload_file':
        return this.uploadFile(args.siteId, args.localPath, args.remotePath, args.driveId);
      case 'sharepoint_search':
        return this.searchContent(args.query, args.count || 10);
      default:
        throw new Error(`Unknown SharePoint tool: ${name}`);
    }
  }

  // --- Graph API helpers ---

  private async graphGet(endpoint: string): Promise<GraphResponse> {
    return this.graphRequest('GET', endpoint);
  }

  private async graphRequest(method: string, endpoint: string, body?: any): Promise<GraphResponse> {
    const token = await this.auth.getToken();
    return new Promise((resolve, reject) => {
      const url = new URL(`https://graph.microsoft.com/v1.0${endpoint}`);
      const options = {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method,
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        } as Record<string, string>,
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(data ? JSON.parse(data) : {});
          } else {
            reject(new Error(`Graph API ${res.statusCode}: ${data}`));
          }
        });
      });

      req.on('error', reject);
      if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
      req.end();
    });
  }

  /**
   * Download binary content from Graph API and save to a file.
   */
  private async graphDownload(endpoint: string, localPath: string): Promise<void> {
    const token = await this.auth.getToken();
    return new Promise((resolve, reject) => {
      const url = new URL(`https://graph.microsoft.com/v1.0${endpoint}`);
      const options = {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      };

      const req = https.request(options, (res) => {
        // Handle redirects (Graph returns 302 for file downloads)
        if (res.statusCode === 302 && res.headers.location) {
          this.downloadFromUrl(res.headers.location, localPath)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          const dir = path.dirname(localPath);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const file = fs.createWriteStream(localPath);
          res.pipe(file);
          file.on('finish', () => { file.close(); resolve(); });
          file.on('error', reject);
        } else {
          let data = '';
          res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
          res.on('end', () => reject(new Error(`Graph API ${res.statusCode}: ${data}`)));
        }
      });

      req.on('error', reject);
      req.end();
    });
  }

  /**
   * Download from a direct URL (for 302 redirects from Graph).
   */
  private downloadFromUrl(url: string, localPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const parsedUrl = new URL(url);
      const options = {
        hostname: parsedUrl.hostname,
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'GET',
      };

      const req = https.request(options, (res) => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          const dir = path.dirname(localPath);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const file = fs.createWriteStream(localPath);
          res.pipe(file);
          file.on('finish', () => { file.close(); resolve(); });
          file.on('error', reject);
        } else {
          let data = '';
          res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
          res.on('end', () => reject(new Error(`Download failed ${res.statusCode}: ${data}`)));
        }
      });

      req.on('error', reject);
      req.end();
    });
  }

  /**
   * Upload binary content to Graph API.
   */
  private async graphUpload(endpoint: string, filePath: string): Promise<GraphResponse> {
    const token = await this.auth.getToken();
    const resolvedPath = this.resolvePath(filePath);
    const fileContent = fs.readFileSync(resolvedPath);

    return new Promise((resolve, reject) => {
      const url = new URL(`https://graph.microsoft.com/v1.0${endpoint}`);
      const options = {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': fileContent.length.toString(),
        },
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(data ? JSON.parse(data) : {});
          } else {
            reject(new Error(`Graph API upload ${res.statusCode}: ${data}`));
          }
        });
      });

      req.on('error', reject);
      req.write(fileContent);
      req.end();
    });
  }

  private resolvePath(filePath: string): string {
    if (filePath.startsWith('~')) {
      return path.resolve(filePath.replace(/^~/, process.env.HOME || ''));
    }
    return path.resolve(filePath);
  }

  private formatResult(text: string) {
    return { content: [{ type: 'text', text }] };
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
  }

  // --- Tool implementations ---

  private async listSites(query?: string, count: number = 10) {
    let endpoint: string;
    if (query) {
      endpoint = `/sites?search=${encodeURIComponent(query)}&$top=${count}`;
    } else {
      // List followed sites for the user
      endpoint = `/me/followedSites?$top=${count}`;
    }

    const data = await this.graphGet(endpoint);
    const sites = data.value || [];

    if (sites.length === 0) {
      return this.formatResult(query
        ? `No SharePoint sites found matching "${query}".`
        : 'No followed SharePoint sites found. Try searching with a query parameter.'
      );
    }

    const lines = sites.map((site: any, i: number) => {
      const name = site.displayName || site.name || 'Unnamed';
      const url = site.webUrl || '';
      const id = site.id || '';
      const desc = site.description ? `\n   Description: ${site.description}` : '';
      return `**${i + 1}. ${name}**\n   ID: \`${id}\`\n   URL: ${url}${desc}`;
    });

    const title = query ? `Sites matching "${query}"` : 'Followed Sites';
    return this.formatResult(`## SharePoint ${title} (${sites.length})\n\n${lines.join('\n\n')}`);
  }

  private async listDrives(siteId: string) {
    const endpoint = `/sites/${siteId}/drives`;
    const data = await this.graphGet(endpoint);
    const drives = data.value || [];

    if (drives.length === 0) {
      return this.formatResult('No document libraries found in this site.');
    }

    const lines = drives.map((drive: any, i: number) => {
      const name = drive.name || 'Unnamed';
      const id = drive.id || '';
      const url = drive.webUrl || '';
      const quota = drive.quota
        ? `\n   Used: ${this.formatBytes(drive.quota.used || 0)} / ${this.formatBytes(drive.quota.total || 0)}`
        : '';
      return `**${i + 1}. ${name}**\n   ID: \`${id}\`\n   URL: ${url}${quota}`;
    });

    return this.formatResult(`## Document Libraries (${drives.length})\n\n${lines.join('\n\n')}`);
  }

  private async listFiles(siteId: string, folderId?: string, driveId?: string) {
    let endpoint: string;
    if (driveId) {
      endpoint = folderId
        ? `/sites/${siteId}/drives/${driveId}/items/${folderId}/children`
        : `/sites/${siteId}/drives/${driveId}/root/children`;
    } else {
      endpoint = folderId
        ? `/sites/${siteId}/drive/items/${folderId}/children`
        : `/sites/${siteId}/drive/root/children`;
    }
    endpoint += '?$select=id,name,size,lastModifiedDateTime,folder,file,webUrl&$top=50';

    const data = await this.graphGet(endpoint);
    const items = data.value || [];

    if (items.length === 0) {
      return this.formatResult('No files or folders found in this location.');
    }

    const folders = items.filter((i: any) => i.folder);
    const files = items.filter((i: any) => !i.folder);

    const lines: string[] = [];

    if (folders.length > 0) {
      lines.push('### 📁 Folders');
      folders.forEach((item: any, i: number) => {
        const childCount = item.folder?.childCount || 0;
        lines.push(`${i + 1}. **${item.name}** (${childCount} items)\n   ID: \`${item.id}\``);
      });
    }

    if (files.length > 0) {
      lines.push('### 📄 Files');
      files.forEach((item: any, i: number) => {
        const size = this.formatBytes(item.size || 0);
        const modified = item.lastModifiedDateTime
          ? new Date(item.lastModifiedDateTime).toLocaleDateString()
          : '';
        const mime = item.file?.mimeType || '';
        lines.push(`${i + 1}. **${item.name}** (${size})\n   ID: \`${item.id}\` | Modified: ${modified} | Type: ${mime}`);
      });
    }

    return this.formatResult(`## Files & Folders (${items.length} items)\n\n${lines.join('\n')}`);
  }

  private async downloadFile(siteId: string, itemId: string, localPath?: string, driveId?: string) {
    // First get file metadata for the name
    const metaEndpoint = driveId
      ? `/sites/${siteId}/drives/${driveId}/items/${itemId}`
      : `/sites/${siteId}/drive/items/${itemId}`;

    const meta = await this.graphGet(metaEndpoint);
    const fileName = meta.name || 'downloaded-file';

    // Resolve local path
    const resolvedPath = localPath
      ? this.resolvePath(localPath)
      : path.join(process.env.HOME || '', 'Downloads', fileName);

    // Download
    const downloadEndpoint = `${metaEndpoint}/content`;
    await this.graphDownload(downloadEndpoint, resolvedPath);

    const size = this.formatBytes(meta.size || 0);
    return this.formatResult(`✅ Downloaded: **${fileName}** (${size})\n📁 Saved to: \`${resolvedPath}\``);
  }

  private async uploadFile(siteId: string, localPath: string, remotePath: string, driveId?: string) {
    const resolvedPath = this.resolvePath(localPath);

    if (!fs.existsSync(resolvedPath)) {
      return this.formatResult(`❌ Local file not found: ${resolvedPath}`);
    }

    const stats = fs.statSync(resolvedPath);
    const MAX_SIMPLE_UPLOAD = 4 * 1024 * 1024; // 4MB limit for simple upload

    if (stats.size > MAX_SIMPLE_UPLOAD) {
      return this.formatResult(
        `❌ File too large for simple upload (${this.formatBytes(stats.size)}). ` +
        `Max: 4MB. Large file upload sessions are not yet supported.`
      );
    }

    // Simple upload via PUT
    const encodedPath = remotePath.split('/').map(encodeURIComponent).join('/');
    const endpoint = driveId
      ? `/sites/${siteId}/drives/${driveId}/root:/${encodedPath}:/content`
      : `/sites/${siteId}/drive/root:/${encodedPath}:/content`;

    const result = await this.graphUpload(endpoint, resolvedPath);

    const fileName = path.basename(resolvedPath);
    return this.formatResult(
      `✅ Uploaded: **${fileName}** (${this.formatBytes(stats.size)})\n` +
      `📄 SharePoint path: ${remotePath}\n` +
      `🔗 URL: ${result.webUrl || 'N/A'}`
    );
  }

  private async searchContent(query: string, count: number = 10) {
    // Use the Microsoft Search API for SharePoint content
    const body = {
      requests: [
        {
          entityTypes: ['driveItem'],
          query: {
            queryString: query,
          },
          from: 0,
          size: count,
        },
      ],
    };

    const data = await this.graphRequest('POST', '/search/query', body);

    const hits = data.value?.[0]?.hitsContainers?.[0]?.hits || [];

    if (hits.length === 0) {
      return this.formatResult(`No SharePoint content found matching "${query}".`);
    }

    const total = data.value?.[0]?.hitsContainers?.[0]?.total || hits.length;

    const lines = hits.map((hit: any, i: number) => {
      const resource = hit.resource || {};
      const name = resource.name || 'Unnamed';
      const webUrl = resource.webUrl || '';
      const size = resource.size ? this.formatBytes(resource.size) : '';
      const modified = resource.lastModifiedDateTime
        ? new Date(resource.lastModifiedDateTime).toLocaleDateString()
        : '';
      const summary = hit.summary || '';
      const siteInfo = resource.parentReference?.siteId
        ? `\n   Site ID: \`${resource.parentReference.siteId}\``
        : '';
      const itemId = resource.id ? `\n   Item ID: \`${resource.id}\`` : '';

      return `**${i + 1}. ${name}** ${size ? `(${size})` : ''}\n   URL: ${webUrl}\n   Modified: ${modified}${siteInfo}${itemId}${summary ? `\n   Preview: ${summary}` : ''}`;
    });

    return this.formatResult(
      `## SharePoint Search: "${query}" (${total} results)\n\n${lines.join('\n\n')}`
    );
  }
}
