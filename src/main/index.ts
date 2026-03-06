import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config();

import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { ToolDiscoveryService } from './tools/discovery';
import { ToolExecutor } from './tools/executor';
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
  apiKey: 'dummy', // Required by SDK but overridden by Authorization header
  baseURL: TRUEFOUNDRY_GATEWAY,
  defaultHeaders: {
    'Authorization': `JWT ${TRUEFOUNDRY_API_KEY}`,
    'X-TFY-METADATA': '{}',
    'X-TFY-LOGGING-CONFIG': '{"enabled": true}',
  },
});

// Initialize tool services
const toolDiscovery = new ToolDiscoveryService(
  GATEWAY_TYPE,
  GATEWAY_URL,
  GATEWAY_TYPE === 'truefoundry' ? TRUEFOUNDRY_API_KEY : ANTHROPIC_API_KEY
);

const toolExecutor = new ToolExecutor(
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

// Unified streaming chat function with tool support
async function chatStreamWithTools(
  messages: ChatMessage[],
  onText: (text: string) => void,
  onToolUse: (tool: ToolUseBlock) => void,
  onToolResult: (result: ToolResultBlock) => void,
  onError: (error: string) => void,
  onDone: () => void
): Promise<void> {
  const maxIterations = 10;
  let iteration = 0;

  try {
    // Discover available tools
    const tools = await toolDiscovery.discoverTools();

    if (tools.length === 0) {
      console.log('No tools discovered, falling back to standard chat');
      return chatStream(messages, onText, onError, onDone);
    }

    console.log(`Using ${tools.length} tools for agentic chat`);
    let conversationMessages = [...messages];

    while (iteration < maxIterations) {
      iteration++;
      let hasToolCalls = false;

      if (GATEWAY_TYPE === 'truefoundry') {
        // OpenAI-compatible tool calling for TrueFoundry
        const openaiMessages = conversationMessages.map(m => ({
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

        let currentToolCall: any = null;
        let accumulatedContent = '';

        for await (const chunk of response) {
          const delta = chunk.choices[0]?.delta;

          if (delta?.content) {
            const content = delta.content;
            accumulatedContent += content;
            onText(content);
          }

          if (delta?.tool_calls) {
            hasToolCalls = true;
            for (const toolCallDelta of delta.tool_calls) {
              if (toolCallDelta.index !== undefined) {
                if (!currentToolCall || currentToolCall.index !== toolCallDelta.index) {
                  currentToolCall = {
                    index: toolCallDelta.index,
                    id: toolCallDelta.id || '',
                    function: {
                      name: toolCallDelta.function?.name || '',
                      arguments: toolCallDelta.function?.arguments || '',
                    },
                  };
                } else {
                  currentToolCall.function.arguments += toolCallDelta.function?.arguments || '';
                }
              }
            }
          }
        }

        // Process accumulated tool calls
        if (hasToolCalls && currentToolCall) {
          const toolUse: ToolUseBlock = {
            type: 'tool_use',
            id: currentToolCall.id,
            name: currentToolCall.function.name,
            input: JSON.parse(currentToolCall.function.arguments),
          };

          onToolUse(toolUse);

          // Execute tool
          const result = await toolExecutor.executeToolViaGateway(
            toolUse.name,
            toolUse.input,
            toolUse.id
          );

          onToolResult(result);

          // Add to conversation history
          conversationMessages.push({
            role: 'assistant',
            content: accumulatedContent,
          });
          conversationMessages.push({
            role: 'user',
            content: `Tool "${toolUse.name}" result: ${JSON.stringify(result.content)}`,
          });
        } else {
          // No tool calls, we're done
          break;
        }

      } else {
        // Anthropic tool calling
        const anthropicMessages = conversationMessages
          .filter(m => m.role !== 'system')
          .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

        const systemMessage = conversationMessages.find(m => m.role === 'system')?.content;

        const stream = anthropic.messages.stream({
          model: ANTHROPIC_MODEL,
          max_tokens: 4096,
          messages: anthropicMessages,
          tools: tools.map(t => ({
            name: t.name,
            description: t.description,
            input_schema: t.input_schema,
          })),
          ...(systemMessage && { system: systemMessage }),
        });

        let toolUsed = false;
        const toolBlocks: ToolUseBlock[] = [];

        stream.on('text', (text) => {
          onText(text);
        });

        stream.on('contentBlock', (block: any) => {
          if (block.type === 'tool_use') {
            toolUsed = true;
            hasToolCalls = true;
            const toolUse: ToolUseBlock = {
              type: 'tool_use',
              id: block.id,
              name: block.name,
              input: block.input,
            };
            toolBlocks.push(toolUse);
            onToolUse(toolUse);
          }
        });

        const finalMessage = await stream.finalMessage();

        // Execute tools and add results to conversation
        if (toolUsed && toolBlocks.length > 0) {
          const toolResults: ToolResultBlock[] = [];

          for (const toolUse of toolBlocks) {
            const result = await toolExecutor.executeToolViaGateway(
              toolUse.name,
              toolUse.input,
              toolUse.id
            );
            toolResults.push(result);
            onToolResult(result);
          }

          // Add assistant message with tool uses
          conversationMessages.push({
            role: 'assistant',
            content: finalMessage.content.map((c: any) =>
              c.type === 'text' ? c.text : c
            ).join(''),
          });

          // Add user message with tool results
          conversationMessages.push({
            role: 'user',
            content: toolResults.map(r =>
              `Tool "${toolBlocks.find(t => t.id === r.tool_use_id)?.name}" result: ${JSON.stringify(r.content)}`
            ).join('\n'),
          });
        } else {
          // No tool calls, we're done
          break;
        }
      }

      // If no tool calls were made, exit the loop
      if (!hasToolCalls) {
        break;
      }
    }

    onDone();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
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
