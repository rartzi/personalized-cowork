/**
 * A2A Client — Agent-to-Agent Protocol Client
 * 
 * Enables this avatar to discover and communicate with other A2A agents.
 * 
 * Features:
 * - Discover agents by fetching their Agent Card
 * - Send messages to remote agents
 * - Get task status from remote agents
 * - Scan localhost ports to find nearby avatars
 * 
 * Based on the A2A Protocol Specification v0.2.1
 * https://github.com/a2aproject/A2A
 */

import { randomUUID } from 'crypto';
import {
  AgentCard, Task, Message, TextPart,
  JsonRpcRequest, JsonRpcResponse,
  SendMessageRequest,
} from './a2a-types';

// === Types ===

export interface DiscoveredAgent {
  card: AgentCard;
  url: string;
  discoveredAt: string;
}

// === A2A Client ===

export class A2AClient {
  /** Cache of discovered agents (url → agent info) */
  private agents = new Map<string, DiscoveredAgent>();

  /** Default timeout for HTTP requests (ms) — used for discovery, scanning, getTask */
  private timeout = 5000;

  /** Long timeout for message/send (ms) — remote agent may need human interaction */
  private messageSendTimeout = 5 * 60 * 1000; // 5 minutes

  /**
   * Discover an agent by fetching its Agent Card.
   * @param url Base URL of the agent (e.g., http://localhost:7860)
   */
  async discover(url: string): Promise<DiscoveredAgent> {
    const agentCardUrl = `${url}/.well-known/agent.json`;
    console.log(`[A2A Client] Discovering agent at ${agentCardUrl}`);

    const response = await this.fetchWithTimeout(agentCardUrl);

    if (!response.ok) {
      throw new Error(`Failed to discover agent at ${url}: ${response.status} ${response.statusText}`);
    }

    const card: AgentCard = await response.json();
    const agent: DiscoveredAgent = {
      card,
      url: card.url || url,
      discoveredAt: new Date().toISOString(),
    };

    // Cache the discovered agent
    this.agents.set(url, agent);
    console.log(`[A2A Client] Discovered agent: ${card.name} at ${url}`);
    console.log(`[A2A Client]   Skills: ${card.skills.map(s => s.name).join(', ')}`);

    return agent;
  }

  /**
   * Scan a range of localhost ports to find A2A agents.
   * @param startPort Start of port range (default: 7860)
   * @param count Number of ports to scan (default: 10)
   */
  async scanLocalAgents(startPort = 7860, count = 10): Promise<DiscoveredAgent[]> {
    console.log(`[A2A Client] Scanning ports ${startPort}-${startPort + count - 1} for A2A agents...`);
    const discovered: DiscoveredAgent[] = [];

    // Scan all ports in parallel
    const promises = Array.from({ length: count }, (_, i) => {
      const port = startPort + i;
      const url = `http://localhost:${port}`;
      return this.discover(url)
        .then(agent => discovered.push(agent))
        .catch(() => {
          // Silently ignore — port not responding or not an A2A agent
        });
    });

    await Promise.all(promises);

    console.log(`[A2A Client] Found ${discovered.length} agent(s)`);
    return discovered;
  }

  /** Name of this agent (set by the owner) */
  private senderName: string = 'Unknown Agent';

  /** Set the sender name used in outgoing messages */
  setSenderName(name: string): void {
    this.senderName = name;
  }

  /**
   * Send a text message to a remote agent.
   * @param url Agent's A2A endpoint URL
   * @param text Message text to send
   * @returns The task created by the remote agent
   */
  async sendMessage(url: string, text: string): Promise<Task> {
    const message: Message = {
      role: 'user',
      messageId: randomUUID(),
      parts: [{ type: 'text', text }],
      metadata: { senderName: this.senderName },
    };

    const rpcRequest: JsonRpcRequest = {
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'message/send',
      params: {
        message,
      } as unknown as Record<string, unknown>,
    };

    console.log(`[A2A Client] Sending message to ${url}: "${text.substring(0, 100)}..."`);

    // Use long timeout — the remote agent may need human interaction before responding
    const response = await this.fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rpcRequest),
    }, this.messageSendTimeout);

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`A2A request failed: ${response.status} ${response.statusText} - ${errorText}`);
    }

    const rpcResponse: JsonRpcResponse = await response.json();

    if (rpcResponse.error) {
      throw new Error(`A2A error [${rpcResponse.error.code}]: ${rpcResponse.error.message}`);
    }

    return rpcResponse.result as Task;
  }

  /**
   * Get the status of a task from a remote agent.
   * @param url Agent's A2A endpoint URL
   * @param taskId Task ID to query
   */
  async getTask(url: string, taskId: string): Promise<Task> {
    const rpcRequest: JsonRpcRequest = {
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'tasks/get',
      params: { id: taskId } as Record<string, unknown>,
    };

    const response = await this.fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rpcRequest),
    });

    if (!response.ok) {
      throw new Error(`A2A request failed: ${response.status}`);
    }

    const rpcResponse: JsonRpcResponse = await response.json();

    if (rpcResponse.error) {
      throw new Error(`A2A error [${rpcResponse.error.code}]: ${rpcResponse.error.message}`);
    }

    return rpcResponse.result as Task;
  }

  /**
   * Get all cached discovered agents.
   */
  getDiscoveredAgents(): DiscoveredAgent[] {
    return Array.from(this.agents.values());
  }

  /**
   * Get a cached agent by URL, or null if not yet discovered.
   */
  getCachedAgent(url: string): DiscoveredAgent | null {
    return this.agents.get(url) ?? null;
  }

  /**
   * Clear the agent cache.
   */
  clearCache(): void {
    this.agents.clear();
  }

  /**
   * Extract text from a task's response.
   * Looks at the task status message and artifacts.
   */
  static extractResponseText(task: Task): string {
    // First check the status message
    if (task.status?.message) {
      const textParts = task.status.message.parts
        .filter((p): p is TextPart => p.type === 'text')
        .map(p => p.text);
      if (textParts.length > 0) return textParts.join('\n');
    }

    // Then check artifacts
    if (task.artifacts && task.artifacts.length > 0) {
      const texts: string[] = [];
      for (const artifact of task.artifacts) {
        for (const part of artifact.parts) {
          if (part.type === 'text') {
            texts.push((part as TextPart).text);
          }
        }
      }
      if (texts.length > 0) return texts.join('\n');
    }

    return `[Task ${task.id} — state: ${task.status.state}]`;
  }

  /** Fetch with a timeout */
  private async fetchWithTimeout(url: string, options?: RequestInit, timeoutMs?: number): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs ?? this.timeout);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      return response;
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
