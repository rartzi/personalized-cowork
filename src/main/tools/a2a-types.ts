/**
 * A2A Protocol Types
 * 
 * Based on the Agent2Agent (A2A) Protocol Specification v1.0.0
 * https://github.com/a2aproject/A2A
 * 
 * Implements the JSON-RPC binding for local agent-to-agent communication.
 */

// === Agent Card ===

export interface AgentCard {
  name: string;
  description: string;
  url: string;                     // A2A service endpoint URL
  version: string;                 // Agent card version
  provider?: AgentProvider;
  capabilities: AgentCapabilities;
  skills: AgentSkill[];
  defaultInputModes?: string[];    // e.g. ["text", "file"]
  defaultOutputModes?: string[];   // e.g. ["text", "file"]
  supportsAuthenticatedExtendedCard?: boolean;
}

export interface AgentProvider {
  organization: string;
  url?: string;
}

export interface AgentCapabilities {
  streaming?: boolean;
  pushNotifications?: boolean;
  stateTransitionHistory?: boolean;
}

export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  inputModes?: string[];           // e.g. ["text"]
  outputModes?: string[];          // e.g. ["text", "file"]
  tags?: string[];
  examples?: string[];
}

// === Task ===

export type TaskState =
  | 'submitted'
  | 'working'
  | 'input-required'
  | 'completed'
  | 'canceled'
  | 'failed'
  | 'rejected';

export interface Task {
  id: string;
  contextId?: string;
  status: TaskStatus;
  artifacts?: Artifact[];
  history?: Message[];
  metadata?: Record<string, unknown>;
}

export interface TaskStatus {
  state: TaskState;
  message?: Message;
  timestamp?: string;
}

// === Message & Parts ===

export interface Message {
  role: 'user' | 'agent';
  messageId: string;
  parts: Part[];
  metadata?: Record<string, unknown>;
}

export interface TextPart {
  type: 'text';
  text: string;
  metadata?: Record<string, unknown>;
}

export interface FilePart {
  type: 'file';
  file: {
    name?: string;
    mimeType?: string;
    bytes?: string;    // base64 encoded
    uri?: string;
  };
  metadata?: Record<string, unknown>;
}

export interface DataPart {
  type: 'data';
  data: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export type Part = TextPart | FilePart | DataPart;

// === Artifact ===

export interface Artifact {
  artifactId: string;
  name?: string;
  parts: Part[];
  metadata?: Record<string, unknown>;
}

// === JSON-RPC ===

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

// === A2A Request/Response Types ===

export interface SendMessageRequest {
  message: Message;
  configuration?: SendMessageConfiguration;
  metadata?: Record<string, unknown>;
}

export interface SendMessageConfiguration {
  acceptedOutputModes?: string[];
  historyLength?: number;
  pushNotificationConfig?: unknown;
}

export interface GetTaskRequest {
  id: string;
  historyLength?: number;
}

export interface CancelTaskRequest {
  id: string;
}

// === Task Events (for streaming) ===

export interface TaskStatusUpdateEvent {
  type: 'status';
  taskId: string;
  contextId?: string;
  status: TaskStatus;
  final: boolean;
}

export interface TaskArtifactUpdateEvent {
  type: 'artifact';
  taskId: string;
  artifact: Artifact;
}

// === A2A Error Codes ===

export const A2AErrorCodes = {
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  CONTENT_TYPE_NOT_SUPPORTED: -32003,
  UNSUPPORTED_OPERATION: -32004,
  PUSH_NOTIFICATION_NOT_SUPPORTED: -32005,

  // Standard JSON-RPC errors
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;
