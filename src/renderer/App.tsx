import React, { useState, useEffect, useRef, useCallback } from 'react';

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

interface Config {
  model: string;
  baseUrl: string;
}

interface StreamChunk {
  type: 'text' | 'error' | 'done';
  content?: string;
  error?: string;
}

declare global {
  interface Window {
    api: {
      chat: (messages: Message[]) => Promise<{ success: boolean; content?: string; error?: string }>;
      chatStream: (messages: Message[]) => void;
      onStreamChunk: (callback: (chunk: StreamChunk) => void) => () => void;
      getConfig: () => Promise<Config>;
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

  const chatContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const streamingContentRef = useRef('');

  // Load config on mount
  useEffect(() => {
    window.api.getConfig().then(setConfig);
  }, []);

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
      } else if (chunk.type === 'error') {
        setError(chunk.error || 'An error occurred');
        setIsLoading(false);
        streamingContentRef.current = '';
        setStreamingContent('');
      } else if (chunk.type === 'done') {
        const finalContent = streamingContentRef.current;
        setMessages(prev => [
          ...prev,
          { role: 'assistant', content: finalContent }
        ]);
        streamingContentRef.current = '';
        setStreamingContent('');
        setIsLoading(false);
      }
    });

    return unsubscribe;
  }, []);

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
        <h1>AZ-Coworker</h1>
        {config && (
          <span className="config-info">
            {config.model.split('/').pop()?.split(':')[0] || config.model}
          </span>
        )}
      </header>

      <div className="chat-container" ref={chatContainerRef}>
        {messages.length === 0 && !streamingContent ? (
          <div className="welcome">
            <h2>Welcome to AZ-Coworker</h2>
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
                <div className="message-content">{message.content}</div>
              </div>
            ))}
            {streamingContent && (
              <div className="message assistant">
                <span className="message-role">Enterprise</span>
                <div className="message-content">
                  {streamingContent}
                  <span className="streaming-indicator" />
                </div>
              </div>
            )}
          </>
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
