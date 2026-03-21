/**
 * JupyterService — manages a local Jupyter server and communicates with kernels.
 *
 * Lifecycle:
 *   ensureServer()  → spawns `jupyter server` if not already running
 *   stopServer()    → shuts it down
 *
 * Kernel operations (all proxy to the Jupyter REST API):
 *   listKernelSpecs()   → available runtimes (python3, etc.)
 *   startKernel(name)   → launches a kernel, returns id
 *   stopKernel(id)      → shuts down a kernel
 *   restartKernel(id)   → restarts a kernel
 *   interruptKernel(id) → interrupts current execution
 *
 * Execution:
 *   executeCode(kernelId, code, callbacks) → runs code via WebSocket
 *
 * File operations:
 *   getContents(path)   → read notebook file
 *   putContents(path, content) → save notebook file
 */

import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { v4 as uuidv4 } from 'uuid';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface KernelSpec {
  name: string;
  displayName: string;
  language: string;
}

export interface KernelInfo {
  id: string;
  name: string;
  state: 'starting' | 'idle' | 'busy' | 'dead';
}

export interface CellOutput {
  type: 'stream' | 'execute_result' | 'display_data' | 'error' | 'status';
  content: Record<string, unknown>;
}

export interface ExecutionCallbacks {
  onOutput: (output: CellOutput) => void;
  onStatus: (status: string) => void;
  onDone: () => void;
  onError: (error: string) => void;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class JupyterService extends EventEmitter {
  private serverProcess: ChildProcess | null = null;
  private baseUrl = '';
  private token = '';
  private wsConnections = new Map<string, WebSocket>();
  private starting = false;
  private jupyterPath = '/opt/homebrew/bin/jupyter';
  private port = 0; // Will be assigned dynamically

  /** Returns true if the server is running and reachable. */
  get isRunning(): boolean {
    return !!this.serverProcess && !!this.baseUrl;
  }

  // -------------------------------------------------------------------------
  // Server lifecycle
  // -------------------------------------------------------------------------

  /** Start Jupyter server if not already running. Returns base URL. */
  async ensureServer(): Promise<string> {
    if (this.isRunning) return this.baseUrl;
    if (this.starting) {
      // Wait for the ongoing start to finish
      return new Promise((resolve, reject) => {
        const check = setInterval(() => {
          if (this.isRunning) { clearInterval(check); resolve(this.baseUrl); }
          if (!this.starting && !this.isRunning) { clearInterval(check); reject(new Error('Server failed to start')); }
        }, 200);
      });
    }

    this.starting = true;
    this.token = uuidv4().replace(/-/g, '');
    // Pick a random port in the ephemeral range (49152–65535)
    this.port = 49152 + Math.floor(Math.random() * 16383);

    return new Promise((resolve, reject) => {
      const proc = spawn(this.jupyterPath, [
        'server',
        '--no-browser',
        `--port=${this.port}`,
        `--IdentityProvider.token=${this.token}`,
        '--ServerApp.disable_check_xsrf=True',
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PATH: [
            '/opt/homebrew/bin',
            '/opt/homebrew/sbin',
            '/usr/local/bin',
            '/usr/bin',
            '/bin',
            '/usr/sbin',
            '/sbin',
            process.env.PATH,
          ].filter(Boolean).join(':'),
        },
      });

      this.serverProcess = proc;

      let output = '';
      const onData = (chunk: Buffer) => {
        output += chunk.toString();
        // Jupyter prints a "running at" message when ready
        const ready = output.includes('Jupyter Server') && output.includes('is running at');
        if (ready && !this.baseUrl) {
          this.baseUrl = `http://localhost:${this.port}`;
          this.starting = false;
          console.log(`[JupyterService] Server started at ${this.baseUrl}`);
          resolve(this.baseUrl);
        }
      };

      proc.stderr?.on('data', onData);
      proc.stdout?.on('data', onData);

      proc.on('error', (err) => {
        this.starting = false;
        this.serverProcess = null;
        reject(new Error(`Failed to start Jupyter server: ${err.message}`));
      });

      proc.on('exit', (code) => {
        console.log(`[JupyterService] Server exited with code ${code}`);
        this.serverProcess = null;
        this.baseUrl = '';
        this.starting = false;
        this.emit('server-stopped');
      });

      // Timeout after 15 seconds
      setTimeout(() => {
        if (this.starting) {
          this.starting = false;
          proc.kill();
          this.serverProcess = null;
          reject(new Error('Jupyter server start timed out'));
        }
      }, 15_000);
    });
  }

  /** Stop the Jupyter server. */
  async stopServer(): Promise<void> {
    // Close all WebSocket connections first
    for (const [id, ws] of this.wsConnections) {
      ws.close();
      this.wsConnections.delete(id);
    }

    if (this.serverProcess) {
      this.serverProcess.kill('SIGTERM');
      this.serverProcess = null;
      this.baseUrl = '';
      this.token = '';
      console.log('[JupyterService] Server stopped');
    }
  }

  // -------------------------------------------------------------------------
  // REST API helpers
  // -------------------------------------------------------------------------

  private async api(path: string, options: RequestInit = {}): Promise<Response> {
    if (!this.isRunning) {
      await this.ensureServer();
    }
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      'Authorization': `token ${this.token}`,
      ...((options.headers as Record<string, string>) || {}),
    };
    if (options.body && typeof options.body === 'string') {
      headers['Content-Type'] = 'application/json';
    }
    return fetch(url, { ...options, headers });
  }

  // -------------------------------------------------------------------------
  // Kernel specs
  // -------------------------------------------------------------------------

  /** List available kernel specs (runtimes), with retry for server startup race. */
  async listKernelSpecs(): Promise<KernelSpec[]> {
    const maxRetries = 5;
    const retryDelay = 500; // ms
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(`[JupyterService] listKernelSpecs attempt ${attempt}/${maxRetries} → ${this.baseUrl}/api/kernelspecs`);
        const res = await this.api('/api/kernelspecs');
        if (!res.ok) {
          console.warn(`[JupyterService] listKernelSpecs HTTP ${res.status}: ${res.statusText}`);
          if (attempt < maxRetries) { await this.delay(retryDelay); continue; }
          throw new Error(`Failed to list kernel specs: ${res.status} ${res.statusText}`);
        }
        const data = await res.json() as { kernelspecs: Record<string, { spec: { display_name: string; language: string } }> };
        const specs = Object.entries(data.kernelspecs).map(([name, ks]) => ({
          name,
          displayName: ks.spec.display_name,
          language: ks.spec.language,
        }));
        console.log(`[JupyterService] Found ${specs.length} kernel specs:`, specs.map(s => s.name));
        return specs;
      } catch (err: any) {
        console.warn(`[JupyterService] listKernelSpecs attempt ${attempt} failed:`, err.message);
        if (attempt < maxRetries) { await this.delay(retryDelay); continue; }
        throw err;
      }
    }
    return []; // Should not reach here
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // -------------------------------------------------------------------------
  // Kernel management
  // -------------------------------------------------------------------------

  /** Start a new kernel. Returns kernel info with id. */
  async startKernel(specName = 'python3'): Promise<KernelInfo> {
    const res = await this.api('/api/kernels', {
      method: 'POST',
      body: JSON.stringify({ name: specName }),
    });
    if (!res.ok) throw new Error(`Failed to start kernel: ${res.statusText}`);
    const data = await res.json() as { id: string; name: string; execution_state: string };
    return {
      id: data.id,
      name: data.name,
      state: data.execution_state as KernelInfo['state'],
    };
  }

  /** List running kernels. */
  async listKernels(): Promise<KernelInfo[]> {
    const res = await this.api('/api/kernels');
    if (!res.ok) throw new Error(`Failed to list kernels: ${res.statusText}`);
    const data = await res.json() as { id: string; name: string; execution_state: string }[];
    return data.map(k => ({
      id: k.id,
      name: k.name,
      state: k.execution_state as KernelInfo['state'],
    }));
  }

  /** Stop a running kernel. */
  async stopKernel(kernelId: string): Promise<void> {
    // Close WebSocket first
    const ws = this.wsConnections.get(kernelId);
    if (ws) { ws.close(); this.wsConnections.delete(kernelId); }

    const res = await this.api(`/api/kernels/${kernelId}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Failed to stop kernel: ${res.statusText}`);
    }
  }

  /** Restart a kernel. */
  async restartKernel(kernelId: string): Promise<void> {
    const res = await this.api(`/api/kernels/${kernelId}/restart`, { method: 'POST' });
    if (!res.ok) throw new Error(`Failed to restart kernel: ${res.statusText}`);
  }

  /** Interrupt kernel execution. */
  async interruptKernel(kernelId: string): Promise<void> {
    const res = await this.api(`/api/kernels/${kernelId}/interrupt`, { method: 'POST' });
    if (!res.ok) throw new Error(`Failed to interrupt kernel: ${res.statusText}`);
  }

  // -------------------------------------------------------------------------
  // Code execution via WebSocket
  // -------------------------------------------------------------------------

  /** Get or create a WebSocket connection to a kernel. */
  private getKernelWs(kernelId: string): WebSocket {
    let ws = this.wsConnections.get(kernelId);
    if (ws && ws.readyState === WebSocket.OPEN) return ws;

    const wsUrl = this.baseUrl.replace('http', 'ws');
    ws = new WebSocket(
      `${wsUrl}/api/kernels/${kernelId}/channels?token=${this.token}`
    );

    ws.on('error', (err) => {
      console.error(`[JupyterService] WebSocket error for kernel ${kernelId}:`, err.message);
    });

    ws.on('close', () => {
      this.wsConnections.delete(kernelId);
    });

    this.wsConnections.set(kernelId, ws);
    return ws;
  }

  /** Wait for WebSocket to be in OPEN state. */
  private waitForWsOpen(ws: WebSocket, timeout = 5000): Promise<void> {
    if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket connection timed out')), timeout);
      ws.once('open', () => { clearTimeout(timer); resolve(); });
      ws.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
  }

  /**
   * Execute code in a kernel and stream results via callbacks.
   * Returns the message ID for correlation.
   */
  async executeCode(kernelId: string, code: string, callbacks: ExecutionCallbacks): Promise<string> {
    const ws = this.getKernelWs(kernelId);
    await this.waitForWsOpen(ws);

    const msgId = uuidv4();
    const session = uuidv4();

    // Jupyter wire protocol: execute_request
    const msg = {
      header: {
        msg_id: msgId,
        username: 'az-avatar',
        session,
        msg_type: 'execute_request',
        version: '5.3',
        date: new Date().toISOString(),
      },
      parent_header: {},
      metadata: {},
      content: {
        code,
        silent: false,
        store_history: true,
        user_expressions: {},
        allow_stdin: false,
        stop_on_error: true,
      },
      buffers: [],
      channel: 'shell',
    };

    // Listen for responses related to this message
    const handler = (data: WebSocket.Data) => {
      try {
        const reply = JSON.parse(data.toString());
        const parentMsgId = reply.parent_header?.msg_id;
        if (parentMsgId !== msgId) return;

        const msgType = reply.header?.msg_type;
        const content = reply.content || {};

        switch (msgType) {
          case 'stream':
            callbacks.onOutput({ type: 'stream', content: { name: content.name, text: content.text } });
            break;
          case 'execute_result':
            callbacks.onOutput({ type: 'execute_result', content: { data: content.data, metadata: content.metadata } });
            break;
          case 'display_data':
            callbacks.onOutput({ type: 'display_data', content: { data: content.data, metadata: content.metadata } });
            break;
          case 'error':
            callbacks.onOutput({
              type: 'error',
              content: { ename: content.ename, evalue: content.evalue, traceback: content.traceback },
            });
            break;
          case 'status':
            callbacks.onStatus(content.execution_state);
            if (content.execution_state === 'idle') {
              // Execution finished
              ws.removeListener('message', handler);
              callbacks.onDone();
            }
            break;
          case 'execute_reply':
            // This comes on the shell channel — status tells us when done
            if (content.status === 'error') {
              callbacks.onOutput({
                type: 'error',
                content: { ename: content.ename, evalue: content.evalue, traceback: content.traceback },
              });
            }
            break;
        }
      } catch (err) {
        console.error('[JupyterService] Failed to parse WS message:', err);
      }
    };

    ws.on('message', handler);
    ws.send(JSON.stringify(msg));

    return msgId;
  }

  // -------------------------------------------------------------------------
  // File operations (via Jupyter Contents API)
  // -------------------------------------------------------------------------

  /** Read a notebook file via the Contents API. */
  async getContents(filePath: string): Promise<unknown> {
    const res = await this.api(`/api/contents/${encodeURIComponent(filePath)}`);
    if (!res.ok) throw new Error(`Failed to get contents: ${res.statusText}`);
    return res.json();
  }

  /** Save a notebook file via the Contents API. */
  async putContents(filePath: string, content: unknown): Promise<void> {
    const res = await this.api(`/api/contents/${encodeURIComponent(filePath)}`, {
      method: 'PUT',
      body: JSON.stringify(content),
    });
    if (!res.ok) throw new Error(`Failed to save contents: ${res.statusText}`);
  }
}

// Singleton instance
export const jupyterService = new JupyterService();
