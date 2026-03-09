import dotenv from 'dotenv';
import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import OpenAI from 'openai';
import { ToolDiscoveryService } from './tools/discovery';
import { McpTool, ToolUseBlock, ToolResultBlock } from '../shared/tool-types';

// Load environment variables from .env file
dotenv.config();

let mainWindow: BrowserWindow | null = null;

// Gateway configuration - TrueFoundry only
const TRUEFOUNDRY_GATEWAY = process.env.AZ_AI_GATEWAY;
const AZ_AI_MODEL = process.env.AZ_AI_MODEL || 'gpt-4o';
const TRUEFOUNDRY_API_KEY = process.env.AZ_AI_KEY || process.env.AI_GATEWAY_SECRET;

// Check env vars but don't quit yet (app not ready)
if (!TRUEFOUNDRY_GATEWAY || !TRUEFOUNDRY_API_KEY) {
  console.error('Error: AZ_AI_GATEWAY and AZ_AI_KEY must be set in .env file');
  console.error('Please create a .env file based on .env.example');
  // Exit without calling app.quit() since app isn't ready yet
  process.exit(1);
}

// Initialize OpenAI client for TrueFoundry gateway
const openai = new OpenAI({
  apiKey: TRUEFOUNDRY_API_KEY,
  baseURL: TRUEFOUNDRY_GATEWAY,
  defaultHeaders: {
    'X-TFY-METADATA': '{}',
    'X-TFY-LOGGING-CONFIG': '{"enabled": true}',
  },
});

// Initialize tool discovery service (values guaranteed to exist by check above)
const toolDiscovery = new ToolDiscoveryService(TRUEFOUNDRY_GATEWAY!, TRUEFOUNDRY_API_KEY!);

// Message type for chat
interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

// Chat function using TrueFoundry gateway
async function chat(messages: ChatMessage[]): Promise<{ success: boolean; content?: string; error?: string }> {
  try {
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
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return { success: false, error: message };
  }
}

// Streaming chat function using TrueFoundry gateway
async function chatStream(
  messages: ChatMessage[],
  onText: (text: string) => void,
  onError: (error: string) => void,
  onDone: () => void
): Promise<void> {
  try {
    // Add system message to disable built-in tool use
    const messagesWithSystem = [
      {
        role: 'system' as const,
        content: 'You are a helpful AI assistant. Do not use any built-in tools, fetch capabilities, or web search. Only provide direct text responses based on your training data.',
      },
      ...messages.filter(m => m.role !== 'system'),
    ];

    const stream = await openai.chat.completions.create({
      model: AZ_AI_MODEL,
      messages: messagesWithSystem,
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

    // Build system message informing the LLM about available tools
    const toolsList = tools.map(t => `- ${t.name}: ${t.description}`).join('\n');
    const systemMessage = {
      role: 'system' as const,
      content: `You are a helpful AI assistant with access to the following tools:

${toolsList}

You can use these tools to help users accomplish their tasks. When a user asks what tools you have or what you can do, refer to this list. Use tools proactively when they would help accomplish the user's request.`,
    };

    // TrueFoundry gateway handles MCP tool execution automatically
    const openaiMessages = [
      systemMessage,
      ...messages.map(m => ({
        role: m.role,
        content: m.content,
      }))
    ];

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
      tool_choice: 'auto', // Let Claude decide when to use tools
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
      model: AZ_AI_MODEL,
      gatewayUrl: TRUEFOUNDRY_GATEWAY,
      gatewayType: 'truefoundry',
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
