import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import Anthropic from '@anthropic-ai/sdk';

let mainWindow: BrowserWindow | null = null;

// Gateway configuration
// AZ_AI_GATEWAY takes precedence, falls back to ANTHROPIC_BASE_URL
const GATEWAY_URL = process.env.AZ_AI_GATEWAY || process.env.ANTHROPIC_BASE_URL;

// Initialize Anthropic client
const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_AUTH_TOKEN,
  baseURL: GATEWAY_URL,
});

const MODEL = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL || 'claude-sonnet-4-5-20250929';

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
    backgroundColor: '#1a1520',
    icon: path.join(__dirname, '../../assets/icon.png'),
  });

  // Load the app
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Handle chat messages from renderer
ipcMain.handle('chat', async (_event, messages: Array<{ role: 'user' | 'assistant'; content: string }>) => {
  try {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 4096,
      messages: messages,
    });

    const content = response.content[0];
    if (content.type === 'text') {
      return { success: true, content: content.text };
    }
    return { success: false, error: 'Unexpected response type' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return { success: false, error: message };
  }
});

// Handle streaming chat messages
ipcMain.on('chat-stream', async (event, messages: Array<{ role: 'user' | 'assistant'; content: string }>) => {
  try {
    const stream = anthropic.messages.stream({
      model: MODEL,
      max_tokens: 4096,
      messages: messages,
    });

    stream.on('text', (text) => {
      event.sender.send('chat-stream-chunk', { type: 'text', content: text });
    });

    stream.on('error', (error) => {
      event.sender.send('chat-stream-chunk', { type: 'error', error: error.message });
    });

    stream.on('end', () => {
      event.sender.send('chat-stream-chunk', { type: 'done' });
    });

    await stream.finalMessage();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    event.sender.send('chat-stream-chunk', { type: 'error', error: message });
  }
});

// Get configuration info
ipcMain.handle('get-config', () => {
  return {
    model: MODEL,
    gatewayUrl: GATEWAY_URL,
    gatewaySource: process.env.AZ_AI_GATEWAY ? 'AZ_AI_GATEWAY' : 'ANTHROPIC_BASE_URL',
  };
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
