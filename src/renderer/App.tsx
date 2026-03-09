import React, { useState, useEffect, useRef, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface Message {
  role: 'user' | 'assistant';
  content: string;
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
      onEditorSetContent: (callback: (data: { content: string; title: string }) => void) => () => void;
      onEditorGetContent: (callback: () => void) => () => void;
      onEditorAppendContent: (callback: (data: { content: string }) => void) => () => void;
      sendEditorContent: (content: string, title: string) => void;
    };
  }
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

  const chatContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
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
  }, []);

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

  const handleSubmit = useCallback(async () => {
    if (!input.trim() || isLoading) return;

    const userMessage: Message = { role: 'user', content: input.trim() };
    const newMessages = [...messages, userMessage];

    setMessages(newMessages);
    setInput('');
    setError(null);
    setIsLoading(true);
    streamingContentRef.current = '';
    setStreamingContent('');
    setActiveTools([]); // Clear previous tool executions

    // Use streaming
    window.api.chatStream(newMessages);
  }, [input, isLoading, messages]);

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
            className={`tools-button ${showToolExecutions ? 'active' : ''}`}
            onClick={() => setShowToolExecutions(!showToolExecutions)}
            title={showToolExecutions ? "Hide tool executions" : "Show tool executions"}
          >
            {showToolExecutions ? '👁️' : '👁️‍🗨️'} Show tools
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
                          <details className="tool-group" open>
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
                          <details className="tool-group" open>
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

      <div className={`main-content ${editorVisible ? 'split-view' : ''}`}>
        <div className="chat-container" ref={chatContainerRef}>
        {messages.length === 0 && !streamingContent ? (
          <div className="welcome">
            <h2>Welcome to AZ-Avatar</h2>
            <p className="tagline">
              <strong>Your portal to AZ's Agentic Enterprise.</strong>
            </p>
            <p>
              Your AI-powered enterprise assistant. Ask me anything and I'll help you
              get your work done.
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

      <div className="input-area">
        <textarea
          ref={textareaRef}
          value={input}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          placeholder="Ask anything..."
          disabled={isLoading}
          rows={1}
        />
        <button onClick={handleSubmit} disabled={isLoading || !input.trim()}>
          {isLoading ? 'Thinking...' : 'Send'}
        </button>
      </div>
    </div>
  );
}

export default App;
