import { McpTool } from '../../shared/tool-types';

/**
 * Dynamic tool discovery service for TrueFoundry gateway.
 *
 * Discovers available MCP tools by querying the gateway's tool listing endpoint.
 * Tools are pre-configured as integrations by admins in TrueFoundry.
 *
 * The gateway automatically executes tools when passed in chat requests
 * and routes them to configured MCP servers with proper authentication.
 */
export class ToolDiscoveryService {
  private cachedTools: McpTool[] | null = null;
  private lastFetch: Date | null = null;
  private cacheTTL = 300000; // 5 minutes

  constructor(
    private gatewayType: 'truefoundry' | 'anthropic',
    private gatewayUrl?: string,
    private apiKey?: string
  ) {}

  /**
   * Returns available MCP tools for the current gateway.
   * For TrueFoundry, fetches from the gateway's tool discovery endpoint.
   * The gateway handles actual tool execution when these are used in chat.
   */
  async discoverTools(): Promise<McpTool[]> {
    // Check cache validity
    if (this.cachedTools && this.isCacheValid()) {
      return this.cachedTools;
    }

    if (this.gatewayType === 'truefoundry') {
      if (!this.gatewayUrl || !this.apiKey) {
        console.warn('Gateway URL or API key not configured for tool discovery');
        return [];
      }

      try {
        // Try multiple possible endpoint patterns
        const endpoints = [
          `${this.gatewayUrl}/mcp/tools`,
          `${this.gatewayUrl}/tools`,
          `${this.gatewayUrl}/integrations/mcp/tools`,
        ];

        for (const endpoint of endpoints) {
          try {
            console.log(`Attempting tool discovery from: ${endpoint}`);

            const response = await fetch(endpoint, {
              method: 'GET',
              headers: {
                'Authorization': `JWT ${this.apiKey}`,
                'Content-Type': 'application/json',
                'X-TFY-METADATA': '{}',
              },
            });

            if (response.ok) {
              const data = await response.json();

              // Handle different response formats
              const tools = this.parseToolsResponse(data);

              if (tools.length > 0) {
                this.cachedTools = tools;
                this.lastFetch = new Date();
                console.log(`✓ Discovered ${tools.length} tools from ${endpoint}`);
                return tools;
              }
            }
          } catch (error) {
            // Continue to next endpoint
            continue;
          }
        }

        // If all endpoints fail, log and return empty array
        console.warn('No MCP tool discovery endpoint found. MCP features will be unavailable.');
        console.warn('Configure MCP integrations in TrueFoundry or add tools to discovery.ts');
        this.cachedTools = [];
        return [];

      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error(`Tool discovery error: ${message}`);
        return [];
      }
    } else {
      // Anthropic gateway doesn't have MCP integration
      this.cachedTools = [];
      return [];
    }
  }

  /**
   * Parse different possible response formats from the gateway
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
