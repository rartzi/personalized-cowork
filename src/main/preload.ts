import { contextBridge, ipcRenderer, webUtils, clipboard, nativeImage } from 'electron';
import { McpTool, StreamChunk as SharedStreamChunk, ToolExecutionStatus } from '../shared/tool-types';

export interface ImageAttachment {
  id: string;
  dataUrl: string;
  mimeType: string;
  name?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  images?: ImageAttachment[];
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
  chatStream: (messages: ChatMessage[], options?: { voiceMode?: boolean; conversationId?: string }) => {
    ipcRenderer.send('chat-stream', messages, options);
  },

  // Abort streaming generation for a specific conversation (or fallback to current)
  abortStream: (conversationId?: string) => {
    ipcRenderer.send('chat-stream-abort', conversationId);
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

  // List available AI models from the gateway
  listModels: (): Promise<{ success: boolean; models?: { id: string; owned_by: string }[]; currentModel?: string; error?: string }> => {
    return ipcRenderer.invoke('list-models');
  },

  // Switch to a different AI model
  switchModel: (modelId: string): Promise<{ success: boolean; model?: string; error?: string }> => {
    return ipcRenderer.invoke('switch-model', modelId);
  },

  // Tool discovery
  discoverTools: (): Promise<McpTool[]> => {
    return ipcRenderer.invoke('discover-tools');
  },

  refreshTools: (): Promise<McpTool[]> => {
    return ipcRenderer.invoke('refresh-tools');
  },

    // Editor operations
  onEditorSetContent: (callback: (data: { content: string; title: string; tabIndex?: number; type?: string; filePath?: string; fileDataUrl?: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { content: string; title: string; tabIndex?: number; type?: string; filePath?: string; fileDataUrl?: string }) => callback(data);
    ipcRenderer.on('editor-set-content', handler);
    return () => ipcRenderer.removeListener('editor-set-content', handler);
  },

  onEditorGetContent: (callback: (data: { tabIndex?: number }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data?: { tabIndex?: number }) => callback(data || {});
    ipcRenderer.on('editor-get-content', handler);
    return () => ipcRenderer.removeListener('editor-get-content', handler);
  },

  onEditorAppendContent: (callback: (data: { content: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { content: string }) => callback(data);
    ipcRenderer.on('editor-append-content', handler);
    return () => ipcRenderer.removeListener('editor-append-content', handler);
  },

  sendEditorContent: (content: string, title: string, tabs?: { index: number; title: string; contentLength: number }[], activeTabIndex?: number) => {
    ipcRenderer.send('editor-content-response', { content, title, tabs, activeTabIndex });
  },

  // Conversation persistence (multi-conversation)
  saveConversation: (data: { id: string; messages: ChatMessage[]; timestamp: string }): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('save-conversation', data);
  },

  loadConversation: (id?: string): Promise<{ success: boolean; data?: { messages: ChatMessage[]; timestamp: string } | null; activeId?: string; index?: any; error?: string }> => {
    return ipcRenderer.invoke('load-conversation', id);
  },

  clearConversation: (id?: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('clear-conversation', id);
  },

  listConversations: (): Promise<{ success: boolean; data?: any; error?: string }> => {
    return ipcRenderer.invoke('list-conversations');
  },

  createConversation: (title?: string): Promise<{ success: boolean; data?: any; error?: string }> => {
    return ipcRenderer.invoke('create-conversation', title);
  },

  switchConversation: (id: string): Promise<{ success: boolean; data?: any; error?: string }> => {
    return ipcRenderer.invoke('switch-conversation', id);
  },

  renameConversation: (id: string, newTitle: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('rename-conversation', id, newTitle);
  },
  generateConversationTitle: (conversationId: string, userMessage: string, assistantMessage: string): Promise<{ success: boolean; title?: string; error?: string }> => {
    return ipcRenderer.invoke('generate-conversation-title', conversationId, userMessage, assistantMessage);
  },


  deleteConversation: (id: string): Promise<{ success: boolean; data?: any; error?: string }> => {
    return ipcRenderer.invoke('delete-conversation', id);
  },

  // Skills
  skillsList: (): Promise<{ success: boolean; skills?: any[]; error?: string }> => {
    return ipcRenderer.invoke('skills-list');
  },

  // Plugin marketplace
  pluginBrowse: (options?: { category?: string; group?: string; limit?: number }): Promise<{ success: boolean; stats?: any; plugins?: any[]; error?: string }> => {
    return ipcRenderer.invoke('plugin-browse', options);
  },

  skillsGet: (name: string): Promise<{ success: boolean; skill?: any; error?: string }> => {
    return ipcRenderer.invoke('skills-get', name);
  },

  skillsGetRaw: (name: string): Promise<{ success: boolean; content?: string; error?: string }> => {
    return ipcRenderer.invoke('skills-get-raw', name);
  },

  skillsSaveRaw: (name: string, content: string): Promise<{ success: boolean; filePath?: string; error?: string }> => {
    return ipcRenderer.invoke('skills-save-raw', name, content);
  },

  skillsDelete: (name: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('skills-delete', name);
  },

  skillsOpenDir: (): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('skills-open-dir');
  },

  // Editor pop-out / pop-in
  editorPopOut: (data: { tabs: any[]; activeTabId: string }): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('editor-pop-out', data);
  },

  editorPopIn: (): Promise<{ success: boolean; content?: string; title?: string; error?: string }> => {
    return ipcRenderer.invoke('editor-pop-in');
  },

  onEditorPoppedIn: (callback: (data?: { tabs: any[]; activeTabId: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data?: { tabs: any[]; activeTabId: string }) => callback(data);
    ipcRenderer.on('editor-popped-in', handler);
    return () => ipcRenderer.removeListener('editor-popped-in', handler);
  },

  onEditorExternalContentUpdated: (callback: (data: { content: string; title: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { content: string; title: string }) => callback(data);
    ipcRenderer.on('editor-external-content-updated', handler);
    return () => ipcRenderer.removeListener('editor-external-content-updated', handler);
  },

  // Editor tabs sync (for pop-out window to receive all tabs on load)
  onEditorTabsSync: (callback: (data: { tabs: any[]; activeTabId: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { tabs: any[]; activeTabId: string }) => callback(data);
    ipcRenderer.on('editor-tabs-sync', handler);
    return () => ipcRenderer.removeListener('editor-tabs-sync', handler);
  },

  // Fullscreen change notification
  onFullscreenChange: (callback: (isFullscreen: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, isFullscreen: boolean) => callback(isFullscreen);
    ipcRenderer.on('fullscreen-change', handler);
    return () => ipcRenderer.removeListener('fullscreen-change', handler);
  },

  // File path helper (Electron 32+ removed File.path from renderer)
  getFilePath: (file: File): string => {
    return webUtils.getPathForFile(file);
  },

  // Clipboard — copy image as native clipboard image
  copyImageToClipboard: (dataUrl: string) => {
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
  },

  // Clipboard — render SVG to PNG and copy (handles foreignObject that canvas can't)
  copySvgToClipboard: (svgString: string, scale: number): Promise<void> => {
    return ipcRenderer.invoke('copy-svg-to-clipboard', svgString, scale);
  },

  // Setup / first-run
  getSetupStatus: (): Promise<{ needsSetup: boolean; settingsPath: string; disclaimerAccepted: boolean; tutorialShown: boolean }> => {
    return ipcRenderer.invoke('get-setup-status');
  },
  acceptDisclaimer: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('accept-disclaimer');
  },
  markTutorialShown: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('mark-tutorial-shown');
  },


  // Open a local file with the system default application
  openFilePath: (filePath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('open-file-path', filePath);
  },


  openSettingsFile: (): Promise<boolean> => {
    return ipcRenderer.invoke('open-settings-file');
  },

  reloadSettings: (): Promise<{ success: boolean; needsSetup: boolean }> => {
    return ipcRenderer.invoke('reload-settings');
  },

  // Automated setup — single sign-in for profile + gateway token
  setupAzureProfile: (): Promise<{ success: boolean; needsSetup?: boolean; profile?: { name: string; id: string; role: string; organisation: string }; error?: string }> => {
    return ipcRenderer.invoke('setup-azure-profile');
  },

  getSettingsInfo: (): Promise<{ avatarName: string; userName: string; aiModel: string }> => {
    return ipcRenderer.invoke('get-settings-info');
  },

  // Voice / Whisper
  voiceCheckAvailable: (): Promise<boolean> => {
    return ipcRenderer.invoke('voice:check-available');
  },

  voiceTranscribe: (audioData: ArrayBuffer, format: string): Promise<{ success: boolean; text?: string; error?: string }> => {
    return ipcRenderer.invoke('voice:transcribe', audioData, format);
  },

  // TTS events — used to mute mic during speech to prevent feedback loop
  onTtsStart: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('tts-start', handler);
    return () => ipcRenderer.removeListener('tts-start', handler);
  },

  onTtsStop: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('tts-stop', handler);
    return () => ipcRenderer.removeListener('tts-stop', handler);
  },

  // TTS Voice Selection
  ttsListVoices: (): Promise<{ voices: any[]; currentVoice: string; previewText: string }> => {
    return ipcRenderer.invoke('tts:list-voices');
  },

  ttsPreviewVoice: (voiceId: string, text?: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('tts:preview-voice', voiceId, text);
  },

  ttsStop: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('tts:stop');
  },

  ttsSetVoice: (voiceId: string): Promise<{ success: boolean; voice?: string; error?: string }> => {
    return ipcRenderer.invoke('tts:set-voice', voiceId);
  },

  ttsSpeakText: (text: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('tts:speak-text', text);
  },

  // Context window usage indicator
  onContextUsage: (callback: (data: { percent: number; tokens: number; maxTokens: number }) => void) => {
    const handler = (_event: any, data: { percent: number; tokens: number; maxTokens: number }) => callback(data);
    ipcRenderer.on('context-usage', handler);
    return () => ipcRenderer.removeListener('context-usage', handler);
  },

  // A2A: listen for incoming agent-to-agent messages
  onA2AMessage: (callback: (data: { senderName: string; text: string; type: 'incoming' | 'response'; taskId?: string; senderUrl?: string }) => void) => {
    const handler = (_event: any, data: { senderName: string; text: string; type: 'incoming' | 'response'; taskId?: string; senderUrl?: string }) => callback(data);
    ipcRenderer.on('a2a-message', handler);
    return () => ipcRenderer.removeListener('a2a-message', handler);
  },

  // A2A: send a reply to a pending incoming A2A task
  sendA2AReply: (taskId: string, replyText: string): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('a2a-reply', taskId, replyText);
  },

  // A2A: send a new message to a remote agent (for continuing conversations)
  sendA2ANewMessage: (url: string, message: string): Promise<{ success: boolean; response?: string; senderName?: string }> => {
    return ipcRenderer.invoke('a2a-send-new', url, message);
  },

  // -------------------------------------------------------------------------
  // Jupyter notebook execution
  // -------------------------------------------------------------------------

  jupyterEnsureServer: (): Promise<{ success: boolean; url?: string; error?: string }> => {
    return ipcRenderer.invoke('jupyter:ensure-server');
  },

  jupyterStopServer: (): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('jupyter:stop-server');
  },

  jupyterListKernelSpecs: (): Promise<{ success: boolean; specs?: any[]; error?: string }> => {
    return ipcRenderer.invoke('jupyter:list-kernelspecs');
  },

  jupyterStartKernel: (specName?: string): Promise<{ success: boolean; kernel?: any; error?: string }> => {
    return ipcRenderer.invoke('jupyter:start-kernel', specName);
  },

  jupyterStopKernel: (kernelId: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('jupyter:stop-kernel', kernelId);
  },

  jupyterRestartKernel: (kernelId: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('jupyter:restart-kernel', kernelId);
  },

  jupyterInterruptKernel: (kernelId: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('jupyter:interrupt-kernel', kernelId);
  },

  jupyterListKernels: (): Promise<{ success: boolean; kernels?: any[]; error?: string }> => {
    return ipcRenderer.invoke('jupyter:list-kernels');
  },

  jupyterExecute: (kernelId: string, code: string, cellId: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('jupyter:execute', kernelId, code, cellId);
  },

  onJupyterCellOutput: (callback: (data: { cellId: string; output: any }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { cellId: string; output: any }) => callback(data);
    ipcRenderer.on('jupyter:cell-output', handler);
    return () => ipcRenderer.removeListener('jupyter:cell-output', handler);
  },

  onJupyterCellStatus: (callback: (data: { cellId: string; status: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { cellId: string; status: string }) => callback(data);
    ipcRenderer.on('jupyter:cell-status', handler);
    return () => ipcRenderer.removeListener('jupyter:cell-status', handler);
  },

  onJupyterCellDone: (callback: (data: { cellId: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { cellId: string }) => callback(data);
    ipcRenderer.on('jupyter:cell-done', handler);
    return () => ipcRenderer.removeListener('jupyter:cell-done', handler);
  },

  onJupyterCellError: (callback: (data: { cellId: string; error: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { cellId: string; error: string }) => callback(data);
    ipcRenderer.on('jupyter:cell-error', handler);
    return () => ipcRenderer.removeListener('jupyter:cell-error', handler);
  },

  /** Write a file to disk (used for notebook save). */
  writeFile: (filePath: string, content: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('write-file', filePath, content);
  },


  // -------------------------------------------------------------------------
  // Workspace: Tasks & Projects
  // -------------------------------------------------------------------------

  workspaceListTasks: (): Promise<{ success: boolean; tasks?: any[]; error?: string }> => {
    return ipcRenderer.invoke('workspace:list-tasks');
  },

  workspaceGetTask: (id: string): Promise<{ success: boolean; task?: any; error?: string }> => {
    return ipcRenderer.invoke('workspace:get-task', id);
  },

  workspaceCreateTask: (params: { title: string; body?: string; projectId?: string }): Promise<{ success: boolean; task?: any; error?: string }> => {
    return ipcRenderer.invoke('workspace:create-task', params);
  },

  workspaceUpdateTask: (params: { id: string; title?: string; status?: string; body?: string }): Promise<{ success: boolean; task?: any; error?: string }> => {
    return ipcRenderer.invoke('workspace:update-task', params);
  },

  workspaceDeleteTask: (id: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('workspace:delete-task', id);
  },

  workspaceListProjects: (): Promise<{ success: boolean; projects?: any[]; error?: string }> => {
    return ipcRenderer.invoke('workspace:list-projects');
  },

  workspaceGetProject: (id: string): Promise<{ success: boolean; project?: any; error?: string }> => {
    return ipcRenderer.invoke('workspace:get-project', id);
  },

  workspaceCreateProject: (params: { title: string; body?: string; gitRepo?: string }): Promise<{ success: boolean; project?: any; error?: string }> => {
    return ipcRenderer.invoke('workspace:create-project', params);
  },

  workspaceUpdateProject: (params: { id: string; title?: string; status?: string; body?: string; gitRepo?: string }): Promise<{ success: boolean; project?: any; error?: string }> => {
    return ipcRenderer.invoke('workspace:update-project', params);
  },

  workspaceDeleteProject: (id: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('workspace:delete-project', id);
  },

  workspaceMoveTaskToProject: (taskId: string, projectId: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('workspace:move-task-to-project', taskId, projectId);
  },

  workspaceDetachTaskFromProject: (taskId: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('workspace:detach-task-from-project', taskId);
  },

  workspaceSaveTaskTabs: (taskId: string, tabs: any[], activeTabId: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('workspace:save-task-tabs', taskId, tabs, activeTabId);
  },

  workspaceLoadTaskTabs: (taskId: string): Promise<{ success: boolean; data?: { tabs: any[]; activeTabId: string } | null; error?: string }> => {
    return ipcRenderer.invoke('workspace:load-task-tabs', taskId);
  },

  // Listen for live task/project updates pushed from main process
  onWorkspaceTaskUpdated: (callback: (task: any) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, task: any) => callback(task);
    ipcRenderer.on('workspace:task-updated', handler);
    return () => ipcRenderer.removeListener('workspace:task-updated', handler);
  },

  onWorkspaceProjectUpdated: (callback: (project: any) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, project: any) => callback(project);
    ipcRenderer.on('workspace:project-updated', handler);
    return () => ipcRenderer.removeListener('workspace:project-updated', handler);
  },

  // Listen for external workspace changes (file watcher detected index file changes)
  onWorkspaceChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('workspace:changed', handler);
    return () => ipcRenderer.removeListener('workspace:changed', handler);
  },



  resetContext: (id?: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('reset-context', id);
  },

  getContextBreakdown: (conversationId?: string): Promise<{ success: boolean; breakdown?: any; total?: any; error?: string }> => {
    return ipcRenderer.invoke('get-context-breakdown', conversationId);
  },






});
