import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config();

import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { ToolDiscoveryService } from './tools/discovery';
import { McpTool, ToolUseBlock, ToolResultBlock } from '../shared/tool-types';

let mainWindow: BrowserWindow | null = null;

// Gateway configuration
// AZ_AI_GATEWAY (TrueFoundry) takes precedence over ANTHROPIC_BASE_URL
const TRUEFOUNDRY_GATEWAY = process.env.AZ_AI_GATEWAY;
const ANTHROPIC_GATEWAY = process.env.ANTHROPIC_BASE_URL;

// Determine which gateway to use
// If AZ_AI_GATEWAY is set, use TrueFoundry (OpenAI-compatible)
// Otherwise, use Anthropic gateway
const GATEWAY_TYPE: 'truefoundry' | 'anthropic' = TRUEFOUNDRY_GATEWAY ? 'truefoundry' : 'anthropic';
const GATEWAY_URL = TRUEFOUNDRY_GATEWAY || ANTHROPIC_GATEWAY;

// Model configuration
const ANTHROPIC_MODEL = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL || 'claude-sonnet-4-5-20250929';
const AZ_AI_MODEL = process.env.AZ_AI_MODEL || 'gpt-4o'; // TrueFoundry model

// API Keys
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_AUTH_TOKEN;
const TRUEFOUNDRY_API_KEY = process.env.AZ_AI_KEY || process.env.AI_GATEWAY_SECRET || process.env.ANTHROPIC_AUTH_TOKEN;

// Initialize clients
const anthropic = new Anthropic({
  apiKey: ANTHROPIC_API_KEY,
  baseURL: ANTHROPIC_GATEWAY,
});

const openai = new OpenAI({
  apiKey: TRUEFOUNDRY_API_KEY,
  baseURL: TRUEFOUNDRY_GATEWAY,
  defaultHeaders: {
    'X-TFY-METADATA': '{}',
    'X-TFY-LOGGING-CONFIG': '{"enabled": true}',
  },
});

// Initialize tool discovery service with dynamic discovery
const toolDiscovery = new ToolDiscoveryService(
  GATEWAY_TYPE,
  GATEWAY_URL,
  GATEWAY_TYPE === 'truefoundry' ? TRUEFOUNDRY_API_KEY : ANTHROPIC_API_KEY
);

// Message type for chat
interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

// Unified chat function
async function chat(messages: ChatMessage[]): Promise<{ success: boolean; content?: string; error?: string }> {
  try {
    if (GATEWAY_TYPE === 'truefoundry') {
      // Use OpenAI-compatible API for TrueFoundry
      const response = await openai.chat.completions.create({
        model: AZ_AI_MODEL,
        messages: messages,
        max_tokens: 4096,
      });

      const content = response.choices[0]?.message?.content;
      if (content) {
        return { success: true, content };
      }
      return { success: false, error: 'No content in response' };
    } else {
      // Use Anthropic API
      const anthropicMessages = messages
        .filter(m => m.role !== 'system')
        .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

      const systemMessage = messages.find(m => m.role === 'system')?.content;

      const response = await anthropic.messages.create({
        model: ANTHROPIC_MODEL,
        max_tokens: 4096,
        messages: anthropicMessages,
        ...(systemMessage && { system: systemMessage }),
      });

      const content = response.content[0];
      if (content.type === 'text') {
        return { success: true, content: content.text };
      }
      return { success: false, error: 'Unexpected response type' };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return { success: false, error: message };
  }
}

// Unified streaming chat function
async function chatStream(
  messages: ChatMessage[],
  onText: (text: string) => void,
  onError: (error: string) => void,
  onDone: () => void
): Promise<void> {
  try {
    if (GATEWAY_TYPE === 'truefoundry') {
      // Use OpenAI-compatible streaming for TrueFoundry
      const stream = await openai.chat.completions.create({
        model: AZ_AI_MODEL,
        messages: messages,
        max_tokens: 4096,
        stream: true,
      });

      for await (const chunk of stream) {
        const content = chunk.choices[0]?.delta?.content;
        if (content) {
          onText(content);
        }
      }
      onDone();
    } else {
      // Use Anthropic streaming
      const anthropicMessages = messages
        .filter(m => m.role !== 'system')
        .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

      const systemMessage = messages.find(m => m.role === 'system')?.content;

      const stream = anthropic.messages.stream({
        model: ANTHROPIC_MODEL,
        max_tokens: 4096,
        messages: anthropicMessages,
        ...(systemMessage && { system: systemMessage }),
      });

      stream.on('text', onText);
      stream.on('error', (error) => onError(error.message));
      stream.on('end', onDone);

      await stream.finalMessage();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    onError(message);
  }
}

/**
 * Unified streaming chat function with tool support.
 *
 * With TrueFoundry gateway, tools are passed in the request and the gateway
 * handles execution internally. Tool use blocks in the response are informational
 * showing what tools Claude invoked - no manual execution needed.
 *
 * For direct Anthropic gateway, standard tool calling pattern applies.
 */
async function chatStreamWithTools(
  messages: ChatMessage[],
  onText: (text: string) => void,
  onToolUse: (tool: ToolUseBlock) => void,
  onToolResult: (result: ToolResultBlock) => void,
  onError: (error: string) => void,
  onDone: () => void
): Promise<void> {
  try {
    // Discover available tools
    const tools = await toolDiscovery.discoverTools();

    if (tools.length === 0) {
      console.log('No tools discovered, falling back to standard chat');
      return chatStream(messages, onText, onError, onDone);
    }

    console.log(`Streaming chat with ${tools.length} MCP tools available`);

    if (GATEWAY_TYPE === 'truefoundry') {
      // OpenAI-compatible API with tool support
      // TrueFoundry gateway handles MCP tool execution automatically
      const openaiMessages = messages.map(m => ({
        role: m.role,
        content: m.content,
      }));

      const response = await openai.chat.completions.create({
        model: AZ_AI_MODEL,
        messages: openaiMessages as any,
        tools: tools.map(t => ({
          type: 'function' as const,
          function: {
            name: t.name,
            description: t.description,
            parameters: t.input_schema,
          },
        })),
        max_tokens: 4096,
        stream: true,
      });

      for await (const chunk of response) {
        const delta = chunk.choices[0]?.delta;

        // Stream text content
        if (delta?.content) {
          onText(delta.content);
        }

        // Report tool usage (gateway handles execution internally)
        if (delta?.tool_calls) {
          for (const toolCall of delta.tool_calls) {
            if (toolCall.function?.name) {
              try {
                const toolUse: ToolUseBlock = {
                  type: 'tool_use',
                  id: toolCall.id || 'unknown',
                  name: toolCall.function.name,
                  input: toolCall.function.arguments ? JSON.parse(toolCall.function.arguments) : {},
                };
                onToolUse(toolUse);
                console.log(`Tool used: ${toolUse.name}`, toolUse.input);

                // Simulate tool completion for UI feedback
                // (TrueFoundry gateway executes tools internally, so we infer success)
                const result: ToolResultBlock = {
                  type: 'tool_result',
                  tool_use_id: toolUse.id,
                  content: 'Tool executed by gateway (result incorporated in response)',
                  is_error: false,
                };
                onToolResult(result);
              } catch (e) {
                console.error('Failed to parse tool call:', e);
              }
            }
          }
        }

        // Check for completion
        if (chunk.choices[0]?.finish_reason === 'stop' || chunk.choices[0]?.finish_reason === 'length') {
          break;
        }
      }

      onDone();

    } else {
      // Direct Anthropic API (no gateway mediation)
      // Falls back to standard streaming without tool execution
      console.log('Tool calling not implemented for direct Anthropic gateway');
      return chatStream(messages, onText, onError, onDone);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('Chat stream error:', message);
    onError(message);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#12111C',
    icon: path.join(__dirname, '../../assets/icon.png'),
  });

  // Load the app
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
    // Uncomment to auto-open dev tools:
    // mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function setupIpcHandlers() {
  // Handle chat messages from renderer (non-streaming)
  ipcMain.handle('chat', async (_event, messages: ChatMessage[]) => {
    return chat(messages);
  });

  // Handle streaming chat messages with tool support
  ipcMain.on('chat-stream', async (event, messages: ChatMessage[]) => {
    await chatStreamWithTools(
      messages,
      (text) => event.sender.send('chat-stream-chunk', { type: 'text', content: text }),
      (tool) => event.sender.send('chat-stream-chunk', {
        type: 'tool_use',
        tool: { id: tool.id, name: tool.name, input: tool.input, status: 'executing' }
      }),
      (result) => event.sender.send('chat-stream-chunk', { type: 'tool_result', tool_result: result }),
      (error) => event.sender.send('chat-stream-chunk', { type: 'error', error }),
      () => event.sender.send('chat-stream-chunk', { type: 'done' })
    );
  });

  // Discover available tools
  ipcMain.handle('discover-tools', async () => {
    return toolDiscovery.discoverTools();
  });

  // Refresh tool cache
  ipcMain.handle('refresh-tools', async () => {
    toolDiscovery.clearCache();
    return toolDiscovery.discoverTools();
  });

  // Get configuration info
  ipcMain.handle('get-config', () => {
    return {
      model: GATEWAY_TYPE === 'truefoundry' ? AZ_AI_MODEL : ANTHROPIC_MODEL,
      gatewayUrl: GATEWAY_URL,
      gatewayType: GATEWAY_TYPE,
    };
  });
}

app.whenReady().then(() => {
  setupIpcHandlers();
  createWindow();
});

app.on('window-all-closed', () => {
  // Quit app when all windows are closed (including macOS)
  app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
