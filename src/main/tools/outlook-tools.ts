import { OutlookAuth } from './outlook-auth';
import { BrowserWindow } from 'electron';
import https from 'https';

interface GraphResponse {
  value?: any[];
  [key: string]: any;
}

export class OutlookTools {
  private auth: OutlookAuth;

  constructor() {
    this.auth = new OutlookAuth();
  }

  /**
   * Get the auth instance for sharing with other Graph API tools (e.g. SharePoint).
   */
  getAuth(): OutlookAuth {
    return this.auth;
  }

  /**
   * Set the main window reference for the auth popup.
   * Must be called after the main window is created.
   */
  setMainWindow(window: BrowserWindow) {
    this.auth.setMainWindow(window);
  }

  // --- Tool definitions ---

  getToolDefinitions() {
    return [
      {
        name: 'outlook_read_inbox',
        description: 'Read recent emails from Outlook inbox. Returns sender, subject, date, and body preview.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            count: { type: 'number', description: 'Number of emails to read (default: 10, max: 50)' },
            unreadOnly: { type: 'boolean', description: 'Only show unread emails (default: false)' },
          },
        },
      },
      {
        name: 'outlook_search_emails',
        description: 'Search emails by query string. Searches subject, body, and sender.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            query: { type: 'string', description: 'Search query' },
            count: { type: 'number', description: 'Max results (default: 10)' },
          },
          required: ['query'],
        },
      },
      {
        name: 'outlook_create_draft',
        description: 'Create an email draft in Outlook.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            to: {
              type: 'array',
              items: { type: 'string' },
              description: 'Recipient email addresses',
            },
            subject: { type: 'string', description: 'Email subject' },
            body: { type: 'string', description: 'Email body (plain text or HTML)' },
            isHtml: { type: 'boolean', description: 'Whether body is HTML (default: false)' },
            cc: { type: 'array', items: { type: 'string' }, description: 'CC addresses' },
          },
          required: ['to', 'subject', 'body'],
        },
      },
      {
        name: 'outlook_send_email',
        description: 'Send an email via Outlook.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            to: {
              type: 'array',
              items: { type: 'string' },
              description: 'Recipient email addresses',
            },
            subject: { type: 'string', description: 'Email subject' },
            body: { type: 'string', description: 'Email body (plain text or HTML)' },
            isHtml: { type: 'boolean', description: 'Whether body is HTML (default: false)' },
            cc: { type: 'array', items: { type: 'string' }, description: 'CC addresses' },
          },
          required: ['to', 'subject', 'body'],
        },
      },
      {
        name: 'outlook_create_event',
        description: 'Create a calendar event in Outlook.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            subject: { type: 'string', description: 'Event subject' },
            start: { type: 'string', description: 'Start time (ISO 8601, e.g. 2025-01-15T09:00:00)' },
            end: { type: 'string', description: 'End time (ISO 8601)' },
            body: { type: 'string', description: 'Event description' },
            location: { type: 'string', description: 'Event location' },
            attendees: {
              type: 'array',
              items: { type: 'string' },
              description: 'Attendee email addresses',
            },
          },
          required: ['subject', 'start', 'end'],
        },
      },
    ];
  }

  // --- Tool routing ---

  async callTool(name: string, args: any): Promise<{ content: { type: string; text: string }[] }> {
    switch (name) {
      case 'outlook_read_inbox':
        return this.readInbox(args.count || 10, args.unreadOnly || false);
      case 'outlook_search_emails':
        return this.searchEmails(args.query, args.count || 10);
      case 'outlook_create_draft':
        return this.createDraft(args);
      case 'outlook_send_email':
        return this.sendEmail(args);
      case 'outlook_create_event':
        return this.createEvent(args);
      default:
        throw new Error(`Unknown outlook tool: ${name}`);
    }
  }

  // --- Graph API helper ---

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
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  }

  private formatResult(text: string) {
    return { content: [{ type: 'text', text }] };
  }

  // --- Tool implementations ---

  private async readInbox(count: number, unreadOnly: boolean) {
    const top = Math.min(count, 50);
    let endpoint = `/me/mailFolders/inbox/messages?$top=${top}&$orderby=receivedDateTime desc`;
    endpoint += '&$select=subject,from,receivedDateTime,isRead,bodyPreview';
    if (unreadOnly) endpoint += '&$filter=isRead eq false';

    const data = await this.graphRequest('GET', endpoint);
    const messages = data.value || [];

    if (messages.length === 0) {
      return this.formatResult('No emails found in inbox.');
    }

    const lines = messages.map((msg: any, i: number) => {
      const from = msg.from?.emailAddress?.name || msg.from?.emailAddress?.address || 'Unknown';
      const date = new Date(msg.receivedDateTime).toLocaleString();
      const read = msg.isRead ? '📖' : '📩';
      const preview = (msg.bodyPreview || '').substring(0, 150).replace(/\n/g, ' ');
      return `${read} **${i + 1}. ${msg.subject}**\n   From: ${from}\n   Date: ${date}\n   Preview: ${preview}\n`;
    });

    return this.formatResult(`## Inbox (${messages.length} emails)\n\n${lines.join('\n')}`);
  }

  private async searchEmails(query: string, count: number) {
    const top = Math.min(count, 50);
    const endpoint = `/me/messages?$search="${encodeURIComponent(query)}"&$top=${top}&$select=subject,from,receivedDateTime,bodyPreview`;

    const data = await this.graphRequest('GET', endpoint);
    const messages = data.value || [];

    if (messages.length === 0) {
      return this.formatResult(`No emails found matching "${query}".`);
    }

    const lines = messages.map((msg: any, i: number) => {
      const from = msg.from?.emailAddress?.name || msg.from?.emailAddress?.address || 'Unknown';
      const date = new Date(msg.receivedDateTime).toLocaleString();
      const preview = (msg.bodyPreview || '').substring(0, 150).replace(/\n/g, ' ');
      return `**${i + 1}. ${msg.subject}**\n   From: ${from} | ${date}\n   ${preview}\n`;
    });

    return this.formatResult(`## Search results for "${query}" (${messages.length})\n\n${lines.join('\n')}`);
  }

  private async createDraft(args: { to: string[]; subject: string; body: string; isHtml?: boolean; cc?: string[] }) {
    const draft = {
      subject: args.subject,
      body: {
        contentType: args.isHtml ? 'HTML' : 'Text',
        content: args.body,
      },
      toRecipients: args.to.map(email => ({ emailAddress: { address: email } })),
      ccRecipients: (args.cc || []).map(email => ({ emailAddress: { address: email } })),
    };

    const result = await this.graphRequest('POST', '/me/messages', draft);
    return this.formatResult(`✅ Draft created: "${args.subject}" (ID: ${result.id})`);
  }

  private async sendEmail(args: { to: string[]; subject: string; body: string; isHtml?: boolean; cc?: string[] }) {
    const message = {
      message: {
        subject: args.subject,
        body: {
          contentType: args.isHtml ? 'HTML' : 'Text',
          content: args.body,
        },
        toRecipients: args.to.map(email => ({ emailAddress: { address: email } })),
        ccRecipients: (args.cc || []).map(email => ({ emailAddress: { address: email } })),
      },
    };

    await this.graphRequest('POST', '/me/sendMail', message);
    return this.formatResult(`✅ Email sent to ${args.to.join(', ')}: "${args.subject}"`);
  }

  private async createEvent(args: { subject: string; start: string; end: string; body?: string; location?: string; attendees?: string[] }) {
    const event: any = {
      subject: args.subject,
      start: { dateTime: args.start, timeZone: 'Europe/London' },
      end: { dateTime: args.end, timeZone: 'Europe/London' },
    };

    if (args.body) event.body = { contentType: 'Text', content: args.body };
    if (args.location) event.location = { displayName: args.location };
    if (args.attendees) {
      event.attendees = args.attendees.map(email => ({
        emailAddress: { address: email },
        type: 'required',
      }));
    }

    const result = await this.graphRequest('POST', '/me/events', event);
    return this.formatResult(`✅ Calendar event created: "${args.subject}" on ${args.start}`);
  }
}
