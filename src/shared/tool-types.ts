// Shared type definitions for MCP tool support

export interface McpTool {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string | unknown;
  is_error?: boolean;
}

export interface ToolExecutionStatus {
  id: string;
  name: string;
  input: Record<string, unknown>;
  status: 'executing' | 'completed' | 'failed';
}

export interface StreamChunk {
  type: 'text' | 'tool_use' | 'tool_result' | 'error' | 'done';
  conversationId?: string;
  content?: string;
  tool?: ToolExecutionStatus;
  tool_result?: {
    tool_use_id: string;
    content: string | unknown;
    is_error: boolean;
  };
  error?: string;
}
