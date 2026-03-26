import { McpTool } from '../../shared/tool-types';
import * as fs from 'fs';
import * as path from 'path';
import { LocalMcpServer } from './local-mcp-server';

/**
 * Dynamic tool discovery service for TrueFoundry MCP integration.
 *
 * Architecture:
 * - MCP servers are configured in TrueFoundry control plane (app.truefoundry.com)
 * - This service queries the control plane API to discover available tools
 * - Tools are then passed to the LLM gateway in chat requests
 * - The gateway handles MCP tool execution internally and routes to configured servers
 *
 * Two separate APIs:
 * 1. Control Plane API: https://app.truefoundry.com/api/svc/v1/mcp-servers
 *    - Used for: Tool discovery (what tools are available)
 *    - Auth: Bearer token
 * 2. LLM Gateway API: https://v1.ai-gw.astrazeneca.net/api/llm
 *    - Used for: Chat completions with tool execution
 *    - Auth: JWT token (same credential, different format)
 *
 * The same TrueFoundry API key works for both endpoints.
 */
export class ToolDiscoveryService {
  private cachedTools: McpTool[] | null = null;
  private lastFetch: Date | null = null;
  private cacheTTL = 300000; // 5 minutes
  private truefoundryApiUrl = 'https://app.truefoundry.com/api/svc/v1';
  private mcpSessionId: string | null = null;
  private localMcpServer: LocalMcpServer;

  constructor(
    private gatewayUrl: string,
    private apiKey: string
  ) {
    this.localMcpServer = new LocalMcpServer();
  }

  /**
   * Set the main window for local MCP server (needed for editor operations)
   */
  setMainWindow(window: any) {
    this.localMcpServer.setMainWindow(window);
  }

  /**
   * Update the API key used for gateway requests (called by TokenManager on refresh).
   */
  updateApiKey(newKey: string): void {
    this.apiKey = newKey;
    console.log('[ToolDiscovery] API key updated');
  }

  /**
   * Get the local MCP server instance
   */
  getLocalMcpServer(): LocalMcpServer {
    return this.localMcpServer;
  }

  /**
   * Initialize MCP session and get session ID.
   * MCP is a stateful protocol that requires session initialization before tool listing.
   */
  private async initializeMcpSession(): Promise<string> {
    const mcpEndpoint = `${this.gatewayUrl}/mcp/fetch/server`;

    console.log('Initializing MCP session...');

    const response = await fetch(mcpEndpoint, {
      method: 'POST',
      headers: {
        'Authorization': `JWT ${this.apiKey}`,
        'Content-Type': 'application/json',
        'X-TFY-METADATA': '{}',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: {
            name: 'az-avatar',
            version: '1.0.0',
          },
        },
      }),
    });

    if (!response.ok) {
      throw new Error(`MCP session initialization failed: ${response.status} ${response.statusText}`);
    }

    // Extract session ID from response headers
    const sessionId = response.headers.get('Mcp-Session-Id');
    if (!sessionId) {
      throw new Error('MCP session initialization did not return Mcp-Session-Id header');
    }

    console.log(`MCP session initialized: ${sessionId}`);
    return sessionId;
  }

  /**
   * Returns available MCP tools from TrueFoundry gateway.
   * Fetches from the gateway's tool discovery endpoint.
   * The gateway handles actual tool execution when these are used in chat.
   */
  async discoverTools(): Promise<McpTool[]> {
    // Check cache validity
    if (this.cachedTools && this.isCacheValid()) {
      return this.cachedTools;
    }

    try {
      // Initialize MCP session if not already done
      if (!this.mcpSessionId) {
        this.mcpSessionId = await this.initializeMcpSession();
      }

      // Use LLM Gateway's MCP endpoint (not control plane)
      // This speaks the MCP protocol over HTTP
      const mcpEndpoint = `${this.gatewayUrl}/mcp/fetch/server`;

      console.log(`Discovering MCP tools from gateway: ${mcpEndpoint}`);

      // Send MCP list_tools request with session ID
      const response = await fetch(mcpEndpoint, {
        method: 'POST',
        headers: {
          'Authorization': `JWT ${this.apiKey}`,
          'Content-Type': 'application/json',
          'X-TFY-METADATA': '{}',
          'Mcp-Session-Id': this.mcpSessionId,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        }),
      });

      console.log(`Response status: ${response.status} ${response.statusText}`);

      if (!response.ok) {
        console.warn(`MCP endpoint returned ${response.status}: ${response.statusText}`);
        const text = await response.text();
        console.warn(`Response body:`, text.substring(0, 200));

        // Fallback to manual configuration
        return await this.loadManualConfiguration();
      }

      // Check if response is SSE (event-stream) format
      const contentType = response.headers.get('content-type');
      const text = await response.text();

      let data;
      if (contentType?.includes('text/event-stream')) {
        // Parse SSE format: extract JSON from "data: {...}" line
        console.log('Parsing SSE format response');
        const dataMatch = text.match(/^data: (.+)$/m);
        if (dataMatch && dataMatch[1]) {
          data = JSON.parse(dataMatch[1]);
        } else {
          console.warn('Could not extract data from SSE response');
          return this.loadManualConfiguration();
        }
      } else {
        // Parse as regular JSON
        data = JSON.parse(text);
      }

      console.log(`MCP Response:`, JSON.stringify(data, null, 2).substring(0, 500));

      // Parse MCP protocol response
      const mcpTools = this.parseMcpResponse(data);

      // Combine remote MCP tools with local MCP server tools
      const localTools = await this.getLocalMcpTools();
      const allTools = [...localTools, ...mcpTools];

      this.cachedTools = allTools;
      this.lastFetch = new Date();
      console.log(`✓ Discovered ${mcpTools.length} remote MCP tools + ${localTools.length} local MCP tools`);
      console.log(`All tools:`, allTools.map(t => ({ name: t.name, description: t.description })));
      return allTools;

    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`Tool discovery error: ${message}`);

      if (error instanceof Error) {
        console.error('Error details:', {
          name: error.name,
          message: error.message,
        });
      }

      // Fallback to manual configuration if network fails
      return await this.loadManualConfiguration();
    }
  }

  /**
   * Get local MCP tools from the local MCP server
   */
  private async getLocalMcpTools(): Promise<McpTool[]> {
    const tools = await this.localMcpServer.listTools();
    // Convert inputSchema (MCP format) to input_schema (McpTool format)
    return tools.map(tool => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema
    }));
  }

  /**
   * Load tools from manual configuration file
   * Used as fallback when API discovery fails (SSL, network, etc.)
   * Always includes local tools
   */
  private async loadManualConfiguration(): Promise<McpTool[]> {
    const localTools = await this.getLocalMcpTools();

    try {
      const configPath = path.join(process.cwd(), 'mcp-tools.config.json');

      if (!fs.existsSync(configPath)) {
        console.info('No manual MCP tools configuration found at:', configPath);
        console.info('Create mcp-tools.config.json to manually configure tools');
        console.log(`Using ${localTools.length} local tools only`);
        return localTools;
      }

      console.log('📋 Loading MCP tools from manual configuration:', configPath);

      const configContent = fs.readFileSync(configPath, 'utf-8');
      const config = JSON.parse(configContent);

      if (!config.tools || !Array.isArray(config.tools)) {
        console.warn('Invalid manual configuration: missing tools array');
        return localTools;
      }

      const manualTools = this.normalizeTools(config.tools);
      const allTools = [...localTools, ...manualTools];

      if (allTools.length > 0) {
        this.cachedTools = allTools;
        this.lastFetch = new Date();
        console.log(`✓ Loaded ${localTools.length} local tools + ${manualTools.length} manual tools`);
        console.log(`Tools:`, allTools.map(t => ({ name: t.name, description: t.description })));
      }

      return allTools;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`Failed to load manual configuration: ${message}`);
      return localTools;
    }
  }

  /**
   * Parse MCP protocol response from gateway
   * MCP protocol format: { jsonrpc: "2.0", result: { tools: [...] } }
   */
  private parseMcpResponse(data: any): McpTool[] {
    // MCP protocol response format
    if (data.result && Array.isArray(data.result.tools)) {
      console.log(`Found ${data.result.tools.length} tools in MCP response`);
      return this.normalizeMcpTools(data.result.tools);
    }

    // Alternative format: direct tools array
    if (data.tools && Array.isArray(data.tools)) {
      return this.normalizeMcpTools(data.tools);
    }

    console.warn('Unexpected MCP response format:', Object.keys(data));
    return [];
  }

  /**
   * Normalize MCP tool definitions to our format
   */
  private normalizeMcpTools(tools: any[]): McpTool[] {
    return tools
      .filter(tool => tool && tool.name)
      .map(tool => ({
        name: tool.name,
        description: tool.description || `MCP tool: ${tool.name}`,
        input_schema: tool.inputSchema || tool.input_schema || {
          type: 'object',
          properties: {},
          required: [],
        },
      }));
  }

  /**
   * Parse different possible response formats from generic endpoints
   * (Kept for potential future use with other gateway types)
   */
  private parseToolsResponse(data: any): McpTool[] {
    // Try different response structures
    if (Array.isArray(data)) {
      return this.normalizeTools(data);
    }

    if (data.tools && Array.isArray(data.tools)) {
      return this.normalizeTools(data.tools);
    }

    if (data.data && Array.isArray(data.data)) {
      return this.normalizeTools(data.data);
    }

    if (data.integrations && Array.isArray(data.integrations)) {
      // Extract tools from integrations
      const tools: any[] = [];
      for (const integration of data.integrations) {
        if (integration.tools && Array.isArray(integration.tools)) {
          tools.push(...integration.tools);
        }
      }
      return this.normalizeTools(tools);
    }

    return [];
  }

  /**
   * Normalize tool definitions to McpTool format
   */
  private normalizeTools(tools: any[]): McpTool[] {
    return tools
      .filter(tool => tool && tool.name)
      .map(tool => ({
        name: tool.name,
        description: tool.description || `Tool: ${tool.name}`,
        input_schema: tool.input_schema || tool.inputSchema || tool.parameters || {
          type: 'object',
          properties: {},
          required: [],
        },
      }));
  }

  private isCacheValid(): boolean {
    if (!this.lastFetch) {
      return false;
    }

    const now = new Date();
    const elapsed = now.getTime() - this.lastFetch.getTime();
    return elapsed < this.cacheTTL;
  }

  clearCache(): void {
    this.cachedTools = null;
    this.lastFetch = null;
    this.mcpSessionId = null;
  }

  getSessionId(): string | null {
    return this.mcpSessionId;
  }

  /** Get the last discovered tools from cache (without triggering discovery). */
  getLastDiscoveredTools(): McpTool[] {
    return this.cachedTools || [];
  }

  /**
   * Shutdown: stop all managed MCP server child processes.
   * Call on app quit to prevent orphaned processes.
   */
  async shutdown(): Promise<void> {
    await this.localMcpServer.shutdown();
  }
}
