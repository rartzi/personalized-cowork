import React, { useState, useEffect, useRef, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import azLogo from './assets/az-icon.png';

interface ImageAttachment {
  id: string;
  dataUrl: string; // base64 data URI (e.g. data:image/png;base64,...)
  mimeType: string;
  name?: string;
}


interface FileAttachment {
  id: string;
  path: string;
  name: string;
}


interface Message {
  role: 'user' | 'assistant';
  content: string;
  images?: ImageAttachment[];
}

interface Config {
  model: string;
  baseUrl: string;
}

interface ToolExecution {
  id: string;
  name: string;
  input: Record<string, unknown>;
  status: 'executing' | 'completed' | 'failed';
  result?: string | unknown;
  error?: string;
}

interface StreamChunk {
  type: 'text' | 'tool_use' | 'tool_result' | 'error' | 'done';
  content?: string;
  tool?: {
    id: string;
    name: string;
    input: Record<string, unknown>;
    status: string;
  };
  tool_result?: {
    tool_use_id: string;
    content: string | unknown;
    is_error: boolean;
  };
  error?: string;
}

interface McpTool {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

declare global {
  interface Window {
    api: {
      chat: (messages: Message[]) => Promise<{ success: boolean; content?: string; error?: string }>;
      chatStream: (messages: Message[]) => void;
      abortStream: () => void;
      onStreamChunk: (callback: (chunk: StreamChunk) => void) => () => void;
      getConfig: () => Promise<Config>;
      discoverTools: () => Promise<McpTool[]>;
      refreshTools: () => Promise<McpTool[]>;
      onEditorSetContent: (callback: (data: { content: string; title: string }) => void) => () => void;
      onEditorGetContent: (callback: () => void) => () => void;
      onEditorAppendContent: (callback: (data: { content: string }) => void) => () => void;
      sendEditorContent: (content: string, title: string) => void;
      saveConversation: (data: { messages: Message[]; timestamp: string }) => Promise<{ success: boolean; error?: string }>;
      loadConversation: () => Promise<{ success: boolean; data?: { messages: Message[]; timestamp: string } | null; error?: string }>;
      clearConversation: () => Promise<{ success: boolean; error?: string }>;
      onFullscreenChange: (callback: (isFullscreen: boolean) => void) => () => void;
      getFilePath: (file: File) => string;
      editorPopOut: (data: { content: string; title: string }) => Promise<{ success: boolean; error?: string }>;
      editorPopIn: () => Promise<{ success: boolean; content?: string; title?: string; error?: string }>;
      onEditorPoppedIn: (callback: () => void) => () => void;
      onEditorExternalContentUpdated: (callback: (data: { content: string; title: string }) => void) => () => void;
    };
  }
}

function EditorWindow() {
  const [content, setContent] = useState('');
  const [title, setTitle] = useState('Untitled');
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const contentRef = useRef('');
  const titleRef = useRef('Untitled');

  useEffect(() => {
    contentRef.current = content;
    titleRef.current = title;
  }, [content, title]);

  useEffect(() => {
    const unsubscribeSet = window.api.onEditorSetContent((data) => {
      setContent(data.content);
      setTitle(data.title);
    });

    const unsubscribeGet = window.api.onEditorGetContent(() => {
      window.api.sendEditorContent(contentRef.current, titleRef.current);
    });

    const unsubscribeAppend = window.api.onEditorAppendContent((data) => {
      setContent(prev => prev + data.content);
    });

    return () => {
      unsubscribeSet();
      unsubscribeGet();
      unsubscribeAppend();
    };
  }, []);

  return (
    <div className="editor-window">
      <div className="editor-window-header">
        <input
          type="text"
          className="editor-title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Document title..."
        />
        <div className="editor-tabs">
          <button
            className={`editor-tab ${tab === 'edit' ? 'active' : ''}`}
            onClick={() => setTab('edit')}
          >
            Edit
          </button>
          <button
            className={`editor-tab ${tab === 'preview' ? 'active' : ''}`}
            onClick={() => setTab('preview')}
          >
            Preview
          </button>
        </div>
      </div>
      {tab === 'edit' ? (
        <textarea
          className="editor-textarea editor-window-textarea"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Start typing or ask the assistant to create content here..."
        />
      ) : (
        <div className="editor-preview editor-window-preview">
          {content ? (
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {content}
            </ReactMarkdown>
          ) : (
            <p className="editor-preview-empty">Nothing to preview</p>
          )}
        </div>
      )}
    </div>
  );
}

function App() {
  // Check if this is a pop-out editor window
  const isEditorMode = new URLSearchParams(window.location.search).get('mode') === 'editor';

  if (isEditorMode) {
    return <EditorWindow />;
  }

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [activeTools, setActiveTools] = useState<ToolExecution[]>([]);
  const [availableTools, setAvailableTools] = useState<McpTool[]>([]);
  const [showToolsModal, setShowToolsModal] = useState(false);
  const [showToolExecutions, setShowToolExecutions] = useState(() => {
    // Load preference from localStorage, default to false
    const saved = localStorage.getItem('showToolExecutions');
    return saved ? JSON.parse(saved) : false;
  });

  // Artifact editor state
  const [editorVisible, setEditorVisible] = useState(false);
  const [editorContent, setEditorContent] = useState('');
  const [editorTitle, setEditorTitle] = useState('Untitled');
  const [editorTab, setEditorTab] = useState<'edit' | 'preview'>('edit');
  const [editorPoppedOut, setEditorPoppedOut] = useState(false);

  // Skills modal state
  const [showSkills, setShowSkills] = useState(false);
  const [skillsList, setSkillsList] = useState<any[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [skillEditContent, setSkillEditContent] = useState('');
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillView, setSkillView] = useState<'list' | 'view' | 'edit'>('list');
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  // Image attachments state
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);
  const [pendingFiles, setPendingFiles] = useState<FileAttachment[]>([]);


  // Fullscreen state (for header padding adjustment)
  const [isFullscreen, setIsFullscreen] = useState(false);

  const chatContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamingContentRef = useRef('');
  const editorContentRef = useRef('');
  const editorTitleRef = useRef('Untitled');

  // Load config and discover tools on mount
  useEffect(() => {
    window.api.getConfig().then(setConfig);
    window.api.discoverTools().then(tools => {
      setAvailableTools(tools);
      console.log('Discovered tools:', tools);
    }).catch(err => {
      console.error('Failed to discover tools:', err);
    });

    // Restore conversation from short-term memory
    window.api.loadConversation().then(result => {
      if (result.success && result.data && result.data.messages.length > 0) {
        console.log('Restored conversation from', result.data.timestamp, `(${result.data.messages.length} messages)`);
        setMessages(result.data.messages);
      }
    }).catch(err => {
      console.error('Failed to restore conversation:', err);
    });
  }, []);

  // Save tool execution visibility preference
  useEffect(() => {
    localStorage.setItem('showToolExecutions', JSON.stringify(showToolExecutions));
  }, [showToolExecutions]);

  // Track whether user is near the bottom of the chat
  const isNearBottomRef = useRef(true);

  const handleChatScroll = useCallback(() => {
    if (chatContainerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = chatContainerRef.current;
      // Consider "near bottom" if within 150px of the bottom
      isNearBottomRef.current = scrollHeight - scrollTop - clientHeight < 150;
    }
  }, []);

  // Auto-scroll to bottom only if user is already near the bottom
  useEffect(() => {
    if (chatContainerRef.current && isNearBottomRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [messages, streamingContent]);

  // Auto-save conversation to short-term memory whenever messages change
  useEffect(() => {
    if (messages.length > 0) {
      window.api.saveConversation({
        messages,
        timestamp: new Date().toISOString(),
      }).catch(err => {
        console.error('Failed to save conversation:', err);
      });
    }
  }, [messages]);

  // Handle streaming responses
  useEffect(() => {
    const unsubscribe = window.api.onStreamChunk((chunk: StreamChunk) => {
      if (chunk.type === 'text' && chunk.content) {
        streamingContentRef.current += chunk.content;
        setStreamingContent(streamingContentRef.current);
      } else if (chunk.type === 'tool_use' && chunk.tool) {
        setActiveTools(prev => [...prev, {
          id: chunk.tool!.id,
          name: chunk.tool!.name,
          input: chunk.tool!.input,
          status: 'executing'
        }]);
      } else if (chunk.type === 'tool_result' && chunk.tool_result) {
        setActiveTools(prev => prev.map(t =>
          t.id === chunk.tool_result!.tool_use_id
            ? {
                ...t,
                status: chunk.tool_result!.is_error ? 'failed' : 'completed',
                result: chunk.tool_result!.content,
                error: chunk.tool_result!.is_error ? String(chunk.tool_result!.content) : undefined
              }
            : t
        ));
      } else if (chunk.type === 'error') {
        setError(chunk.error || 'An error occurred');
        setIsLoading(false);
        streamingContentRef.current = '';
        setStreamingContent('');
        // Keep activeTools visible so user can see what failed
        // Don't clear them here - they'll be cleared on next message
      } else if (chunk.type === 'done') {
        const finalContent = streamingContentRef.current;
        if (finalContent) {
          setMessages(prev => [
            ...prev,
            { role: 'assistant', content: finalContent }
          ]);
        }
        streamingContentRef.current = '';
        setStreamingContent('');
        // Keep tools visible briefly, then clear after a delay
        setTimeout(() => {
          setActiveTools([]);
        }, 2000);
        setIsLoading(false);
      }
    });

    return unsubscribe;
  }, []);

  // Keep refs in sync with state
  useEffect(() => {
    editorContentRef.current = editorContent;
    editorTitleRef.current = editorTitle;
  }, [editorContent, editorTitle]);

  // Handle editor IPC events (mount once)
  useEffect(() => {
    // Listen for set content commands from main process
    const unsubscribeSet = window.api.onEditorSetContent((data) => {
      setEditorContent(data.content);
      setEditorTitle(data.title);
      setEditorVisible(true);
    });

    // Listen for get content requests - use refs to avoid stale closure
    const unsubscribeGet = window.api.onEditorGetContent(() => {
      window.api.sendEditorContent(editorContentRef.current, editorTitleRef.current);
    });

    // Listen for append content commands
    const unsubscribeAppend = window.api.onEditorAppendContent((data) => {
      setEditorContent(prev => prev + data.content);
      setEditorVisible(true);
    });

    // Listen for editor window being closed (popped back in)
    const unsubscribePoppedIn = window.api.onEditorPoppedIn(() => {
      setEditorPoppedOut(false);
      setEditorVisible(true); // Restore inline editor when external window closes
    });

    // Keep main window state in sync when LLM updates content in popped-out editor
    const unsubscribeExternalUpdate = window.api.onEditorExternalContentUpdated((data) => {
      setEditorContent(data.content);
      setEditorTitle(data.title);
    });

    return () => {
      unsubscribeSet();
      unsubscribeGet();
      unsubscribeAppend();
      unsubscribePoppedIn();
      unsubscribeExternalUpdate();
    };
  }, []); // Empty deps - mount once

  // Listen for fullscreen changes from main process
  useEffect(() => {
    const unsubscribe = window.api.onFullscreenChange((isFs) => {
      setIsFullscreen(isFs);
    });
    return () => unsubscribe();
  }, []);



  // File handling helpers
  const addFile = useCallback((file: File) => {
    if (file.type.startsWith('image/')) {
      // Images: embed as base64 for vision
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result as string;
        const attachment: ImageAttachment = {
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          dataUrl,
          mimeType: file.type,
          name: file.name,
        };
        setPendingImages(prev => [...prev, attachment]);
      };
      reader.readAsDataURL(file);
    } else {
      // Non-image files: attach as file path reference
      // Use Electron's webUtils.getPathForFile() (exposed via preload)
      let filePath = '';
      try {
        filePath = window.api.getFilePath(file);
      } catch {
        filePath = file.name; // fallback
      }
      console.log('addFile non-image:', file.name, 'path:', filePath, 'type:', file.type);
      const attachment: FileAttachment = {
        id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        path: filePath || file.name,
        name: file.name,
      };
      setPendingFiles(prev => [...prev, attachment]);
    }
  }, []);

  const addImageFromClipboard = useCallback((item: DataTransferItem) => {
    const file = item.getAsFile();
    if (file) addFile(file);
  }, [addFile]);

  const removePendingImage = useCallback((id: string) => {
    setPendingImages(prev => prev.filter(img => img.id !== id));
  }, []);

  const removePendingFile = useCallback((id: string) => {
    setPendingFiles(prev => prev.filter(f => f.id !== id));
  }, []);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        e.preventDefault();
        addImageFromClipboard(items[i]);
      }
    }
  }, [addImageFromClipboard]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const files = e.dataTransfer?.files;
    if (!files) return;
    for (let i = 0; i < files.length; i++) {
      addFile(files[i]);
    }
  }, [addFile]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleSubmit = useCallback(async () => {
    if ((!input.trim() && pendingImages.length === 0 && pendingFiles.length === 0) || isLoading) return;

    // Build message content: prepend attached file paths so the LLM knows about them
    let messageContent = input.trim();
    if (pendingFiles.length > 0) {
      const filePaths = pendingFiles.map(f => f.path).join('\n');
      const filePrefix = pendingFiles.length === 1
        ? `[Attached file: ${filePaths}]\n\n`
        : `[Attached files:\n${filePaths}]\n\n`;
      messageContent = filePrefix + messageContent;
    }

    const userMessage: Message = {
      role: 'user',
      content: messageContent,
      images: pendingImages.length > 0 ? [...pendingImages] : undefined,
    };
    const newMessages = [...messages, userMessage];

    setMessages(newMessages);
    setInput('');
    setPendingImages([]);
    setPendingFiles([]);
    setError(null);
    setIsLoading(true);
    streamingContentRef.current = '';
    setStreamingContent('');
    setActiveTools([]); // Clear previous tool executions

    // Trim messages sent to backend to prevent context overflow
    // Keep only the most recent messages; the backend will further trim for the LLM
    const MAX_MESSAGES_TO_SEND = 50;
    let messagesToSend = newMessages;
    if (messagesToSend.length > MAX_MESSAGES_TO_SEND) {
      console.log(`Trimming messages from ${messagesToSend.length} to ${MAX_MESSAGES_TO_SEND} before sending to backend`);
      messagesToSend = messagesToSend.slice(-MAX_MESSAGES_TO_SEND);
      // Strip images from all but the last 6 messages to reduce IPC payload
      const imgThreshold = messagesToSend.length - 6;
      messagesToSend = messagesToSend.map((msg, idx) => {
        if (idx < imgThreshold && msg.images && msg.images.length > 0) {
          return { ...msg, images: undefined };
        }
        return msg;
      });
    }

    // Reset scroll-to-bottom tracking since user just sent a message
    isNearBottomRef.current = true;

    // Use streaming
    window.api.chatStream(messagesToSend);
  }, [input, isLoading, messages, pendingImages, pendingFiles]);

  const handleNewChat = useCallback(() => {
    setMessages([]);
    setInput('');
    setPendingImages([]);
    setPendingFiles([]);
    setError(null);
    setStreamingContent('');
    streamingContentRef.current = '';
    setActiveTools([]);
    window.api.clearConversation().catch(err => {
      console.error('Failed to clear conversation:', err);
    });
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  // Auto-resize textarea
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    const textarea = e.target;
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 200) + 'px';
  };

  // ─── Skills helpers ──────────────────────────────────────────────────

  const loadSkillsList = async () => {
    setSkillsLoading(true);
    setSkillsError(null);
    try {
      const result = await window.api.skillsList();
      if (result.success) {
        setSkillsList(result.skills || []);
      } else {
        setSkillsError(result.error || 'Failed to load skills');
      }
    } catch (err: any) {
      setSkillsError(err.message || 'Failed to load skills');
    } finally {
      setSkillsLoading(false);
    }
  };

  const openSkillsModal = async () => {
    setShowSkills(true);
    setSkillView('list');
    setSelectedSkill(null);
    setDeleteConfirm(null);
    await loadSkillsList();
  };

  const viewSkill = async (name: string) => {
    setSelectedSkill(name);
    setSkillsError(null);
    try {
      const result = await window.api.skillsGetRaw(name);
      if (result.success) {
        setSkillEditContent(result.content || '');
        setSkillView('view');
      } else {
        setSkillsError(result.error || 'Failed to load skill');
      }
    } catch (err: any) {
      setSkillsError(err.message || 'Failed to load skill');
    }
  };

  const startEditSkill = () => {
    setSkillView('edit');
  };

  const saveSkill = async () => {
    if (!selectedSkill) return;
    setSkillsError(null);
    try {
      const result = await window.api.skillsSaveRaw(selectedSkill, skillEditContent);
      if (result.success) {
        setSkillView('view');
        await loadSkillsList();
      } else {
        setSkillsError(result.error || 'Failed to save skill');
      }
    } catch (err: any) {
      setSkillsError(err.message || 'Failed to save skill');
    }
  };

  const confirmDeleteSkill = async (name: string) => {
    setSkillsError(null);
    try {
      const result = await window.api.skillsDelete(name);
      if (result.success) {
        setDeleteConfirm(null);
        setSelectedSkill(null);
        setSkillView('list');
        await loadSkillsList();
      } else {
        setSkillsError(result.error || 'Failed to delete skill');
      }
    } catch (err: any) {
      setSkillsError(err.message || 'Failed to delete skill');
    }
  };

  const openSkillsDir = async () => {
    try {
      await window.api.skillsOpenDir();
    } catch {
      // ignore
    }
  };

  const startNewSkillCreation = () => {
    setShowSkills(false);
    setInput('I want to create a new skill');
    // Focus the textarea so user can customize the message or just hit Enter
    setTimeout(() => textareaRef.current?.focus(), 100);
  };

  return (
    <div className="app">
      <header className={`header${isFullscreen ? ' fullscreen' : ''}`}>
        <div className="header-left">
          <h1>AZ-Avatar</h1>
          <button
            className="tools-button new-chat-button"
            onClick={handleNewChat}
            title="Start a new conversation"
          >
            ✨ New Chat
          </button>
          <button
            className={`tools-button ${showToolExecutions ? 'active' : ''}`}
            onClick={() => setShowToolExecutions(!showToolExecutions)}
            title={showToolExecutions ? "Hide tool executions" : "Show tool executions"}
          >
            {showToolExecutions ? '👁️' : '👁️‍🗨️'} Show tool calls
          </button>
        </div>
        <div className="header-info">
          {config && (
            <span className="config-info">
              {config.model.split('/').pop()?.split(':')[0] || config.model}
            </span>
          )}
          <button
            className="tools-button"
            onClick={() => setEditorVisible(!editorVisible)}
            title={editorVisible ? "Hide editor" : "Show editor"}
          >
            📝 Editor
          </button>
          <button
            className="tools-button skills-button"
            onClick={() => openSkillsModal()}
            title="View Skills"
          >
            ⚡ Skills
          </button>
          {availableTools.length > 0 && (
            <button
              className="tools-button"
              onClick={() => setShowToolsModal(!showToolsModal)}
              title="View available tools"
            >
              🔧 {availableTools.length} tools
            </button>
          )}
        </div>
      </header>

      {showToolsModal && (
        <div className="modal-overlay" onClick={() => setShowToolsModal(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>🔧 Available Tools</h2>
              <button className="modal-close" onClick={() => setShowToolsModal(false)}>
                ✕
              </button>
            </div>
            <div className="modal-body">
              {availableTools.length > 0 ? (
                <>
                  {(() => {
                    // Known local tool names
                    const localToolNames = [
                      'read_file', 'write_file', 'list_directory', 'execute_command', 'get_file_info',
                      'set_editor_content', 'get_editor_content', 'append_editor_content', 'save_editor_to_file',
                      'git_status', 'git_diff', 'git_add', 'git_commit', 'git_log', 'git_branch', 'git_checkout',
                      'search_in_file', 'replace_in_file', 'insert_at_line', 'delete_lines'
                    ];

                    const localTools = availableTools.filter(tool => localToolNames.includes(tool.name));
                    const gatewayTools = availableTools.filter(tool => !localToolNames.includes(tool.name));

                    const renderToolList = (tools: McpTool[]) => (
                      <ul className="tools-list">
                        {tools.map((tool, idx) => (
                          <li key={idx} className="tool-item">
                            <h3>{tool.name}</h3>
                            <p>{tool.description}</p>
                            {tool.input_schema.properties && Object.keys(tool.input_schema.properties).length > 0 && (
                              <details className="tool-schema">
                                <summary>Parameters ({Object.keys(tool.input_schema.properties).length})</summary>
                                <div className="parameters-list">
                                  {Object.entries(tool.input_schema.properties).map(([paramName, paramSchema]: [string, any]) => (
                                    <div key={paramName} className="parameter-item">
                                      <div className="parameter-header">
                                        <code className="parameter-name">{paramName}</code>
                                        {tool.input_schema.required?.includes(paramName) && (
                                          <span className="parameter-required">required</span>
                                        )}
                                        {paramSchema.type && (
                                          <span className="parameter-type">{paramSchema.type}</span>
                                        )}
                                      </div>
                                      {paramSchema.description && (
                                        <p className="parameter-description">{paramSchema.description}</p>
                                      )}
                                      {paramSchema.enum && (
                                        <div className="parameter-enum">
                                          Options: {paramSchema.enum.map((val: any) => (
                                            <code key={val}>{String(val)}</code>
                                          )).reduce((prev: any, curr: any) => [prev, ', ', curr])}
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </details>
                            )}
                          </li>
                        ))}
                      </ul>
                    );

                    return (
                      <>
                        {localTools.length > 0 && (
                          <details className="tool-group">
                            <summary className="tool-group-header">
                              📁 Local Tools ({localTools.length})
                            </summary>
                            <p className="tool-group-description">
                              In-process tools for filesystem, git, code editing, and artifact editor operations
                            </p>
                            {renderToolList(localTools)}
                          </details>
                        )}

                        {gatewayTools.length > 0 && (
                          <details className="tool-group">
                            <summary className="tool-group-header">
                              🌐 Gateway Tools ({gatewayTools.length})
                            </summary>
                            <p className="tool-group-description">
                              Remote tools from TrueFoundry MCP gateway
                            </p>
                            {renderToolList(gatewayTools)}
                          </details>
                        )}
                      </>
                    );
                  })()}
                </>
              ) : (
                <p>No tools available</p>
              )}
            </div>
          </div>
        </div>
      )}

      {showSkills && (
        <div className="modal-overlay" onClick={() => setShowSkills(false)}>
          <div className="modal-content skills-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="skills-header-left">
                {skillView !== 'list' && (
                  <button className="skills-back-btn" onClick={() => { setSkillView('list'); setSelectedSkill(null); setSkillsError(null); setDeleteConfirm(null); }}>
                    ← Back
                  </button>
                )}
                <h2>⚡ Skills</h2>
              </div>
              <div className="skills-header-right">
                {skillView === 'list' && (
                  <button className="skills-new-btn" onClick={startNewSkillCreation} title="Create new skill">
                    ➕ New
                  </button>
                )}
                <button className="skills-folder-btn" onClick={openSkillsDir} title="Open skills folder">
                  📂
                </button>
                <button className="modal-close" onClick={() => setShowSkills(false)}>
                  ✕
                </button>
              </div>
            </div>
            <div className="modal-body skills-body">
              {skillsError && (
                <div className="skills-error">⚠️ {skillsError}</div>
              )}

              {skillView === 'list' && (
                <>
                  {skillsLoading ? (
                    <div className="skills-loading">Loading skills...</div>
                  ) : skillsList.length === 0 ? (
                    <div className="skills-empty">
                      <span className="skills-empty-icon">📦</span>
                      <h3>No skills yet</h3>
                      <p>Create skills by chatting with me, or add SKILL.md files to the skills folder.</p>
                      <div className="skills-empty-actions">
                        <button className="skills-create-btn" onClick={startNewSkillCreation}>
                          ➕ Create a Skill
                        </button>
                        <button className="skills-open-folder-btn" onClick={openSkillsDir}>
                          Open Skills Folder
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="skills-list">
                      {skillsList.map((skill: any) => (
                        <div key={skill.name} className="skill-card" onClick={() => viewSkill(skill.name)}>
                          <div className="skill-card-header">
                            <span className="skill-card-name">{skill.name}</span>
                            <span className={`skill-card-source skill-source-${skill.source}`}>
                              {skill.source}
                            </span>
                          </div>
                          <p className="skill-card-desc">{skill.description}</p>
                          {skill.tags && skill.tags.length > 0 && (
                            <div className="skill-card-tags">
                              {skill.tags.map((tag: string) => (
                                <span key={tag} className="skill-tag">{tag}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {skillView === 'view' && selectedSkill && (
                <div className="skill-detail">
                  <div className="skill-detail-actions">
                    <button className="skill-action-btn skill-edit-btn" onClick={startEditSkill}>
                      ✏️ Edit
                    </button>
                    {deleteConfirm === selectedSkill ? (
                      <div className="skill-delete-confirm">
                        <span>Delete this skill?</span>
                        <button className="skill-action-btn skill-delete-yes" onClick={() => confirmDeleteSkill(selectedSkill)}>
                          Yes, delete
                        </button>
                        <button className="skill-action-btn skill-delete-no" onClick={() => setDeleteConfirm(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button className="skill-action-btn skill-delete-btn" onClick={() => setDeleteConfirm(selectedSkill)}>
                        🗑️ Delete
                      </button>
                    )}
                  </div>
                  <pre className="skill-raw-content">{skillEditContent}</pre>
                </div>
              )}

              {skillView === 'edit' && selectedSkill && (
                <div className="skill-detail">
                  <div className="skill-detail-actions">
                    <button className="skill-action-btn skill-save-btn" onClick={saveSkill}>
                      💾 Save
                    </button>
                    <button className="skill-action-btn skill-cancel-btn" onClick={() => { setSkillView('view'); setSkillsError(null); }}>
                      Cancel
                    </button>
                  </div>
                  <textarea
                    className="skill-edit-textarea"
                    value={skillEditContent}
                    onChange={(e) => setSkillEditContent(e.target.value)}
                    spellCheck={false}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className={`main-content ${editorVisible ? 'split-view' : ''}`}>
        <div className="chat-container" ref={chatContainerRef} onScroll={handleChatScroll}>
        {messages.length === 0 && !streamingContent ? (
          <div className="welcome">
            <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
            <h2>Welcome to AZ-Avatar</h2>
            <p className="tagline">
              Talk to your agentic avatar and make things done.
            </p>
            <span className="welcome-credit">
              Developed by Aleix Puig and Claude — AI Enterprise Architecture
            </span>
          </div>
        ) : (
          <>
            {messages.map((message, index) => (
              <div key={index} className={`message ${message.role}`}>
                <span className="message-role">
                  {message.role === 'user' ? 'You' : 'AZ-Avatar'}
                </span>
                <div className="message-content">
                  {message.images && message.images.length > 0 && (
                    <div className="message-images">
                      {message.images.map(img => (
                        <img
                          key={img.id}
                          src={img.dataUrl}
                          alt={img.name || 'attached image'}
                          className="message-image"
                          onClick={() => window.open(img.dataUrl, '_blank')}
                        />
                      ))}
                    </div>
                  )}
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {message.content}
                  </ReactMarkdown>
                </div>
              </div>
            ))}
            {streamingContent && (
              <div className="message assistant">
                <span className="message-role">AZ-Avatar</span>
                <div className="message-content">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {streamingContent}
                  </ReactMarkdown>
                  <span className="streaming-indicator" />
                </div>
              </div>
            )}
            {showToolExecutions && activeTools.length > 0 && (
              <div className="tool-execution-panel">
                {activeTools.map(tool => (
                  <details key={tool.id} className={`tool-card ${tool.status}`} open={tool.status === 'executing'}>
                    <summary className="tool-header">
                      <span className="tool-icon">🔧</span>
                      <span className="tool-name">{tool.name}</span>
                      <span className="tool-status">{tool.status}</span>
                    </summary>
                    <div className="tool-body">
                      <div className="tool-input">
                        {JSON.stringify(tool.input, null, 2)}
                      </div>
                      {tool.status === 'completed' && tool.result !== undefined && (
                        <div className="tool-result">
                          {typeof tool.result === 'string'
                            ? tool.result
                            : (typeof tool.result === 'object'
                                ? JSON.stringify(tool.result, null, 2)
                                : String(tool.result))}
                        </div>
                      )}
                      {tool.status === 'failed' && tool.error && (
                        <div className="tool-error">{tool.error}</div>
                      )}
                    </div>
                  </details>
                ))}
              </div>
            )}
          </>
        )}
        </div>

        {editorVisible && (
          <div className="artifact-editor">
            <div className="editor-header">
              <input
                type="text"
                className="editor-title-input"
                value={editorTitle}
                onChange={(e) => setEditorTitle(e.target.value)}
                placeholder="Document title..."
              />
              <div className="editor-tabs">
                <button
                  className={`editor-tab ${editorTab === 'edit' ? 'active' : ''}`}
                  onClick={() => setEditorTab('edit')}
                >
                  Edit
                </button>
                <button
                  className={`editor-tab ${editorTab === 'preview' ? 'active' : ''}`}
                  onClick={() => setEditorTab('preview')}
                >
                  Preview
                </button>
              </div>
              <button
                className="editor-pop-out"
                onClick={async () => {
                  const result = await window.api.editorPopOut({
                    content: editorContent,
                    title: editorTitle,
                  });
                  if (result.success) {
                    setEditorPoppedOut(true);
                    setEditorVisible(false);
                  }
                }}
                title="Pop out to separate window"
              >
                ⧉
              </button>
              <button
                className="editor-close"
                onClick={() => setEditorVisible(false)}
                title="Close editor"
              >
                ✕
              </button>
            </div>
            {editorTab === 'edit' ? (
              <textarea
                className="editor-textarea"
                value={editorContent}
                onChange={(e) => setEditorContent(e.target.value)}
                placeholder="Start typing or ask the assistant to create content here..."
              />
            ) : (
              <div className="editor-preview">
                {editorContent ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {editorContent}
                  </ReactMarkdown>
                ) : (
                  <p className="editor-preview-empty">Nothing to preview</p>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {error && <div className="error-message">{error}</div>}

      <div className="input-area" onDrop={handleDrop} onDragOver={handleDragOver}>
        {pendingImages.length > 0 && (
          <div className="pending-images">
            {pendingImages.map(img => (
              <div key={img.id} className="pending-image-wrapper">
                <img src={img.dataUrl} alt={img.name || 'attachment'} className="pending-image" />
                <button
                  className="pending-image-remove"
                  onClick={() => removePendingImage(img.id)}
                  title="Remove image"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
        {pendingFiles.length > 0 && (
          <div className="pending-files">
            {pendingFiles.map(file => (
              <div key={file.id} className="pending-file-chip">
                <span className="pending-file-icon">📄</span>
                <span className="pending-file-name" title={file.path}>{file.name}</span>
                <button
                  className="pending-file-remove"
                  onClick={() => removePendingFile(file.id)}
                  title="Remove file"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="input-row">
          <button
            className="attach-button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach file"
            disabled={isLoading}
          >
            📎
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="*/*"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              const files = e.target.files;
              if (files) {
                for (let i = 0; i < files.length; i++) {
                  addFile(files[i]);
                }
              }
              e.target.value = '';
            }}
          />
          <textarea
            ref={textareaRef}
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder="Ask anything... (paste images or drop files here)"
            disabled={isLoading}
            rows={1}
          />
          {isLoading ? (
            <button className="stop-button" onClick={() => window.api.abortStream()}>
              ■ Stop
            </button>
          ) : (
            <button onClick={handleSubmit} disabled={!input.trim() && pendingImages.length === 0 && pendingFiles.length === 0}>
              Send
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default App;
