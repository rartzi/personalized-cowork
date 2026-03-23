/**
 * A2A Server — Agent-to-Agent Protocol Server
 * 
 * Exposes this avatar as an A2A-compliant agent over HTTP.
 * Other avatars can discover this agent's capabilities and send tasks.
 * 
 * Implements:
 * - GET /.well-known/agent.json → Agent Card (discovery)
 * - POST / → JSON-RPC endpoint (task operations)
 * 
 * Based on the A2A Protocol Specification v0.2.1
 * https://github.com/a2aproject/A2A
 */

import * as http from 'http';
import { randomUUID } from 'crypto';
import {
  AgentCard, AgentSkill, Task, TaskState, TaskStatus,
  Message, TextPart, Artifact,
  JsonRpcRequest, JsonRpcResponse, JsonRpcError,
  SendMessageRequest, GetTaskRequest, CancelTaskRequest,
  A2AErrorCodes,
} from './a2a-types';

// === Types ===

export interface A2AServerConfig {
  /** Agent display name */
  name: string;
  /** Agent description */
  description: string;
  /** Starting port (will auto-increment if in use). Default: 7860 */
  port?: number;
  /** Skills this agent exposes. Default: [] */
  skills?: AgentSkill[];
  /** Handler for incoming messages — called when another agent sends a task */
  /** Handler for incoming messages — called when another agent sends a task.
   *  Receives (message, taskId, server) so the handler can use waitForHumanReply. */
  onMessage?: (message: Message, taskId: string, server: A2AServer) => Promise<string>;
}

// === Task Store (in-memory) ===

class TaskStore {
  private tasks = new Map<string, Task>();

  create(message: Message): Task {
    const task: Task = {
      id: randomUUID(),
      contextId: randomUUID(),
      status: {
        state: 'submitted',
        timestamp: new Date().toISOString(),
      },
      history: [message],
      artifacts: [],
    };
    this.tasks.set(task.id, task);
    return task;
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  update(id: string, updates: Partial<Task>): Task | undefined {
    const task = this.tasks.get(id);
    if (!task) return undefined;
    Object.assign(task, updates);
    this.tasks.set(id, task);
    return task;
  }

  list(): Task[] {
    return Array.from(this.tasks.values());
  }
}

// === A2A Server ===

export class A2AServer {
  private server: http.Server | null = null;
  private taskStore = new TaskStore();
  private config: Required<A2AServerConfig>;
  private actualPort: number = 0;
  private pendingReplies = new Map<string, { resolve: (text: string) => void; timer: ReturnType<typeof setTimeout> }>();
  private static readonly REPLY_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes


  constructor(config: A2AServerConfig) {
    this.config = {
      ...config,
      port: config.port ?? 7860,
      skills: config.skills ?? [],
      onMessage: config.onMessage ?? (async (msg, _taskId, _server) => `Received: ${msg.parts.map(p => p.type === 'text' ? p.text : `[${p.type}]`).join(' ')}`),
    };
  }

  /** Get the port the server is actually listening on */
  /** Resolve a pending human reply for a given task */
  resolvePendingReply(taskId: string, text: string): boolean {
    const pending = this.pendingReplies.get(taskId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingReplies.delete(taskId);
    pending.resolve(text);
    return true;
  }

  /** Create a promise that waits for a human reply. Never auto-resolves on timeout — just cleans up silently. */
  waitForHumanReply(taskId: string): Promise<string> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(taskId);
        console.log(`[A2A Server] Reply timeout for task ${taskId} — staying silent.`);
        // Do NOT resolve — the task stays in "working" state.
        // The remote agent can poll via tasks/get if needed.
      }, A2AServer.REPLY_TIMEOUT_MS);

      this.pendingReplies.set(taskId, { resolve, timer });
    });
  }


  getPort(): number {
    return this.actualPort;
  }

  /** Get the full URL of this agent's A2A endpoint */
  getUrl(): string {
    return `http://localhost:${this.actualPort}`;
  }

  /** Build the Agent Card for discovery */
  getAgentCard(): AgentCard {
    return {
      name: this.config.name,
      description: this.config.description,
      url: this.getUrl(),
      version: '1.0.0',
      provider: {
        organization: 'AstraZeneca',
      },
      capabilities: {
        streaming: false,
        pushNotifications: false,
        stateTransitionHistory: true,
      },
      skills: this.config.skills,
      defaultInputModes: ['text'],
      defaultOutputModes: ['text'],
    };
  }

  /** Start the HTTP server, killing stale processes on EADDRINUSE */
  async start(): Promise<number> {
    const maxRetries = 5;
    let port = this.config.port;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        this.actualPort = await this.tryListen(port);
        return this.actualPort;
      } catch (err: any) {
        if (err.code === 'EADDRINUSE') {
          // On first attempt for this port, try to kill the stale process
          if (attempt === 0) {
            console.log(`[A2A Server] Port ${port} in use — attempting to kill stale process...`);
            const killed = await this.killProcessOnPort(port);
            if (killed) {
              // Wait for OS to release the port
              await new Promise(r => setTimeout(r, 500));
              continue; // retry same port
            }
          }
          console.log(`[A2A Server] Port ${port} still in use, trying ${port + 1}...`);
          port++;
          continue;
        }
        throw err;
      }
    }
    throw new Error(`[A2A Server] No available port found in range ${this.config.port}-${this.config.port + maxRetries}`);
  }

  /**
   * Kill the process occupying a given port.
   * Uses `lsof` on macOS/Linux to find the PID, then sends SIGKILL.
   * Returns true if a process was found and killed, false otherwise.
   */
  private async killProcessOnPort(port: number): Promise<boolean> {
    try {
      const { exec } = require('child_process');
      const { promisify } = require('util');
      const execAsync = promisify(exec);

      // Find PIDs listening on the port (works on macOS and Linux)
      const { stdout } = await execAsync(
        `lsof -ti tcp:${port} -sTCP:LISTEN`,
        { shell: '/bin/sh' }
      ).catch(() => ({ stdout: '' }));

      const pids = stdout.trim().split('\n').filter((p: string) => p.length > 0);
      if (pids.length === 0) {
        console.log(`[A2A Server] No process found on port ${port}`);
        return false;
      }

      for (const pid of pids) {
        try {
          process.kill(parseInt(pid, 10), 'SIGKILL');
          console.log(`[A2A Server] Killed stale process ${pid} on port ${port}`);
        } catch (killErr: any) {
          // ESRCH = process already gone — that's fine
          if (killErr.code !== 'ESRCH') {
            console.warn(`[A2A Server] Failed to kill PID ${pid}:`, killErr.message);
          }
        }
      }
      return true;
    } catch (err) {
      console.warn('[A2A Server] killProcessOnPort failed:', err);
      return false;
    }
  }

  /** Try to listen on a specific port. Rejects with EADDRINUSE if taken. */
  private tryListen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handleRequest(req, res);
      });

      server.on('error', (err) => {
        server.close();
        reject(err);
      });

      server.listen(port, '127.0.0.1', () => {
        this.server = server;
        console.log(`[A2A Server] Listening on http://127.0.0.1:${port}`);
        console.log(`[A2A Server] Agent Card: http://127.0.0.1:${port}/.well-known/agent.json`);
        resolve(port);
      });
    });
  }

  /** Stop the HTTP server */
  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          console.log('[A2A Server] Stopped');
          this.server = null;
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  /** Route incoming HTTP requests */
  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    // CORS headers for local development
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url || '/';

    // GET /.well-known/agent.json → Agent Card
    if (req.method === 'GET' && url === '/.well-known/agent.json') {
      this.handleAgentCard(res);
      return;
    }

    // POST / → JSON-RPC
    if (req.method === 'POST' && url === '/') {
      this.handleJsonRpc(req, res);
      return;
    }

    // 404
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }

  /** Serve the Agent Card */
  private handleAgentCard(res: http.ServerResponse): void {
    const card = this.getAgentCard();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(card, null, 2));
  }

  /** Handle JSON-RPC requests */
  private async handleJsonRpc(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const body = await this.readBody(req);
      const rpcRequest: JsonRpcRequest = JSON.parse(body);

      console.log(`[A2A Server] JSON-RPC method: ${rpcRequest.method}`);

      let result: unknown;
      let error: JsonRpcError | undefined;

      switch (rpcRequest.method) {
        case 'message/send':
          result = await this.handleSendMessage(rpcRequest.params as unknown as SendMessageRequest);
          break;

        case 'tasks/get':
          result = this.handleGetTask(rpcRequest.params as unknown as GetTaskRequest);
          break;

        case 'tasks/cancel':
          result = this.handleCancelTask(rpcRequest.params as unknown as CancelTaskRequest);
          break;

        default:
          error = {
            code: A2AErrorCodes.METHOD_NOT_FOUND,
            message: `Unknown method: ${rpcRequest.method}`,
          };
      }

      const response: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: rpcRequest.id,
        ...(error ? { error } : { result }),
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));

    } catch (err) {
      console.error('[A2A Server] JSON-RPC error:', err);
      const response: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: A2AErrorCodes.PARSE_ERROR,
          message: err instanceof Error ? err.message : 'Parse error',
        },
      };
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    }
  }

  /** Handle message/send — the core A2A method */
  private async handleSendMessage(request: SendMessageRequest): Promise<Task> {
    const { message } = request;

    // Create a task for this message
    const task = this.taskStore.create(message);

    // Update to working state
    this.taskStore.update(task.id, {
      status: {
        state: 'working',
        timestamp: new Date().toISOString(),
      },
    });

    try {
      // Process the message through the configured handler
      const responseText = await this.config.onMessage(message, task.id, this);

      // Create the response message
      const responseMessage: Message = {
        role: 'agent',
        messageId: randomUUID(),
        parts: [{ type: 'text', text: responseText }],
      };

      // Create artifact with the response
      const artifact: Artifact = {
        artifactId: randomUUID(),
        name: 'response',
        parts: [{ type: 'text', text: responseText }],
      };

      // Update task to completed
      const completed = this.taskStore.update(task.id, {
        status: {
          state: 'completed',
          message: responseMessage,
          timestamp: new Date().toISOString(),
        },
        artifacts: [artifact],
      });

      return completed || task;

    } catch (err) {
      // Update task to failed
      const errorMessage: Message = {
        role: 'agent',
        messageId: randomUUID(),
        parts: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
      };

      const failed = this.taskStore.update(task.id, {
        status: {
          state: 'failed',
          message: errorMessage,
          timestamp: new Date().toISOString(),
        },
      });

      return failed || task;
    }
  }

  /** Handle tasks/get */
  private handleGetTask(request: GetTaskRequest): Task {
    const task = this.taskStore.get(request.id);
    if (!task) {
      throw Object.assign(new Error('Task not found'), {
        code: A2AErrorCodes.TASK_NOT_FOUND,
      });
    }

    // Optionally trim history
    if (request.historyLength !== undefined && task.history) {
      return {
        ...task,
        history: task.history.slice(-request.historyLength),
      };
    }

    return task;
  }

  /** Handle tasks/cancel */
  private handleCancelTask(request: CancelTaskRequest): Task {
    const task = this.taskStore.get(request.id);
    if (!task) {
      throw Object.assign(new Error('Task not found'), {
        code: A2AErrorCodes.TASK_NOT_FOUND,
      });
    }

    // Can only cancel tasks that are still in progress
    if (task.status.state === 'completed' || task.status.state === 'failed' || task.status.state === 'canceled') {
      throw Object.assign(new Error('Task is not cancelable'), {
        code: A2AErrorCodes.TASK_NOT_CANCELABLE,
      });
    }

    const canceled = this.taskStore.update(task.id, {
      status: {
        state: 'canceled',
        timestamp: new Date().toISOString(),
      },
    });

    return canceled || task;
  }

  /** Read request body as string */
  private readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks).toString()));
      req.on('error', reject);
    });
  }
}
