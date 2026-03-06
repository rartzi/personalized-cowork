import { ToolResultBlock } from '../../shared/tool-types';

export class ToolExecutor {
  private executionTimeout: number;

  constructor(
    private gatewayType: 'truefoundry' | 'anthropic',
    private gatewayUrl: string | undefined,
    private apiKey: string | undefined,
    executionTimeout: number = 30000 // 30 seconds default
  ) {
    this.executionTimeout = executionTimeout;
  }

  async executeToolViaGateway(
    toolName: string,
    parameters: Record<string, unknown>,
    toolUseId: string
  ): Promise<ToolResultBlock> {
    // Validate configuration
    if (!this.gatewayUrl || !this.apiKey) {
      return {
        type: 'tool_result',
        tool_use_id: toolUseId,
        content: 'Tool execution unavailable: Gateway not configured',
        is_error: true,
      };
    }

    try {
      const endpoint = `${this.gatewayUrl}/v1/mcp/execute`;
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

      // Create abort controller for timeout
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.executionTimeout);

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            tool: toolName,
            parameters,
          }),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
          const errorText = await response.text();
          return {
            type: 'tool_result',
            tool_use_id: toolUseId,
            content: `Tool execution failed: ${response.status} ${response.statusText}\n${errorText}`,
            is_error: true,
          };
        }

        const result = await response.json();

        return {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: result.content || result,
          is_error: result.success === false || result.is_error === true,
        };
      } catch (fetchError) {
        clearTimeout(timeoutId);
        throw fetchError;
      }
    } catch (error) {
      if (error instanceof Error) {
        if (error.name === 'AbortError') {
          return {
            type: 'tool_result',
            tool_use_id: toolUseId,
            content: `Tool execution timed out after ${this.executionTimeout}ms`,
            is_error: true,
          };
        }

        return {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: `Tool execution error: ${error.message}`,
          is_error: true,
        };
      }

      return {
        type: 'tool_result',
        tool_use_id: toolUseId,
        content: 'Tool execution error: Unknown error',
        is_error: true,
      };
    }
  }
}
