import { McpTool } from '../../shared/tool-types';

export class ToolDiscoveryService {
  private cachedTools: McpTool[] | null = null;
  private lastFetch: Date | null = null;
  private cacheTTL: number;

  constructor(
    private gatewayType: 'truefoundry' | 'anthropic',
    private gatewayUrl: string | undefined,
    private apiKey: string | undefined,
    cacheTTL: number = 300000 // 5 minutes default
  ) {
    this.cacheTTL = cacheTTL;
  }

  async discoverTools(): Promise<McpTool[]> {
    // Check cache validity
    if (this.isCacheValid()) {
      return this.cachedTools!;
    }

    // Validate configuration
    if (!this.gatewayUrl || !this.apiKey) {
      console.warn('Gateway URL or API key not configured for tool discovery');
      return [];
    }

    try {
      // Fetch from gateway
      const endpoint = `${this.gatewayUrl}/v1/mcp/tools`;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      // Set authorization based on gateway type
      if (this.gatewayType === 'truefoundry') {
        headers['Authorization'] = `JWT ${this.apiKey}`;
        headers['X-TFY-METADATA'] = '{}';
        headers['X-TFY-LOGGING-CONFIG'] = '{"enabled": true}';
      } else {
        headers['Authorization'] = `Bearer ${this.apiKey}`;
        headers['anthropic-version'] = '2023-06-01';
      }

      const response = await fetch(endpoint, {
        method: 'GET',
        headers,
      });

      if (!response.ok) {
        console.error(`Tool discovery failed: ${response.status} ${response.statusText}`);
        return [];
      }

      const data = await response.json();
      const tools: McpTool[] = data.tools || [];
      this.cachedTools = tools;
      this.lastFetch = new Date();

      console.log(`Discovered ${tools.length} tools from gateway`);
      return tools;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`Tool discovery error: ${message}`);
      return [];
    }
  }

  private isCacheValid(): boolean {
    if (!this.cachedTools || !this.lastFetch) {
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
