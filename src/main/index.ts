import dotenv from 'dotenv';
import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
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

/**
 * Load persistent memory from ~/.az-avatar/memory.md
 * This file contains context from previous sessions (decisions, known issues, etc.)
 */
function loadMemory(): string {
  try {
    const memoryPath = path.join(os.homedir(), '.az-avatar', 'memory.md');
    if (fs.existsSync(memoryPath)) {
      const memory = fs.readFileSync(memoryPath, 'utf-8');
      console.log('Loaded memory from', memoryPath);
      return memory;
    }
  } catch (error) {
    console.warn('Could not load memory file:', error);
  }
  return '';
}

/**
 * Execute a tool - either locally or via MCP gateway
 * Local tools (filesystem, CLI) are executed via local MCP server in-process
 * Remote MCP tools are executed via the TrueFoundry gateway
 */
async function executeTool(toolName: string, toolArgs: Record<string, unknown>): Promise<any> {
  console.log(`Executing tool: ${toolName}`, toolArgs);

  try {
    // Get local MCP server from discovery service
    const localMcpServer = toolDiscovery.getLocalMcpServer();
    const localTools = await localMcpServer.listTools();
    const isLocalTool = localTools.some(t => t.name === toolName);

    if (isLocalTool) {
      console.log(`→ Executing as local MCP tool`);
      const result = await localMcpServer.callTool(toolName, toolArgs);
      return result;
    }

    // Execute via remote MCP gateway
    console.log(`→ Executing via remote MCP gateway`);
    return await executeMcpTool(toolName, toolArgs);
  } catch (error) {
    console.error(`Tool execution error for ${toolName}:`, error);
    throw error;
  }
}

/**
 * Execute a tool via the TrueFoundry MCP gateway
 * Requires MCP session from the tool discovery service
 */
async function executeMcpTool(toolName: string, toolArgs: Record<string, unknown>): Promise<any> {
  const mcpEndpoint = `${TRUEFOUNDRY_GATEWAY}/mcp/fetch/server`;

  // Get the MCP session ID from the discovery service
  const sessionId = toolDiscovery.getSessionId();
  if (!sessionId) {
    throw new Error('No MCP session ID available. Tool discovery may have failed.');
  }

  const requestBody = {
    jsonrpc: '2.0',
    id: Date.now(),
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: toolArgs,
    },
  };

  console.log('MCP request:', JSON.stringify(requestBody, null, 2));

  const response = await fetch(mcpEndpoint, {
    method: 'POST',
    headers: {
      'Authorization': `JWT ${TRUEFOUNDRY_API_KEY}`,
      'Content-Type': 'application/json',
      'X-TFY-METADATA': '{}',
      'Mcp-Session-Id': sessionId,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error('MCP tool execution failed:', response.status, errorText);
    throw new Error(`MCP tool execution failed: ${response.status} ${response.statusText} - ${errorText}`);
  }

  const contentType = response.headers.get('content-type');
  const text = await response.text();

  console.log('MCP response:', text.substring(0, 500));

  let data;
  if (contentType?.includes('text/event-stream')) {
    // Parse SSE format
    const dataMatch = text.match(/^data: (.+)$/m);
    if (dataMatch && dataMatch[1]) {
      data = JSON.parse(dataMatch[1]);
    } else {
      throw new Error('Could not parse SSE response');
    }
  } else {
    data = JSON.parse(text);
  }

  console.log('Parsed MCP result:', JSON.stringify(data, null, 2).substring(0, 500));

  // MCP protocol response format: { jsonrpc: "2.0", result: { content: [...] } }
  if (data.result) {
    return data.result;
  }

  return data;
}

// Image attachment type
interface ImageAttachment {
  id: string;
  dataUrl: string;
  mimeType: string;
  name?: string;
}

// Message type for chat
interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  images?: ImageAttachment[];
}

/**
 * Convert a ChatMessage to OpenAI API format.
 * If the message has images, uses the multimodal content array format.
 */
function toOpenAIMessage(m: ChatMessage): any {
  if (m.images && m.images.length > 0 && m.role === 'user') {
    const contentParts: any[] = [];
    // Add images first
    for (const img of m.images) {
      contentParts.push({
        type: 'image_url',
        image_url: { url: img.dataUrl },
      });
    }
    // Add text
    if (m.content) {
      contentParts.push({ type: 'text', text: m.content });
    }
    return { role: m.role, content: contentParts };
  }
  return { role: m.role, content: m.content };
}

// === Conversation size management ===
// These constants control how much history we send to the LLM and keep on disk.

/** Max number of user/assistant messages to send to the LLM (not counting system prompt) */
const MAX_MESSAGES_TO_LLM = 40;

/** Max character length for a single tool result before truncation */
const MAX_TOOL_RESULT_LENGTH = 30000;

/** Max number of messages to persist to disk */
const MAX_PERSISTED_MESSAGES = 50;

/**
 * Estimate rough size of a message in characters (proxy for tokens).
 * Images are counted as a fixed size since they get processed differently.
 */
function estimateMessageSize(msg: any): number {
  if (typeof msg.content === 'string') {
    return msg.content.length;
  }
  if (Array.isArray(msg.content)) {
    let size = 0;
    for (const part of msg.content) {
      if (part.type === 'text') size += (part.text || '').length;
      else if (part.type === 'image_url') size += 1000; // fixed estimate for images
    }
    return size;
  }
  return JSON.stringify(msg).length;
}

/**
 * Trim conversation messages to fit within limits before sending to LLM.
 * Keeps system message(s) at the front, then the most recent messages.
 * Also strips images from older messages to reduce payload size.
 */
function trimConversationForLLM(messages: any[]): any[] {
  // Separate system messages from the rest
  const systemMessages = messages.filter(m => m.role === 'system');
  const nonSystemMessages = messages.filter(m => m.role !== 'system');

  if (nonSystemMessages.length <= MAX_MESSAGES_TO_LLM) {
    return messages;
  }

  console.log(`Trimming conversation from ${nonSystemMessages.length} to ${MAX_MESSAGES_TO_LLM} messages for LLM`);

  // Keep the most recent messages, but we need to be careful with tool call/result pairs.
  // We trim from the front, keeping the tail.
  let trimmed = nonSystemMessages.slice(-MAX_MESSAGES_TO_LLM);

  // Ensure we don't start with a 'tool' message (orphaned tool result without its assistant+tool_calls)
  while (trimmed.length > 0 && trimmed[0].role === 'tool') {
    trimmed = trimmed.slice(1);
  }

  // Strip images from all but the last 6 messages to reduce payload
  const imageKeepThreshold = trimmed.length - 6;
  trimmed = trimmed.map((msg, idx) => {
    if (idx < imageKeepThreshold && Array.isArray(msg.content)) {
      const filtered = msg.content.filter((part: any) => part.type !== 'image_url');
      if (filtered.length === 0) {
        return { ...msg, content: '[image content removed to save context space]' };
      }
      return { ...msg, content: filtered };
    }
    return msg;
  });

  return [...systemMessages, ...trimmed];
}

/**
 * Truncate a tool result string if it exceeds the maximum length.
 */
function truncateToolResult(result: string): string {
  if (result.length <= MAX_TOOL_RESULT_LENGTH) return result;
  const truncated = result.substring(0, MAX_TOOL_RESULT_LENGTH);
  return truncated + `\n\n... [truncated: ${result.length - MAX_TOOL_RESULT_LENGTH} characters omitted]`;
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
    // Load persistent memory for context
    const memory = loadMemory();
    const memoryBlock = memory ? `\n\nHere is your persistent memory from previous sessions:\n\n${memory}` : '';

    // Add system message to disable built-in tool use
    const messagesWithSystem = [
      {
        role: 'system' as const,
        content: `You are a helpful AI assistant. Do not use any built-in tools, fetch capabilities, or web search. Only provide direct text responses based on your training data.${memoryBlock}`,
      },
      ...messages.filter(m => m.role !== 'system').map(toOpenAIMessage),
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
 * Implements an agentic loop:
 * 1. Send messages to LLM with available tools
 * 2. If LLM calls tools, execute them via MCP gateway
 * 3. Send tool results back to LLM
 * 4. Continue until LLM returns a final response (stop reason)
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

    console.log(`\n=== Starting agentic chat with ${tools.length} MCP tools ===`);
    console.log('Tools:', tools.map(t => t.name).join(', '));

    // Build system message informing the LLM about available tools
    const toolsList = tools.map(t => `- ${t.name}: ${t.description}`).join('\n');
    const memory = loadMemory();
    const memoryBlock = memory ? `\n\nHere is your persistent memory from previous sessions. Use this to maintain continuity:\n\n${memory}` : '';
    const systemMessage = {
      role: 'system' as const,
      content: `You are a helpful AI assistant with access to the following tools:

${toolsList}

You can use these tools to help users accomplish their tasks. When a user asks what tools you have or what you can do, refer to this list. Use tools proactively when they would help accomplish the user's request.

When making function calls using tools that accept array or object parameters ensure those are structured using JSON. For example:
{"parameter": [{"color": "orange", "options": {"option_key_1": true, "option_key_2": "value"}}, {"color": "purple", "options": {"option_key_1": true, "option_key_2": "value"}}]}

Answer the user's request using the relevant tool(s), if they are available. Check that all the required parameters for each tool call are provided or can reasonably be inferred from context. IF there are no relevant tools or there are missing values for required parameters, ask the user to supply these values; otherwise proceed with the tool calls. If the user provides a specific value for a parameter (for example provided in quotes), make sure to use that value EXACTLY. DO NOT make up values for or ask about optional parameters.

If you intend to call multiple tools and there are no dependencies between the calls, make all of the independent calls in the same response, otherwise you MUST wait for previous calls to finish first to determine the dependent values (do NOT use placeholders or guess missing parameters).${memoryBlock}`,
    };

    // Initialize conversation history for the agentic loop
    const conversationMessages: any[] = [
      systemMessage,
      ...messages.map(toOpenAIMessage)
    ];

    const toolDefinitions = tools.map(t => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
      },
    }));

    // Agentic loop: continue until we get a final response
    let maxIterations = 100; // Safety limit to prevent infinite loops
    let iteration = 0;

    while (iteration < maxIterations) {
      iteration++;
      console.log(`\n--- Iteration ${iteration} ---`);

      // Trim conversation to prevent context overflow
      const trimmedMessages = trimConversationForLLM(conversationMessages);

      const response = await openai.chat.completions.create({
        model: AZ_AI_MODEL,
        messages: trimmedMessages,
        tools: toolDefinitions,
        tool_choice: 'auto',
        max_tokens: 4096,
        stream: true,
      });

      console.log('Streaming response...');

      let assistantMessage = '';
      const toolCallsMap = new Map<string, { name: string; arguments: string; id: string }>();

      // Process the streaming response
      for await (const chunk of response) {
        const choice = chunk.choices[0];
        const delta = choice?.delta;

        // Accumulate assistant text
        if (delta?.content) {
          assistantMessage += delta.content;
          onText(delta.content);
        }

        // Accumulate tool calls
        if (delta?.tool_calls) {
          for (const toolCall of delta.tool_calls) {
            // IMPORTANT: Use index as the key, not id
            // OpenAI streaming sends index consistently across chunks for the same tool call
            const index = toolCall.index !== undefined ? toolCall.index : 0;
            const key = index.toString();

            if (!toolCallsMap.has(key)) {
              toolCallsMap.set(key, { name: '', arguments: '', id: toolCall.id || 'unknown' });
              console.log(`  New tool call started: index=${index}, id=${toolCall.id}`);
            }

            const accumulated = toolCallsMap.get(key)!;

            // Store the id from the first chunk that has it
            if (toolCall.id && !accumulated.id) {
              accumulated.id = toolCall.id;
            }

            if (toolCall.function?.name) {
              accumulated.name = toolCall.function.name;
              console.log(`  Tool name set: ${toolCall.function.name}`);
            }
            if (toolCall.function?.arguments) {
              accumulated.arguments += toolCall.function.arguments;
              console.log(`  Arguments chunk: ${toolCall.function.arguments.substring(0, 50)}...`);
            }
          }
        }

        // Check for completion
        const finishReason = choice?.finish_reason;
        if (finishReason) {
          console.log(`Finished with reason: ${finishReason}`);

          // If we got tool calls, execute them and continue
          if (finishReason === 'tool_calls' && toolCallsMap.size > 0) {
            console.log(`Executing ${toolCallsMap.size} tool(s)...`);

            // Add assistant message with tool calls to history
            const toolCalls: any[] = [];
            for (const [_, toolData] of toolCallsMap.entries()) {
              toolCalls.push({
                id: toolData.id,
                type: 'function',
                function: {
                  name: toolData.name,
                  arguments: toolData.arguments,
                },
              });
            }

            conversationMessages.push({
              role: 'assistant',
              content: assistantMessage || null,
              tool_calls: toolCalls,
            });

            // Execute each tool and collect results
            for (const [_, toolData] of toolCallsMap.entries()) {
              try {
                console.log(`\n=== Executing tool ${toolData.id} ===`);
                console.log(`Tool name: "${toolData.name}"`);
                console.log(`Tool arguments string: ${toolData.arguments}`);

                const toolArgs = toolData.arguments ? JSON.parse(toolData.arguments) : {};
                console.log(`Parsed arguments:`, toolArgs);

                // Notify UI
                const toolUse: ToolUseBlock = {
                  type: 'tool_use',
                  id: toolData.id,
                  name: toolData.name,
                  input: toolArgs,
                };
                onToolUse(toolUse);

                // Execute the tool (local or MCP)
                const result = await executeTool(toolData.name, toolArgs);

                // Check if result contains image(s) (e.g., screenshot)
                const hasSingleImage = result && typeof result === 'object' && result.__image && result.imageDataUrl;
                const hasMultipleImages = result && typeof result === 'object' && result.__images && result.imageDataUrls;
                const hasImage = hasSingleImage || hasMultipleImages;

                // Format result as string for UI display, truncate if too large
                const rawResultText = hasImage
                  ? result.text || 'Image captured.'
                  : (typeof result === 'string' ? result : JSON.stringify(result));
                const resultText = truncateToolResult(rawResultText);

                console.log(`Result: ${resultText.substring(0, 200)}...`);

                // Notify UI
                const toolResultBlock: ToolResultBlock = {
                  type: 'tool_result',
                  tool_use_id: toolData.id,
                  content: resultText,
                  is_error: false,
                };
                onToolResult(toolResultBlock);

                // Add tool result to conversation
                // For image results, use multimodal content array so the LLM can "see" the image(s)
                if (hasMultipleImages) {
                  const contentParts: any[] = [];
                  for (const imageUrl of result.imageDataUrls) {
                    contentParts.push({ type: 'image_url', image_url: { url: imageUrl, detail: 'high' } });
                  }
                  contentParts.push({ type: 'text', text: resultText });
                  conversationMessages.push({
                    role: 'tool',
                    tool_call_id: toolData.id,
                    content: contentParts,
                  });
                } else if (hasSingleImage) {
                  conversationMessages.push({
                    role: 'tool',
                    tool_call_id: toolData.id,
                    content: [
                      { type: 'image_url', image_url: { url: result.imageDataUrl, detail: 'high' } },
                      { type: 'text', text: resultText },
                    ],
                  });
                } else {
                  conversationMessages.push({
                    role: 'tool',
                    tool_call_id: toolData.id,
                    content: resultText,
                  });
                }

              } catch (error) {
                console.error(`Tool execution failed:`, error);
                const errorMsg = error instanceof Error ? error.message : String(error);

                // Notify UI of error
                const toolResultBlock: ToolResultBlock = {
                  type: 'tool_result',
                  tool_use_id: toolData.id,
                  content: `Error executing tool: ${errorMsg}`,
                  is_error: true,
                };
                onToolResult(toolResultBlock);

                // Add error to conversation
                conversationMessages.push({
                  role: 'tool',
                  tool_call_id: toolData.id,
                  content: `Error: ${errorMsg}`,
                });
              }
            }

            // Continue the loop to get the next response
            break;
          }

          // If we got a stop or length, we're done
          if (finishReason === 'stop' || finishReason === 'length') {
            console.log('=== Agentic chat completed ===\n');
            onDone();
            return;
          }

          break;
        }
      }
    }

    // If we hit max iterations, warn and complete
    console.warn(`Max iterations (${maxIterations}) reached`);
    onText('\n\n_[Max tool execution iterations reached]_');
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

  // Set main window reference for local MCP server (editor operations)
  toolDiscovery.setMainWindow(mainWindow);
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

  // Fetch MCP marketplace servers from the official registry
  ipcMain.handle('fetch-marketplace', async (_event, cursor?: string, search?: string) => {
    try {
      let url = 'https://registry.modelcontextprotocol.io/v0/servers';
      const params: string[] = [];
      if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
      if (search) params.push(`q=${encodeURIComponent(search)}`);
      if (params.length > 0) url += '?' + params.join('&');

      console.log(`Fetching MCP marketplace: ${url}`);
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Registry API returned ${response.status}`);
      }
      const data = await response.json();
      return { success: true, data };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Marketplace fetch error:', message);
      return { success: false, error: message };
    }
  });

  // Conversation persistence (short-term memory)
  const conversationPath = path.join(os.homedir(), '.az-avatar', 'conversation-history.json');

  ipcMain.handle('save-conversation', async (_event, data: { messages: any[]; timestamp: string }) => {
    try {
      const dir = path.dirname(conversationPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      // Limit the number of messages persisted to disk
      let messagesToSave = data.messages;
      if (messagesToSave.length > MAX_PERSISTED_MESSAGES) {
        console.log(`Trimming persisted conversation from ${messagesToSave.length} to ${MAX_PERSISTED_MESSAGES} messages`);
        messagesToSave = messagesToSave.slice(-MAX_PERSISTED_MESSAGES);
      }

      // Strip base64 images from older messages to reduce file size
      // Keep images only in the last 10 messages
      const imageKeepThreshold = messagesToSave.length - 10;
      messagesToSave = messagesToSave.map((msg: any, idx: number) => {
        if (idx < imageKeepThreshold && msg.images && msg.images.length > 0) {
          return {
            ...msg,
            images: msg.images.map((img: any) => ({
              ...img,
              dataUrl: '[image data stripped to save space]',
            })),
          };
        }
        return msg;
      });

      const dataToSave = { messages: messagesToSave, timestamp: data.timestamp };
      fs.writeFileSync(conversationPath, JSON.stringify(dataToSave, null, 2), 'utf-8');
      return { success: true };
    } catch (error) {
      console.error('Failed to save conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('load-conversation', async () => {
    try {
      if (fs.existsSync(conversationPath)) {
        const raw = fs.readFileSync(conversationPath, 'utf-8');
        const data = JSON.parse(raw);
        return { success: true, data };
      }
      return { success: true, data: null };
    } catch (error) {
      console.error('Failed to load conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('clear-conversation', async () => {
    try {
      if (fs.existsSync(conversationPath)) {
        fs.unlinkSync(conversationPath);
      }
      return { success: true };
    } catch (error) {
      console.error('Failed to clear conversation:', error);
      return { success: false, error: String(error) };
    }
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
