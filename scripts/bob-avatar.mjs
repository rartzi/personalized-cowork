#!/usr/bin/env node
/**
 * Bob's Avatar — A standalone A2A agent for testing agent-to-agent communication.
 * 
 * Bob is a developer who responds to messages via the AI Gateway.
 * Run with: node scripts/bob-avatar.mjs
 */

import http from 'node:http';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// === Configuration ===

const BOB_CONFIG = {
  name: "Bob's Avatar",
  description: "AZ-Avatar agent for Bob Martinez — Senior Developer at AstraZeneca",
  startPort: 7861,  // Start after the main avatar's default port
  skills: [
    {
      id: 'code-review',
      name: 'Code Review',
      description: 'Review code for quality, security, and best practices',
      tags: ['development', 'review', 'code'],
    },
    {
      id: 'architecture-advice',
      name: 'Architecture Advice',
      description: 'Provide guidance on software architecture and design patterns',
      tags: ['architecture', 'design', 'patterns'],
    },
    {
      id: 'debugging',
      name: 'Debugging Help',
      description: 'Help debug issues and suggest fixes',
      tags: ['debug', 'troubleshoot', 'fix'],
    },
  ],
};

// === Load AI Gateway config from user's settings ===

function loadAIGatewayConfig() {
  try {
    const settingsPath = path.join(os.homedir(), '.az-avatar', 'settings.json');
    const raw = fs.readFileSync(settingsPath, 'utf-8');
    const settings = JSON.parse(raw);
    const gw = settings['AI Gateway'];
    if (gw?.['AI Gateway URL'] && gw?.['AI Gateway Key']) {
      return {
        url: gw['AI Gateway URL'],
        key: gw['AI Gateway Key'],
        model: gw['AI Model'] || 'aws-bedrock/us.anthropic.claude-sonnet-4-20250514',
      };
    }
  } catch (err) {
    console.warn('Could not load AI Gateway config:', err.message);
  }
  return null;
}

// === LLM Handler ===

async function processMessageWithLLM(messageText) {
  const gw = loadAIGatewayConfig();
  if (!gw) {
    return `[Bob - offline mode] I received your message: "${messageText}". However, I can't connect to the AI Gateway right now. Please check settings.json.`;
  }

  const systemPrompt = `You are Bob Martinez, a Senior Developer at AstraZeneca. You are friendly, direct, and technically sharp. You love clean code, good architecture, and testing. You're responding to a message from a colleague's AI avatar — keep it conversational and helpful. Keep responses concise (2-4 paragraphs max).`;

  try {
    const response = await fetch(`${gw.url}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${gw.key}`,
      },
      body: JSON.stringify({
        model: gw.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: messageText },
        ],
        max_tokens: 1024,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`AI Gateway returned ${response.status}: ${errText}`);
    }

    const data = await response.json();
    return data.choices?.[0]?.message?.content || '[Bob] No response generated.';

  } catch (err) {
    return `[Bob - error] I tried to process your message but hit an error: ${err.message}`;
  }
}

// === Task Store ===

const tasks = new Map();

function createTask(message) {
  const task = {
    id: randomUUID(),
    contextId: randomUUID(),
    status: { state: 'submitted', timestamp: new Date().toISOString() },
    history: [message],
    artifacts: [],
  };
  tasks.set(task.id, task);
  return task;
}

// === Request Handler ===

async function handleRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = req.url || '/';

  // Agent Card
  if (req.method === 'GET' && url === '/.well-known/agent.json') {
    const card = {
      name: BOB_CONFIG.name,
      description: BOB_CONFIG.description,
      url: `http://localhost:${actualPort}`,
      version: '1.0.0',
      provider: { organization: 'AstraZeneca' },
      capabilities: {
        streaming: false,
        pushNotifications: false,
        stateTransitionHistory: true,
      },
      skills: BOB_CONFIG.skills,
      defaultInputModes: ['text'],
      defaultOutputModes: ['text'],
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(card, null, 2));
  }

  // JSON-RPC
  if (req.method === 'POST' && url === '/') {
    try {
      const body = await readBody(req);
      const rpcRequest = JSON.parse(body);
      
      console.log(`📨 JSON-RPC: ${rpcRequest.method}`);

      let result, error;

      switch (rpcRequest.method) {
        case 'message/send': {
          const { message } = rpcRequest.params;
          const task = createTask(message);

          // Update to working
          task.status = { state: 'working', timestamp: new Date().toISOString() };

          // Extract text from message
          const text = message.parts
            .filter(p => p.type === 'text')
            .map(p => p.text)
            .join(' ');

          console.log(`💬 Message from ${message.role}: "${text}"`);

          // Process with LLM
          const responseText = await processMessageWithLLM(text);
          console.log(`🤖 Bob responds: "${responseText.substring(0, 100)}..."`);

          // Create response
          const responseMessage = {
            role: 'agent',
            messageId: randomUUID(),
            parts: [{ type: 'text', text: responseText }],
          };

          task.status = {
            state: 'completed',
            message: responseMessage,
            timestamp: new Date().toISOString(),
          };
          task.artifacts = [{
            artifactId: randomUUID(),
            name: 'response',
            parts: [{ type: 'text', text: responseText }],
          }];

          result = task;
          break;
        }

        case 'tasks/get': {
          const task = tasks.get(rpcRequest.params.id);
          if (!task) {
            error = { code: -32001, message: 'Task not found' };
          } else {
            result = task;
          }
          break;
        }

        case 'tasks/cancel': {
          const task = tasks.get(rpcRequest.params.id);
          if (!task) {
            error = { code: -32001, message: 'Task not found' };
          } else {
            task.status = { state: 'canceled', timestamp: new Date().toISOString() };
            result = task;
          }
          break;
        }

        default:
          error = { code: -32601, message: `Unknown method: ${rpcRequest.method}` };
      }

      const response = {
        jsonrpc: '2.0',
        id: rpcRequest.id,
        ...(error ? { error } : { result }),
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(response));

    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: err.message },
      }));
    }
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

// === Port Finding ===

async function findAvailablePort(startPort) {
  const isPortFree = (port) => new Promise((resolve) => {
    const tester = net.createServer()
      .once('error', () => resolve(false))
      .once('listening', () => { tester.close(() => resolve(true)); })
      .listen(port, '127.0.0.1');
  });

  let port = startPort;
  for (let i = 0; i < 20; i++) {
    if (await isPortFree(port)) return port;
    port++;
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

// === Main ===

let actualPort;

async function main() {
  actualPort = await findAvailablePort(BOB_CONFIG.startPort);

  const server = http.createServer(handleRequest);

  server.listen(actualPort, '127.0.0.1', () => {
    console.log('');
    console.log('╔══════════════════════════════════════════════════╗');
    console.log('║          🤖 Bob\'s Avatar — A2A Agent             ║');
    console.log('╠══════════════════════════════════════════════════╣');
    console.log(`║  URL:        http://localhost:${actualPort}              ║`);
    console.log(`║  Agent Card: http://localhost:${actualPort}/.well-known/agent.json`);
    console.log('║  Skills:     Code Review, Architecture, Debugging║');
    console.log('║                                                  ║');
    console.log('║  Press Ctrl+C to stop                            ║');
    console.log('╚══════════════════════════════════════════════════╝');
    console.log('');
    console.log('Waiting for messages...');
  });

  // Graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n👋 Bob\'s Avatar shutting down...');
    server.close(() => process.exit(0));
  });
}

main().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
