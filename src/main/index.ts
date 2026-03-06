import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config();

import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';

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

// Handle chat messages from renderer (non-streaming)
ipcMain.handle('chat', async (_event, messages: ChatMessage[]) => {
  return chat(messages);
});

// Handle streaming chat messages
ipcMain.on('chat-stream', async (event, messages: ChatMessage[]) => {
  await chatStream(
    messages,
    (text) => event.sender.send('chat-stream-chunk', { type: 'text', content: text }),
    (error) => event.sender.send('chat-stream-chunk', { type: 'error', error }),
    () => event.sender.send('chat-stream-chunk', { type: 'done' })
  );
});

// Get configuration info
ipcMain.handle('get-config', () => {
  return {
    model: GATEWAY_TYPE === 'truefoundry' ? AZ_AI_MODEL : ANTHROPIC_MODEL,
    gatewayUrl: GATEWAY_URL,
    gatewayType: GATEWAY_TYPE,
  };
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  // Quit app when all windows are closed (including macOS)
  app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
