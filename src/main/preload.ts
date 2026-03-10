import { contextBridge, ipcRenderer } from 'electron';
import { McpTool, StreamChunk as SharedStreamChunk, ToolExecutionStatus } from '../shared/tool-types';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type StreamChunk = SharedStreamChunk;

export interface Config {
  model: string;
  baseUrl: string;
}

contextBridge.exposeInMainWorld('api', {
  // Non-streaming chat
  chat: (messages: ChatMessage[]): Promise<{ success: boolean; content?: string; error?: string }> => {
    return ipcRenderer.invoke('chat', messages);
  },

  // Streaming chat
  chatStream: (messages: ChatMessage[]) => {
    ipcRenderer.send('chat-stream', messages);
  },

  onStreamChunk: (callback: (chunk: StreamChunk) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, chunk: StreamChunk) => callback(chunk);
    ipcRenderer.on('chat-stream-chunk', handler);
    return () => ipcRenderer.removeListener('chat-stream-chunk', handler);
  },

  // Get configuration
  getConfig: (): Promise<Config> => {
    return ipcRenderer.invoke('get-config');
  },

  // Tool discovery
  discoverTools: (): Promise<McpTool[]> => {
    return ipcRenderer.invoke('discover-tools');
  },

  refreshTools: (): Promise<McpTool[]> => {
    return ipcRenderer.invoke('refresh-tools');
  },

  // MCP Marketplace
  fetchMarketplace: (cursor?: string, search?: string): Promise<{ success: boolean; data?: any; error?: string }> => {
    return ipcRenderer.invoke('fetch-marketplace', cursor, search);
  },

  // Editor operations
  onEditorSetContent: (callback: (data: { content: string; title: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { content: string; title: string }) => callback(data);
    ipcRenderer.on('editor-set-content', handler);
    return () => ipcRenderer.removeListener('editor-set-content', handler);
  },

  onEditorGetContent: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('editor-get-content', handler);
    return () => ipcRenderer.removeListener('editor-get-content', handler);
  },

  onEditorAppendContent: (callback: (data: { content: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { content: string }) => callback(data);
    ipcRenderer.on('editor-append-content', handler);
    return () => ipcRenderer.removeListener('editor-append-content', handler);
  },

  sendEditorContent: (content: string, title: string) => {
    ipcRenderer.send('editor-content-response', { content, title });
  },

  // Conversation persistence (short-term memory)
  saveConversation: (data: { messages: ChatMessage[]; timestamp: string }): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('save-conversation', data);
  },

  loadConversation: (): Promise<{ success: boolean; data?: { messages: ChatMessage[]; timestamp: string } | null; error?: string }> => {
    return ipcRenderer.invoke('load-conversation');
  },

  clearConversation: (): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('clear-conversation');
  },

});
