import { McpTool } from '../../shared/tool-types';
import * as fs from 'fs';
import * as path from 'path';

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

  constructor(
    private gatewayUrl: string,
    private apiKey: string
  ) {}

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
      // Query TrueFoundry control plane for MCP servers
      const endpoint = `${this.truefoundryApiUrl}/mcp-servers?limit=100`;

      console.log(`Discovering MCP tools from TrueFoundry control plane: ${endpoint}`);

      // Note: SSL verification is disabled via NODE_TLS_REJECT_UNAUTHORIZED=0 in .env
      // This is required for corporate proxies with SSL inspection
      const response = await fetch(endpoint, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
      });

      console.log(`Response status: ${response.status} ${response.statusText}`);

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          console.error('Authentication failed. Verify AZ_AI_KEY is a valid TrueFoundry API token.');
        }
        console.warn(`TrueFoundry API returned ${response.status}: ${response.statusText}`);
        this.cachedTools = [];
        return [];
      }

      const data = await response.json();
      console.log(`Response structure:`, {
        hasData: 'data' in data,
        dataIsArray: Array.isArray(data.data),
        serverCount: data.data?.length || 0,
      });

      // Parse TrueFoundry MCP servers response
      const tools = this.parseTruefoundryResponse(data);

      if (tools.length > 0) {
        this.cachedTools = tools;
        this.lastFetch = new Date();
        console.log(`✓ Discovered ${tools.length} MCP tools from ${data.data?.length || 0} servers`);
        console.log(`Tools:`, tools.map(t => ({ name: t.name, description: t.description })));
        return tools;
      } else {
        console.warn('No MCP servers configured in TrueFoundry, or servers have no tools.');
        console.info('Configure MCP servers at: https://app.truefoundry.com/mcp-servers');
        this.cachedTools = [];
        return [];
      }

    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`Tool discovery error: ${message}`);

      // Provide detailed troubleshooting information
      if (error instanceof Error) {
        console.error('Error details:', {
          name: error.name,
          message: error.message,
          stack: error.stack?.split('\n').slice(0, 3).join('\n'),
        });

        if (error.message.includes('fetch failed')) {
          console.error('Network error - possible causes:');
          console.error('  1. Corporate proxy blocking request');
          console.error('  2. SSL certificate validation failing');
          console.error('  3. Network access to app.truefoundry.com blocked');
          console.error('  4. VPN or firewall restrictions');
          console.error('\nTry:');
          console.error('  - Check if you can access https://app.truefoundry.com in browser');
          console.error('  - Verify your API key has correct permissions');
          console.error('  - Check proxy settings if behind corporate firewall');
        }
      }

      // Fallback to manual configuration if network fails
      return this.loadManualConfiguration();
    }
  }

  /**
   * Load tools from manual configuration file
   * Used as fallback when API discovery fails (SSL, network, etc.)
   */
  private loadManualConfiguration(): McpTool[] {
    try {
      const configPath = path.join(process.cwd(), 'mcp-tools.config.json');

      if (!fs.existsSync(configPath)) {
        console.info('No manual MCP tools configuration found at:', configPath);
        console.info('Create mcp-tools.config.json to manually configure tools');
        return [];
      }

      console.log('📋 Loading MCP tools from manual configuration:', configPath);

      const configContent = fs.readFileSync(configPath, 'utf-8');
      const config = JSON.parse(configContent);

      if (!config.tools || !Array.isArray(config.tools)) {
        console.warn('Invalid manual configuration: missing tools array');
        return [];
      }

      const tools = this.normalizeTools(config.tools);

      if (tools.length > 0) {
        this.cachedTools = tools;
        this.lastFetch = new Date();
        console.log(`✓ Loaded ${tools.length} tools from manual configuration`);
        console.log(`Tools:`, tools.map(t => ({ name: t.name, description: t.description })));
      }

      return tools;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`Failed to load manual configuration: ${message}`);
      return [];
    }
  }

  /**
   * Parse TrueFoundry MCP servers API response
   * Format: { data: [{ fqn, tools: [...], ... }], pagination: {...} }
   */
  private parseTruefoundryResponse(data: any): McpTool[] {
    if (!data.data || !Array.isArray(data.data)) {
      console.warn('Invalid TrueFoundry response: missing data array');
      return [];
    }

    const allTools: any[] = [];

    for (const server of data.data) {
      if (!server.tools || !Array.isArray(server.tools)) {
        continue;
      }

      console.log(`  Server: ${server.fqn || server.id} has ${server.tools.length} tools`);
      allTools.push(...server.tools);
    }

    return this.normalizeTools(allTools);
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
  }
}
