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
      onStreamChunk: (callback: (chunk: StreamChunk) => void) => () => void;
      getConfig: () => Promise<Config>;
      discoverTools: () => Promise<McpTool[]>;
      refreshTools: () => Promise<McpTool[]>;
      fetchMarketplace: (cursor?: string, search?: string) => Promise<{ success: boolean; data?: any; error?: string }>;
      onEditorSetContent: (callback: (data: { content: string; title: string }) => void) => () => void;
      onEditorGetContent: (callback: () => void) => () => void;
      onEditorAppendContent: (callback: (data: { content: string }) => void) => () => void;
      sendEditorContent: (content: string, title: string) => void;
      saveConversation: (data: { messages: Message[]; timestamp: string }) => Promise<{ success: boolean; error?: string }>;
      loadConversation: () => Promise<{ success: boolean; data?: { messages: Message[]; timestamp: string } | null; error?: string }>;
      clearConversation: () => Promise<{ success: boolean; error?: string }>;
    };
  }
}

interface MarketplaceServer {
  server: {
    name: string;
    description: string;
    title?: string;
    version: string;
    websiteUrl?: string;
    repository?: { url?: string; source?: string };
    icons?: Array<{ src: string; mimeType?: string; sizes?: string[] }>;
    remotes?: Array<{ type: string; url: string }>;
    packages?: Array<{
      registryType: string;
      identifier: string;
      version?: string;
      transport?: { type: string };
      environmentVariables?: Array<{ name: string; description: string; isRequired?: boolean; isSecret?: boolean }>;
    }>;
  };
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      status: string;
      publishedAt: string;
      isLatest?: boolean;
    };
  };
}

function App() {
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

  // Skills modal state
  const [showSkills, setShowSkills] = useState(false);

  // MCP Marketplace state
  const [showMarketplace, setShowMarketplace] = useState(false);
  const [marketplaceServers, setMarketplaceServers] = useState<MarketplaceServer[]>([]);
  const [marketplaceLoading, setMarketplaceLoading] = useState(false);
  const [marketplaceError, setMarketplaceError] = useState<string | null>(null);
  const [marketplaceSearch, setMarketplaceSearch] = useState('');
  const [marketplaceNextCursor, setMarketplaceNextCursor] = useState<string | null>(null);
  const [marketplaceSearchInput, setMarketplaceSearchInput] = useState('');
  const [selectedServer, setSelectedServer] = useState<MarketplaceServer | null>(null);

  // Image attachments state
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);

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

  // Fetch marketplace servers
  const fetchMarketplaceData = useCallback(async () => {
    setMarketplaceLoading(true);
    setMarketplaceError(null);
    try {
      const result = await window.api.fetchMarketplace(undefined, marketplaceSearch || undefined);
      if (result.success && result.data) {
        // Deduplicate: keep only the latest version of each server (by name)
        const serversRaw: MarketplaceServer[] = result.data.servers || [];
        const latestMap = new Map<string, MarketplaceServer>();
        for (const s of serversRaw) {
          const name = s.server.name;
          const existing = latestMap.get(name);
          if (!existing) {
            latestMap.set(name, s);
          } else {
            // Prefer isLatest, otherwise higher version
            const isLatest = s._meta?.['io.modelcontextprotocol.registry/official']?.isLatest;
            if (isLatest) {
              latestMap.set(name, s);
            }
          }
        }
        setMarketplaceServers(Array.from(latestMap.values()));
        setMarketplaceNextCursor(result.data.next_cursor || null);
      } else {
        setMarketplaceError(result.error || 'Failed to fetch marketplace');
      }
    } catch (err) {
      setMarketplaceError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setMarketplaceLoading(false);
    }
  }, [marketplaceSearch]);

  // Fetch marketplace when modal opens
  useEffect(() => {
    if (showMarketplace && marketplaceServers.length === 0) {
      fetchMarketplaceData();
    }
  }, [showMarketplace]);

  // Filter servers client-side based on search input
  const filteredServers = marketplaceServers.filter(s => {
    if (!marketplaceSearchInput) return true;
    const q = marketplaceSearchInput.toLowerCase();
    return (
      s.server.name.toLowerCase().includes(q) ||
      s.server.description?.toLowerCase().includes(q) ||
      s.server.title?.toLowerCase().includes(q)
    );
  });

  // Save tool execution visibility preference
  useEffect(() => {
    localStorage.setItem('showToolExecutions', JSON.stringify(showToolExecutions));
  }, [showToolExecutions]);

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    if (chatContainerRef.current) {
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

    return () => {
      unsubscribeSet();
      unsubscribeGet();
      unsubscribeAppend();
    };
  }, []); // Empty deps - mount once



  // Image handling helpers
  const addImageFromFile = useCallback((file: File) => {
    if (!file.type.startsWith('image/')) return;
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
  }, []);

  const addImageFromClipboard = useCallback((item: DataTransferItem) => {
    const file = item.getAsFile();
    if (file) addImageFromFile(file);
  }, [addImageFromFile]);

  const removePendingImage = useCallback((id: string) => {
    setPendingImages(prev => prev.filter(img => img.id !== id));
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
      if (files[i].type.startsWith('image/')) {
        addImageFromFile(files[i]);
      }
    }
  }, [addImageFromFile]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleSubmit = useCallback(async () => {
    if ((!input.trim() && pendingImages.length === 0) || isLoading) return;

    const userMessage: Message = {
      role: 'user',
      content: input.trim(),
      images: pendingImages.length > 0 ? [...pendingImages] : undefined,
    };
    const newMessages = [...messages, userMessage];

    setMessages(newMessages);
    setInput('');
    setPendingImages([]);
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

    // Use streaming
    window.api.chatStream(messagesToSend);
  }, [input, isLoading, messages, pendingImages]);

  const handleNewChat = useCallback(() => {
    setMessages([]);
    setInput('');
    setPendingImages([]);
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

  return (
    <div className="app">
      <header className="header">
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
          {availableTools.length > 0 && (
            <button
              className="tools-button"
              onClick={() => setShowToolsModal(!showToolsModal)}
              title="View available tools"
            >
              🔧 {availableTools.length} tools
            </button>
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
            onClick={() => setShowSkills(true)}
            title="View Skills"
          >
            ⚡ Skills
          </button>
          <button
            className="tools-button marketplace-button"
            onClick={() => setShowMarketplace(true)}
            title="Browse MCP Marketplace"
          >
            🛒 MCP Servers
          </button>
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
              <h2>⚡ Skills</h2>
              <button className="modal-close" onClick={() => setShowSkills(false)}>
                ✕
              </button>
            </div>
            <div className="modal-body skills-body">
              <div className="skills-hello">
                <span className="skills-hello-icon">👋</span>
                <h3>Hello!</h3>
                <p>Skills are coming soon. This is where you'll find reusable workflows and capabilities.</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {showMarketplace && (
        <div className="modal-overlay marketplace-overlay" onClick={() => { setShowMarketplace(false); setSelectedServer(null); }}>
          <div className="modal-content marketplace-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header marketplace-modal-header">
              <h2>🛒 MCP Marketplace</h2>
              <button className="modal-close" onClick={() => { setShowMarketplace(false); setSelectedServer(null); }}>
                ✕
              </button>
            </div>

            {/* Search bar */}
            <div className="marketplace-search">
              <input
                type="text"
                className="marketplace-search-input"
                value={marketplaceSearchInput}
                onChange={(e) => setMarketplaceSearchInput(e.target.value)}
                placeholder="Search MCP servers..."
                autoFocus
              />
              {marketplaceSearchInput && (
                <button className="marketplace-search-clear" onClick={() => setMarketplaceSearchInput('')}>
                  ✕
                </button>
              )}
            </div>

            <div className="marketplace-body">
              {/* Server list / grid */}
              <div className={`marketplace-grid-container ${selectedServer ? 'with-detail' : ''}`}>
                {marketplaceLoading ? (
                  <div className="marketplace-loading">
                    <div className="marketplace-spinner" />
                    <p>Loading MCP servers...</p>
                  </div>
                ) : marketplaceError ? (
                  <div className="marketplace-error">
                    <p>❌ {marketplaceError}</p>
                    <button className="marketplace-retry" onClick={fetchMarketplaceData}>Retry</button>
                  </div>
                ) : filteredServers.length === 0 ? (
                  <div className="marketplace-empty">
                    <p>No servers found{marketplaceSearchInput ? ` for "${marketplaceSearchInput}"` : ''}</p>
                  </div>
                ) : (
                  <div className="marketplace-grid">
                    {filteredServers.map((s, idx) => {
                      const icon = s.server.icons?.[0]?.src;
                      const displayName = s.server.title || s.server.name.split('/').pop() || s.server.name;
                      const hasRemote = s.server.remotes && s.server.remotes.length > 0;
                      const hasPackage = s.server.packages && s.server.packages.length > 0;

                      return (
                        <div
                          key={`${s.server.name}-${idx}`}
                          className={`marketplace-card ${selectedServer?.server.name === s.server.name ? 'selected' : ''}`}
                          onClick={() => setSelectedServer(s)}
                        >
                          <div className="marketplace-card-header">
                            {icon ? (
                              <img src={icon} alt="" className="marketplace-card-icon" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                            ) : (
                              <div className="marketplace-card-icon-placeholder">🔌</div>
                            )}
                            <div className="marketplace-card-title-group">
                              <h3 className="marketplace-card-title">{displayName}</h3>
                              <span className="marketplace-card-name">{s.server.name}</span>
                            </div>
                          </div>
                          <p className="marketplace-card-desc">{s.server.description}</p>
                          <div className="marketplace-card-tags">
                            <span className="marketplace-tag version">v{s.server.version}</span>
                            {hasRemote && <span className="marketplace-tag remote">Remote</span>}
                            {hasPackage && <span className="marketplace-tag package">Package</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="marketplace-count">
                  {!marketplaceLoading && !marketplaceError && (
                    <span>{filteredServers.length} server{filteredServers.length !== 1 ? 's' : ''}</span>
                  )}
                </div>
              </div>

              {/* Detail panel */}
              {selectedServer && (
                <div className="marketplace-detail">
                  <div className="marketplace-detail-header">
                    <button className="marketplace-detail-back" onClick={() => setSelectedServer(null)}>
                      ← Back
                    </button>
                    <h3>{selectedServer.server.title || selectedServer.server.name}</h3>
                  </div>

                  <div className="marketplace-detail-body">
                    <div className="marketplace-detail-meta">
                      <span className="marketplace-tag version">v{selectedServer.server.version}</span>
                      {selectedServer.server.websiteUrl && (
                        <a href={selectedServer.server.websiteUrl} target="_blank" rel="noopener noreferrer" className="marketplace-link">
                          🌐 Website
                        </a>
                      )}
                      {selectedServer.server.repository?.url && (
                        <a href={selectedServer.server.repository.url} target="_blank" rel="noopener noreferrer" className="marketplace-link">
                          📦 Repository
                        </a>
                      )}
                    </div>

                    <div className="marketplace-detail-section">
                      <h4>Description</h4>
                      <p>{selectedServer.server.description}</p>
                    </div>

                    {/* Remote connection info */}
                    {selectedServer.server.remotes && selectedServer.server.remotes.length > 0 && (
                      <div className="marketplace-detail-section">
                        <h4>🌐 Remote Connection</h4>
                        {selectedServer.server.remotes.map((remote, i) => (
                          <div key={i} className="marketplace-detail-block">
                            <div className="marketplace-detail-row">
                              <span className="marketplace-detail-label">Type:</span>
                              <code>{remote.type}</code>
                            </div>
                            <div className="marketplace-detail-row">
                              <span className="marketplace-detail-label">URL:</span>
                              <code className="marketplace-detail-url">{remote.url}</code>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Package / install info */}
                    {selectedServer.server.packages && selectedServer.server.packages.length > 0 && (
                      <div className="marketplace-detail-section">
                        <h4>📦 Packages</h4>
                        {selectedServer.server.packages.map((pkg, i) => (
                          <div key={i} className="marketplace-detail-block">
                            <div className="marketplace-detail-row">
                              <span className="marketplace-detail-label">Registry:</span>
                              <code>{pkg.registryType}</code>
                            </div>
                            <div className="marketplace-detail-row">
                              <span className="marketplace-detail-label">Package:</span>
                              <code>{pkg.identifier}</code>
                            </div>
                            {pkg.transport && (
                              <div className="marketplace-detail-row">
                                <span className="marketplace-detail-label">Transport:</span>
                                <code>{pkg.transport.type}</code>
                              </div>
                            )}
                            {pkg.environmentVariables && pkg.environmentVariables.length > 0 && (
                              <div className="marketplace-detail-envvars">
                                <h5>Environment Variables</h5>
                                {pkg.environmentVariables.map((env, j) => (
                                  <div key={j} className="marketplace-envvar">
                                    <div className="marketplace-envvar-header">
                                      <code className="marketplace-envvar-name">{env.name}</code>
                                      {env.isRequired && <span className="marketplace-tag required">Required</span>}
                                      {env.isSecret && <span className="marketplace-tag secret">Secret</span>}
                                    </div>
                                    {env.description && <p className="marketplace-envvar-desc">{env.description}</p>}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Config snippet */}
                    <div className="marketplace-detail-section">
                      <h4>⚙️ Configuration Snippet</h4>
                      <p className="marketplace-config-hint">Add to your MCP client config (e.g. Claude Desktop, Cursor):</p>
                      <pre className="marketplace-config-code">
{(() => {
  const srv = selectedServer.server;
  if (srv.remotes && srv.remotes.length > 0) {
    const remote = srv.remotes[0];
    return JSON.stringify({
      mcpServers: {
        [srv.name.split('/').pop() || srv.name]: {
          url: remote.url,
        }
      }
    }, null, 2);
  } else if (srv.packages && srv.packages.length > 0) {
    const pkg = srv.packages[0];
    const envVars: Record<string, string> = {};
    pkg.environmentVariables?.forEach(ev => {
      envVars[ev.name] = `<${ev.description || 'your-value'}>`;
    });
    if (pkg.registryType === 'npm') {
      return JSON.stringify({
        mcpServers: {
          [srv.name.split('/').pop() || srv.name]: {
            command: 'npx',
            args: ['-y', pkg.identifier],
            ...(Object.keys(envVars).length > 0 ? { env: envVars } : {}),
          }
        }
      }, null, 2);
    } else if (pkg.registryType === 'pip' || pkg.registryType === 'pypi') {
      return JSON.stringify({
        mcpServers: {
          [srv.name.split('/').pop() || srv.name]: {
            command: 'uvx',
            args: [pkg.identifier],
            ...(Object.keys(envVars).length > 0 ? { env: envVars } : {}),
          }
        }
      }, null, 2);
    }
    return JSON.stringify({ registryType: pkg.registryType, identifier: pkg.identifier }, null, 2);
  }
  return '// No connection info available';
})()}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className={`main-content ${editorVisible ? 'split-view' : ''}`}>
        <div className="chat-container" ref={chatContainerRef}>
        {messages.length === 0 && !streamingContent ? (
          <div className="welcome">
            <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
            <h2>Welcome to AZ-Avatar</h2>
            <p className="tagline">
              Talk to your AZ-Avatar and make things done.
            </p>
            <span className="welcome-credit">
              Developed by Aleix Puig — AI Enterprise Architecture
            </span>
          </div>
        ) : (
          <>
            {messages.map((message, index) => (
              <div key={index} className={`message ${message.role}`}>
                <span className="message-role">
                  {message.role === 'user' ? 'You' : 'Enterprise'}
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
                <span className="message-role">Enterprise</span>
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
                  <div key={tool.id} className={`tool-card ${tool.status}`}>
                    <div className="tool-header">
                      <span className="tool-icon">🔧</span>
                      <span className="tool-name">{tool.name}</span>
                      <span className="tool-status">{tool.status}</span>
                    </div>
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
              <button
                className="editor-close"
                onClick={() => setEditorVisible(false)}
                title="Close editor"
              >
                ✕
              </button>
            </div>
            <textarea
              className="editor-textarea"
              value={editorContent}
              onChange={(e) => setEditorContent(e.target.value)}
              placeholder="Start typing or ask the assistant to create content here..."
            />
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
        <div className="input-row">
          <button
            className="attach-button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach image"
            disabled={isLoading}
          >
            📎
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              const files = e.target.files;
              if (files) {
                for (let i = 0; i < files.length; i++) {
                  addImageFromFile(files[i]);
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
            placeholder="Ask anything... (paste or drop images here)"
            disabled={isLoading}
            rows={1}
          />
          <button onClick={handleSubmit} disabled={isLoading || (!input.trim() && pendingImages.length === 0)}>
            {isLoading ? 'Thinking...' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default App;
