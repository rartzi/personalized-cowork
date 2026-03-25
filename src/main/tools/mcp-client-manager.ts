/**
 * MCP Client Manager — Spawns and manages external MCP servers
 *
 * Handles the full lifecycle of MCP server child processes:
 * - Spawn via stdio transport (stdin/stdout JSON-RPC 2.0)
 * - Protocol handshake (initialize)
 * - Tool discovery (tools/list)
 * - Tool execution proxying (tools/call)
 * - Graceful shutdown
 *
 * Each server's tools are namespaced as `mcp_<serverName>_<toolName>` to avoid collisions.
 */

import { ChildProcess, spawn } from 'child_process';
import { McpServerComponent } from './plugin-manager';

// ─── Types ────────────────────────────────────────────────────────────────

/** JSON-RPC 2.0 request */
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

/** JSON-RPC 2.0 response */
interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number;
  result?: any;
  error?: { code: number; message: string; data?: any };
}

/** MCP tool definition from tools/list */
export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: {
    type: string;
    properties?: Record<string, any>;
    required?: string[];
  };
}

/** MCP tool call result */
export interface McpToolResult {
  content: Array<{ type: string; text?: string; [key: string]: any }>;
  isError?: boolean;
}

/** Status of a managed MCP server */
export interface McpServerStatus {
  name: string;
  pluginName: string;
  state: 'starting' | 'running' | 'stopped' | 'error';
  pid?: number;
  tools: string[];
  error?: string;
  startedAt?: string;
}

// ─── McpClient (single server connection) ─────────────────────────────────

/**
 * Manages a single MCP server child process.
 * Handles the JSON-RPC 2.0 protocol over stdio.
 */
class McpClient {
  readonly serverName: string;
  readonly pluginName: string;
  private config: McpServerComponent;
  private process: ChildProcess | null = null;
  private nextId = 1;
  private pendingRequests = new Map<number, {
    resolve: (value: any) => void;
    reject: (reason: any) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private buffer = '';
  private _tools: McpToolDefinition[] = [];
  private _state: McpServerStatus['state'] = 'stopped';
  private _error?: string;
  private _startedAt?: string;

  constructor(serverName: string, pluginName: string, config: McpServerComponent) {
    this.serverName = serverName;
    this.pluginName = pluginName;
    this.config = config;
  }

  get state(): McpServerStatus['state'] { return this._state; }
  get tools(): McpToolDefinition[] { return this._tools; }
  get pid(): number | undefined { return this.process?.pid; }

  getStatus(): McpServerStatus {
    return {
      name: this.serverName,
      pluginName: this.pluginName,
      state: this._state,
      pid: this.process?.pid,
      tools: this._tools.map(t => t.name),
      error: this._error,
      startedAt: this._startedAt,
    };
  }

  /**
   * Start the MCP server process and perform the initialize handshake.
   */
  async start(envOverrides?: Record<string, string>): Promise<void> {
    if (this._state === 'running') return;

    this._state = 'starting';
    this._error = undefined;

    // Build environment: inherit process.env + merge requiredEnv/optionalEnv from overrides
    const env = { ...process.env };
    if (envOverrides) {
      for (const [key, value] of Object.entries(envOverrides)) {
        env[key] = value;
      }
    }

    // Check required env vars
    const missingEnv = this.config.requiredEnv.filter(key => !env[key]);
    if (missingEnv.length > 0) {
      this._state = 'error';
      this._error = `Missing required environment variables: ${missingEnv.join(', ')}`;
      throw new Error(this._error);
    }

    try {
      // Spawn the process
      this.process = spawn(this.config.command, this.config.args, {
        env,
        cwd: this.config.cwd || undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
        // Don't inherit parent's stdin
        detached: false,
      });

      // Handle stdout (JSON-RPC responses)
      this.process.stdout!.on('data', (data: Buffer) => {
        this.handleStdoutData(data);
      });

      // Handle stderr (log output)
      this.process.stderr!.on('data', (data: Buffer) => {
        const text = data.toString().trim();
        if (text) {
          console.log(`[MCP:${this.serverName}:stderr] ${text}`);
        }
      });

      // Handle process exit
      this.process.on('exit', (code, signal) => {
        console.log(`[MCP:${this.serverName}] Process exited (code=${code}, signal=${signal})`);
        this.cleanup(`Process exited with code ${code}`);
      });

      this.process.on('error', (err) => {
        console.error(`[MCP:${this.serverName}] Process error:`, err.message);
        this.cleanup(err.message);
      });

      // MCP initialize handshake
      const initResult = await this.sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'az-avatar',
          version: '0.5.1',
        },
      });

      console.log(`[MCP:${this.serverName}] Initialized:`, JSON.stringify(initResult?.serverInfo || {}));

      // Send initialized notification (no id = notification)
      this.sendNotification('notifications/initialized', {});

      // Discover tools
      const toolsResult = await this.sendRequest('tools/list', {});
      this._tools = toolsResult?.tools || [];
      console.log(`[MCP:${this.serverName}] Discovered ${this._tools.length} tools: ${this._tools.map(t => t.name).join(', ')}`);

      this._state = 'running';
      this._startedAt = new Date().toISOString();
    } catch (err: any) {
      this._state = 'error';
      this._error = err.message;
      this.kill();
      throw err;
    }
  }

  /**
   * Call a tool on this MCP server.
   */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if (this._state !== 'running') {
      throw new Error(`MCP server "${this.serverName}" is not running (state: ${this._state})`);
    }

    const result = await this.sendRequest('tools/call', {
      name: toolName,
      arguments: args,
    });

    return result as McpToolResult;
  }

  /**
   * Stop the MCP server gracefully.
   */
  async stop(): Promise<void> {
    if (!this.process || this._state === 'stopped') return;

    try {
      // Send shutdown request (best effort)
      await Promise.race([
        this.sendRequest('shutdown', {}),
        new Promise(resolve => setTimeout(resolve, 2000)),
      ]);
    } catch {
      // Ignore — shutting down anyway
    }

    this.kill();
  }

  // ─── JSON-RPC Protocol ─────────────────────────────────────────────────

  private sendRequest(method: string, params: Record<string, unknown>): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.process?.stdin?.writable) {
        reject(new Error(`Cannot send to MCP server "${this.serverName}" — stdin not writable`));
        return;
      }

      const id = this.nextId++;
      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        id,
        method,
        params,
      };

      const timeoutMs = method === 'initialize' ? 30000 : 60000;
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timer });

      const json = JSON.stringify(request);
      this.process.stdin!.write(json + '\n');
    });
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.process?.stdin?.writable) return;

    const notification = {
      jsonrpc: '2.0',
      method,
      params,
    };

    this.process.stdin!.write(JSON.stringify(notification) + '\n');
  }

  private handleStdoutData(data: Buffer): void {
    this.buffer += data.toString();

    // Process complete lines (JSON-RPC messages are newline-delimited)
    let newlineIdx: number;
    while ((newlineIdx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.substring(0, newlineIdx).trim();
      this.buffer = this.buffer.substring(newlineIdx + 1);

      if (!line) continue;

      try {
        const message = JSON.parse(line);
        this.handleMessage(message);
      } catch (err) {
        console.warn(`[MCP:${this.serverName}] Invalid JSON from stdout: ${line.substring(0, 200)}`);
      }
    }
  }

  private handleMessage(message: any): void {
    // Response to a request we sent
    if ('id' in message && message.id != null) {
      const pending = this.pendingRequests.get(message.id);
      if (pending) {
        this.pendingRequests.delete(message.id);
        clearTimeout(pending.timer);

        if (message.error) {
          pending.reject(new Error(`MCP error [${message.error.code}]: ${message.error.message}`));
        } else {
          pending.resolve(message.result);
        }
      }
      return;
    }

    // Server-initiated notification (no id)
    if ('method' in message) {
      console.log(`[MCP:${this.serverName}] Notification: ${message.method}`);
      // Could handle tools/list_changed, etc. in the future
    }
  }

  private cleanup(reason: string): void {
    if (this._state === 'stopped') return;
    this._state = 'stopped';
    this._error = reason;

    // Reject all pending requests
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`MCP server "${this.serverName}" disconnected: ${reason}`));
    }
    this.pendingRequests.clear();
    this._tools = [];
  }

  private kill(): void {
    if (this.process) {
      try {
        this.process.kill('SIGTERM');
        // Force kill after 3 seconds
        setTimeout(() => {
          try { this.process?.kill('SIGKILL'); } catch { /* ignore */ }
        }, 3000);
      } catch { /* ignore */ }
      this.process = null;
    }
    this._state = 'stopped';
  }
}

// ─── McpClientManager (manages all servers) ───────────────────────────────

/**
 * Manages multiple MCP server connections.
 * Provides tool discovery, namespaced routing, and lifecycle management.
 */
export class McpClientManager {
  private clients = new Map<string, McpClient>();

  /**
   * Start an MCP server from a plugin's config.
   * Tools will be namespaced as `mcp_<serverName>_<toolName>`.
   */
  async startServer(
    pluginName: string,
    serverConfig: McpServerComponent,
    envOverrides?: Record<string, string>,
  ): Promise<McpServerStatus> {
    const key = this.serverKey(pluginName, serverConfig.name);

    // Stop existing if running
    const existing = this.clients.get(key);
    if (existing && existing.state === 'running') {
      await existing.stop();
    }

    const client = new McpClient(serverConfig.name, pluginName, serverConfig);
    this.clients.set(key, client);

    await client.start(envOverrides);
    return client.getStatus();
  }

  /**
   * Stop a specific MCP server.
   */
  async stopServer(pluginName: string, serverName: string): Promise<void> {
    const key = this.serverKey(pluginName, serverName);
    const client = this.clients.get(key);
    if (client) {
      await client.stop();
      this.clients.delete(key);
    }
  }

  /**
   * Stop all MCP servers (e.g., on app shutdown).
   */
  async stopAll(): Promise<void> {
    const stops = Array.from(this.clients.values()).map(c => c.stop());
    await Promise.allSettled(stops);
    this.clients.clear();
  }

  /**
   * Get status of all managed MCP servers.
   */
  getStatuses(): McpServerStatus[] {
    return Array.from(this.clients.values()).map(c => c.getStatus());
  }

  /**
   * Get all tool definitions from running MCP servers.
   * Tools are namespaced: `mcp_<pluginName>_<serverName>_<toolName>`
   */
  getDynamicToolDefinitions(): Array<{
    name: string;
    description: string;
    inputSchema: any;
  }> {
    const tools: Array<{ name: string; description: string; inputSchema: any }> = [];

    for (const client of this.clients.values()) {
      if (client.state !== 'running') continue;

      for (const tool of client.tools) {
        const namespacedName = this.namespaceTool(client.pluginName, client.serverName, tool.name);
        tools.push({
          name: namespacedName,
          description: `[MCP:${client.serverName}] ${tool.description || tool.name}`,
          inputSchema: tool.inputSchema || { type: 'object', properties: {}, required: [] },
        });
      }
    }

    return tools;
  }

  /**
   * Check if a tool name belongs to a dynamic MCP server.
   */
  isDynamicTool(toolName: string): boolean {
    return toolName.startsWith('mcp_');
  }

  /**
   * Route a tool call to the correct MCP server.
   */
  async callDynamicTool(namespacedToolName: string, args: Record<string, unknown>): Promise<any> {
    const parsed = this.parseNamespacedTool(namespacedToolName);
    if (!parsed) {
      throw new Error(`Invalid MCP tool name: ${namespacedToolName}`);
    }

    const key = this.serverKey(parsed.pluginName, parsed.serverName);
    const client = this.clients.get(key);
    if (!client || client.state !== 'running') {
      throw new Error(
        `MCP server "${parsed.serverName}" (plugin: ${parsed.pluginName}) is not running. ` +
        `Use plugin_mcp_start to start it.`
      );
    }

    const result = await client.callTool(parsed.toolName, args);

    // Convert MCP content array to a simple text response
    if (result.content && Array.isArray(result.content)) {
      const textParts = result.content
        .filter(c => c.type === 'text' && c.text)
        .map(c => c.text);

      if (result.isError) {
        throw new Error(textParts.join('\n') || 'MCP tool returned an error');
      }

      return textParts.length === 1 ? textParts[0] : textParts.join('\n');
    }

    return result;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────

  private serverKey(pluginName: string, serverName: string): string {
    return `${pluginName}::${serverName}`;
  }

  /**
   * Create a namespaced tool name: `mcp_<plugin>_<server>_<tool>`
   * Slugifies each segment to ensure valid tool names.
   */
  private namespaceTool(pluginName: string, serverName: string, toolName: string): string {
    const slug = (s: string) => s.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
    return `mcp_${slug(pluginName)}_${slug(serverName)}_${slug(toolName)}`;
  }

  /**
   * Parse a namespaced tool name back to its components.
   * Format: `mcp_<plugin>_<server>_<tool>`
   *
   * Since plugin/server/tool names can contain underscores after slugification,
   * we match against known running servers to find the correct split.
   */
  private parseNamespacedTool(namespacedName: string): {
    pluginName: string;
    serverName: string;
    toolName: string;
  } | null {
    if (!namespacedName.startsWith('mcp_')) return null;

    const suffix = namespacedName.substring(4); // Remove 'mcp_'

    // Try to match against known clients to find the correct split
    for (const client of this.clients.values()) {
      const pluginSlug = client.pluginName.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
      const serverSlug = client.serverName.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
      const prefix = `${pluginSlug}_${serverSlug}_`;

      if (suffix.startsWith(prefix)) {
        const toolSlug = suffix.substring(prefix.length);
        // Find the original tool name by matching slugified versions
        const originalTool = client.tools.find(t => {
          const tSlug = t.name.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
          return tSlug === toolSlug;
        });

        if (originalTool) {
          return {
            pluginName: client.pluginName,
            serverName: client.serverName,
            toolName: originalTool.name,
          };
        }
      }
    }

    return null;
  }
}
