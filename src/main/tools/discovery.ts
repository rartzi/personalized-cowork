import { McpTool } from '../../shared/tool-types';

/**
 * Simplified tool discovery service for TrueFoundry gateway.
 *
 * Note: TrueFoundry's gateway handles MCP tool execution internally.
 * Tools are pre-configured as integrations by admins. This service
 * provides a static list of known tools or fetches from configuration.
 *
 * The gateway automatically executes tools when passed in chat requests
 * and routes them to configured MCP servers with proper authentication.
 */
export class ToolDiscoveryService {
  private cachedTools: McpTool[] | null = null;

  constructor(
    private gatewayType: 'truefoundry' | 'anthropic'
  ) {}

  /**
   * Returns available MCP tools for the current gateway.
   * For TrueFoundry, this returns a static list since tools are pre-configured.
   * The gateway handles actual tool execution when these are used in chat.
   */
  async discoverTools(): Promise<McpTool[]> {
    if (this.cachedTools) {
      return this.cachedTools;
    }

    // For TrueFoundry gateway, tools are pre-configured MCP integrations
    // Return a static list of known tools that the gateway can execute
    if (this.gatewayType === 'truefoundry') {
      this.cachedTools = [
        {
          name: 'confluence_search',
          description: 'Search Confluence for documentation and information. Use this when the user asks about internal documentation, policies, or knowledge base articles.',
          input_schema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'The search query to find relevant Confluence pages',
              },
              space: {
                type: 'string',
                description: 'Optional: Confluence space key to limit search scope',
              },
            },
            required: ['query'],
          },
        },
        {
          name: 'confluence_get_page',
          description: 'Retrieve the full content of a specific Confluence page by its ID or title.',
          input_schema: {
            type: 'object',
            properties: {
              page_id: {
                type: 'string',
                description: 'The Confluence page ID',
              },
              title: {
                type: 'string',
                description: 'The Confluence page title (alternative to page_id)',
              },
              space: {
                type: 'string',
                description: 'The Confluence space key (required when using title)',
              },
            },
            required: [],
          },
        },
      ];
    } else {
      // Anthropic gateway doesn't have MCP integration
      this.cachedTools = [];
    }

    console.log(`Loaded ${this.cachedTools.length} tools for ${this.gatewayType} gateway`);
    return this.cachedTools;
  }

  clearCache(): void {
    this.cachedTools = null;
  }
}
