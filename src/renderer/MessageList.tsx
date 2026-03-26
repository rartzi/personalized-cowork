import React, { useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeRaw from 'rehype-raw';
import rehypeKatex from 'rehype-katex';
import Prism from 'prismjs';
import MermaidBlock from './MermaidBlock';
import { repairMojibake } from '../shared/text-repair';

// ─── Language auto-detection heuristics ──────────────────────────────

const LANGUAGE_PATTERNS: [RegExp, string][] = [
  // TypeScript / JSX / TSX — check before JS
  [/\b(interface|type|enum|namespace)\s+\w+|:\s*(string|number|boolean|void|any|never)\b|<[A-Z]\w+(\s|\/?>)/, 'typescript'],
  // JavaScript
  [/\b(const|let|var|function|=>|require\(|import\s+.*from|export\s+(default\s+)?)\b/, 'javascript'],
  // Python
  [/\b(def |class |import |from .+ import|print\(|if __name__|elif |self\.|async def )\b/, 'python'],
  // Bash / Shell
  [/^(#!\/bin\/(ba)?sh|apt-get|brew |npm |pip |curl |wget |chmod |mkdir |echo |export \w+=|cd )/m, 'bash'],
  // SQL
  [/\b(SELECT|INSERT INTO|CREATE TABLE|ALTER TABLE|DROP TABLE|UPDATE .+ SET|FROM|WHERE|JOIN|GROUP BY)\b/i, 'sql'],
  // JSON
  [/^\s*[\[{][\s\S]*[\]}]\s*$/, 'json'],
  // YAML
  [/^[\w-]+:\s+.+/m, 'yaml'],
  // HTML
  [/<\/?[a-z][\s\S]*>/i, 'markup'],
  // CSS
  [/[.#][\w-]+\s*\{[\s\S]*\}|@media|@keyframes/, 'css'],
  // Go
  [/\b(func |package |import \(|go |:= |fmt\.|chan )\b/, 'go'],
  // Rust
  [/\b(fn |let mut |pub fn |impl |use |mod |struct |enum |match |&self)\b/, 'rust'],
  // Java
  [/\b(public class |private |protected |System\.out\.print|@Override|void main)\b/, 'java'],
  // C# 
  [/\b(using System|namespace |public class |static void Main|Console\.Write|var |async Task)\b/, 'csharp'],
  // C/C++
  [/#include\s*[<"]|int main\s*\(|printf\(|std::/, 'c'],
  // R
  [/\b(library\(|<-|data\.frame|ggplot|dplyr|tidyr|mutate\()\b/, 'r'],
  // Ruby
  [/\b(require |puts |def |end$|class \w+ < |\bdo\s*\|)/m, 'ruby'],
  // PHP
  [/<\?php|\$\w+\s*=|function\s+\w+\s*\(.*\)\s*{|echo\s+/, 'php'],
  // Kotlin
  [/\b(fun |val |var |class |object |companion object|println\(|when\s*\{)\b/, 'kotlin'],
  // Swift
  [/\b(func |let |var |guard |struct |class |import Foundation|print\()\b/, 'swift'],
];

function detectLanguage(code: string): string | null {
  const trimmed = code.trim();
  if (!trimmed || trimmed.length < 8) return null;
  for (const [pattern, lang] of LANGUAGE_PATTERNS) {
    if (pattern.test(trimmed)) return lang;
  }
  return null;
}

// ─── Syntax-highlighted code component ───────────────────────────────

function highlightCode(code: string, language: string | null): string {
  const lang = language && Prism.languages[language] ? language : null;
  if (lang) {
    return Prism.highlight(code, Prism.languages[lang], lang);
  }
  // Try auto-detection
  const detected = detectLanguage(code);
  if (detected && Prism.languages[detected]) {
    return Prism.highlight(code, Prism.languages[detected], detected);
  }
  // No highlighting — return escaped HTML
  return code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Custom ReactMarkdown components — renders ```mermaid blocks as diagrams
// and applies Prism syntax highlighting to fenced code blocks
const markdownComponents = {
  a({ href, children, node, ...rest }: any) {
    // Handle avatar:// internal navigation links
    if (href && href.startsWith('avatar://')) {
      return (
        <a
          {...rest}
          href="#"
          onClick={(e: React.MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            window.dispatchEvent(new CustomEvent('avatar-navigate', { detail: { url: href } }));
          }}
          style={{ cursor: 'pointer', color: '#bb86fc', textDecoration: 'underline' }}
        >
          {children}
        </a>
      );
    }
    // file:// links — render as <span> to completely prevent Electron navigation.
    // Using <a> (even with href="#") triggers will-navigate which opens a browser.
    if (href && href.startsWith('file://')) {
      return (
        <span
          role="link"
          tabIndex={0}
          onClick={(e: React.MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            try {
              const filePath = decodeURIComponent(new URL(href).pathname);
              (window as any).api?.openFilePath(filePath);
            } catch (err) {
              console.error('[file-link] Failed to open:', href, err);
            }
          }}
          onKeyDown={(e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              try {
                const filePath = decodeURIComponent(new URL(href).pathname);
                (window as any).api?.openFilePath(filePath);
              } catch (err) {
                console.error('[file-link] Failed to open:', href, err);
              }
            }
          }}
          style={{ color: '#bb86fc', textDecoration: 'underline', cursor: 'pointer' }}
        >
          {children}
        </span>
      );
    }
    // External links — open in browser
    return (
      <a {...rest} href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
  pre({ children, ...props }: any) {
    const child = React.Children.toArray(children)[0] as any;
    if (child?.props?.className && /language-mermaid/.test(child.props.className)) {
      const code = String(child.props.children).replace(/\n$/, '');
      return <MermaidBlock code={code} />;
    }
    return <pre {...props}>{children}</pre>;
  },
  code({ inline, className, children, ...props }: any) {
    const code = String(children).replace(/\n$/, '');
    // Extract language from className (e.g. "language-typescript")
    const langMatch = className?.match(/language-(\w+)/);
    const language = langMatch ? langMatch[1] : null;

    // Inline code — no highlighting
    if (inline) {
      return <code className={className} {...props}>{children}</code>;
    }

    // Fenced code block — apply Prism highlighting
    const html = highlightCode(code, language);
    return (
      <code
        className={`language-${language || detectLanguage(code) || 'none'}`}
        dangerouslySetInnerHTML={{ __html: html }}
        {...props}
      />
    );
  },
};

// ─── Types (duplicated here to avoid circular imports) ───────────────

interface ImageAttachment {
  id: string;
  dataUrl: string;
  mimeType: string;
  name?: string;
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
  images?: ImageAttachment[];
  a2aTaskId?: string;
  a2aSenderName?: string;
  a2aReplied?: boolean;
  a2aSenderUrl?: string;
}

interface ToolExecution {
  id: string;
  name: string;
  input: Record<string, unknown>;
  status: 'executing' | 'completed' | 'failed';
  result?: string | unknown;
  error?: string;
}

// ─── A2A Reply Input (moved here to keep message rendering self-contained) ──

function A2AReplyInput({ taskId, senderName, onSend }: {
  taskId: string;
  senderName: string;
  onSend: (taskId: string, text: string) => Promise<void>;
}) {
  const [replyText, setReplyText] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [sent, setSent] = React.useState(false);

  const handleSend = async () => {
    if (!replyText.trim() || sending) return;
    setSending(true);
    try {
      await onSend(taskId, replyText.trim());
      setSent(true);
    } catch (e) {
      console.error('Failed to send A2A reply:', e);
    }
    setSending(false);
  };

  if (sent) {
    return <div className="a2a-replied-badge">✅ Sent</div>;
  }

  return (
    <div className="a2a-reply-container">
      <div className="a2a-reply-label">Reply to {senderName}:</div>
      <div className="a2a-reply-row">
        <textarea
          className="a2a-reply-input"
          value={replyText}
          onChange={(e) => setReplyText(e.target.value)}
          placeholder="Type your reply..."
          rows={2}
          disabled={sending}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
        />
        <button
          className="a2a-reply-send-btn"
          onClick={handleSend}
          disabled={!replyText.trim() || sending}
        >
          {sending ? '⏳' : '📤 Send'}
        </button>
      </div>
    </div>
  );
}

// ─── MessageList Component (memoized) ────────────────────────────────

interface MessageListProps {
  messages: Message[];
  streamingContent: string;
  activeTools: ToolExecution[];
  showToolExecutions: boolean;
  avatarName: string;
  copiedMessageIndex: number | null;
  onCopyMessage: (content: string, index: number) => void;
  onSpeakMessage: (content: string, index: number) => void;
  speakingMessageIndex: number | null;
  onA2AReply: (taskId: string, text: string) => Promise<void>;
  onA2ANewMessage: (url: string, text: string) => Promise<void>;
  onAddMessage: (message: Message) => void;
}

const MessageList = React.memo(function MessageList({
  messages,
  streamingContent,
  activeTools,
  showToolExecutions,
  avatarName,
  copiedMessageIndex,
  onCopyMessage,
  onSpeakMessage,
  speakingMessageIndex,
  onA2AReply,
  onA2ANewMessage,
  onAddMessage,
}: MessageListProps) {

  const handleA2ANewMessageSend = useCallback(async (url: string, text: string) => {
    onAddMessage({ role: 'user', content: text });
    await onA2ANewMessage(url, text);
  }, [onAddMessage, onA2ANewMessage]);

  return (
    <>
      {messages.map((message, index) => (
        <div key={index} className={`message ${message.role}${message.a2aSenderName ? ' a2a-incoming' : ''}`}>
          <div className="message-header-row">
            <span className="message-role">
              {message.a2aSenderName
                ? `🔗 ${message.a2aSenderName}`
                : message.role === 'user' ? 'You' : avatarName}
            </span>
            <span className="message-action-buttons">
              <button
                className={`copy-message-btn ${copiedMessageIndex === index ? 'copied' : ''}`}
                onClick={() => onCopyMessage(message.content, index)}
                title={copiedMessageIndex === index ? 'Copied!' : 'Copy message'}
              >
                {copiedMessageIndex === index ? '✓' : '📋'}
              </button>
              {message.role === 'assistant' && (
                <button
                  className={`speak-message-btn ${speakingMessageIndex === index ? 'speaking' : ''}`}
                  onClick={() => onSpeakMessage(message.content, index)}
                  title={speakingMessageIndex === index ? 'Speaking…' : 'Read aloud'}
                >
                  {speakingMessageIndex === index ? '⏹' : '🔊'}
                </button>
              )}
            </span>
          </div>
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
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeRaw, rehypeKatex]} components={markdownComponents}>
              {repairMojibake(message.content)}
            </ReactMarkdown>
            {/* A2A inline reply */}
            {message.a2aTaskId && !message.a2aReplied && (
              <A2AReplyInput
                taskId={message.a2aTaskId}
                senderName={message.a2aSenderName || 'Agent'}
                onSend={onA2AReply}
              />
            )}
            {message.a2aTaskId && message.a2aReplied && (
              <div className="a2a-replied-badge">✅ Replied</div>
            )}
            {/* A2A continue conversation — reply to a remote agent response */}
            {message.a2aSenderUrl && !message.a2aTaskId && (
              <A2AReplyInput
                taskId={message.a2aSenderUrl}
                senderName={message.a2aSenderName || 'Agent'}
                onSend={handleA2ANewMessageSend}
              />
            )}
          </div>
        </div>
      ))}
      {streamingContent && (
        <div className="message assistant">
          <span className="message-role">{avatarName}</span>
          <div className="message-content">
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeRaw, rehypeKatex]} components={markdownComponents}>
              {repairMojibake(streamingContent)}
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
  );
});

export default MessageList;
export { markdownComponents };
export type { Message, ToolExecution, ImageAttachment };
