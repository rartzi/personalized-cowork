import React, { useState, useEffect, useRef, useCallback } from 'react';
import PdfViewer from './PdfViewer';
import NotebookEditor from './notebook/NotebookEditor';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeRaw from 'rehype-raw';
import rehypeKatex from 'rehype-katex';
import Prism from 'prismjs';
import 'prismjs/themes/prism-tomorrow.css';
// Prism language support — order matters! markup + markup-templating must come before php
import 'prismjs/components/prism-markup';
import 'prismjs/components/prism-markup-templating';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-ruby';
import 'prismjs/components/prism-php';
import 'prismjs/components/prism-swift';
import 'prismjs/components/prism-kotlin';
import 'prismjs/components/prism-scala';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-r';
import 'prismjs/components/prism-lua';
import 'prismjs/components/prism-perl';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-toml';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-scss';
import 'prismjs/components/prism-less';
import 'prismjs/components/prism-graphql';
import 'prismjs/components/prism-protobuf';
import 'prismjs/components/prism-hcl';
import 'prismjs/components/prism-docker';
import 'prismjs/components/prism-makefile';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-powershell';
import MermaidBlock from './MermaidBlock';
import MessageList, { markdownComponents as messageMarkdownComponents } from './MessageList';
import type { Message, ToolExecution, ImageAttachment } from './MessageList';
import azLogo from './assets/az-icon.png';
import VoiceInput from './VoiceInput';
import WorkspaceNavigator from './WorkspaceNavigator';
import TaskView from './TaskView';
import ProjectHeader from './ProjectHeader';
// ProjectView no longer rendered inline — project description shown in editor
import type { TaskMeta, ProjectMeta, TaskStatus, ProjectStatus } from '../shared/workspace-types';
import './workspace.css';



// markdownComponents moved to MessageList.tsx — re-exported as messageMarkdownComponents
const markdownComponents = messageMarkdownComponents;

declare const __APP_VERSION__: string;

// ─── Editor Tab Types ────────────────────────────────────────────────
type EditorTabType = 'text' | 'pdf' | 'image' | 'html' | 'code' | 'notebook';

interface EditorTab {
  id: string;
  title: string;
  content: string;
  viewMode: 'edit' | 'preview';
  type: EditorTabType;
  filePath?: string;
  fileDataUrl?: string;
}

function generateTabId(): string {
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function detectTabType(filePath?: string, title?: string, content?: string): EditorTabType {
  // Try filePath first, then title (which often contains a filename)
  const pathToCheck = filePath || title;
  if (!pathToCheck && !content) return 'text';
  const ext = (pathToCheck || '').toLowerCase().split('.').pop() || '';
  if (ext === 'pdf') return 'pdf';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'].includes(ext)) return 'image';
  if (['html', 'htm'].includes(ext)) return 'html';
  if (ext === 'ipynb') return 'notebook';
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'go', 'rs',
       'rb', 'php', 'swift', 'kt', 'scala', 'sh', 'bash', 'zsh', 'ps1',
       'sql', 'r', 'lua', 'perl', 'pl', 'yaml', 'yml', 'toml', 'xml',
       'json', 'css', 'scss', 'less', 'graphql', 'proto', 'tf', 'hcl',
       'dockerfile', 'makefile', 'cmake'].includes(ext)) return 'code';
  if (['md', 'markdown'].includes(ext)) return 'text';
  // Also detect by filename (no extension)
  const filename = pathToCheck.split('/').pop()?.toLowerCase() || '';
  if (['dockerfile', 'makefile', 'rakefile', 'gemfile', 'procfile', '.gitignore', '.env'].includes(filename)) return 'code';
  // Detect HTML content (e.g. iframe, full HTML documents) when no file extension
  if (content && /^\s*<(!doctype|html|iframe|div|style)\b/i.test(content.trim())) return 'html';
  return 'text';
}

const CODE_LANG_MAP: Record<string, string> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx',
  py: 'python', java: 'java', c: 'c', cpp: 'cpp', h: 'c', hpp: 'cpp',
  cs: 'csharp', go: 'go', rs: 'rust', rb: 'ruby', php: 'php',
  swift: 'swift', kt: 'kotlin', scala: 'scala',
  sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell',
  sql: 'sql', r: 'r', lua: 'lua', perl: 'perl', pl: 'perl',
  yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'markup',
  json: 'json', css: 'css', scss: 'scss', less: 'less',
  graphql: 'graphql', proto: 'protobuf', tf: 'hcl', hcl: 'hcl',
  dockerfile: 'docker', makefile: 'makefile',
  md: 'markdown', txt: 'plain',
};

function detectLanguage(filePath?: string, title?: string): string {
  const pathToCheck = filePath || title;
  if (!pathToCheck) return 'plain';
  const ext = pathToCheck.toLowerCase().split('.').pop() || '';
  const filename = pathToCheck.split('/').pop()?.toLowerCase() || '';
  if (filename === 'dockerfile') return 'docker';
  if (filename === 'makefile') return 'makefile';
  return CODE_LANG_MAP[ext] || 'plain';
}

function createTab(title = 'Untitled', content = '', type: EditorTabType = 'text', filePath?: string, fileDataUrl?: string): EditorTab {
  const ext = filePath?.toLowerCase().split('.').pop() || '';
  // Default to preview for markdown/HTML files, or when content looks like markdown
  const isMarkdownExt = ext === 'md' || ext === 'markdown' || ext === 'html' || ext === 'htm';
  const looksLikeMarkdown = !filePath && content && (
    /^#{1,6}\s/m.test(content) ||   // Markdown headings
    /```mermaid/i.test(content) ||    // Mermaid diagrams
    /```\w+\n/m.test(content) ||      // Fenced code blocks
    /^\|.*\|$/m.test(content)         // Markdown tables
  );
  const defaultViewMode = (isMarkdownExt || looksLikeMarkdown) ? 'preview' : 'edit';
  return { id: generateTabId(), title, content, viewMode: defaultViewMode, type, filePath, fileDataUrl };
}

// ImageAttachment, Message, ToolExecution — imported from MessageList.tsx


interface FileAttachment {
  id: string;
  path: string;
  name: string;
}



interface ConversationMeta {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}


interface Config {
  model: string;
  baseUrl: string;
}


interface StreamChunk {
  type: 'text' | 'tool_use' | 'tool_result' | 'error' | 'done';
  conversationId?: string;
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
      chatStream: (messages: Message[], options?: { voiceMode?: boolean; conversationId?: string }) => void;
      abortStream: () => void;
      onStreamChunk: (callback: (chunk: StreamChunk) => void) => () => void;
      getConfig: () => Promise<Config>;
      discoverTools: () => Promise<McpTool[]>;
      refreshTools: () => Promise<McpTool[]>;
      onEditorSetContent: (callback: (data: { content: string; title: string; tabIndex?: number; type?: EditorTabType; filePath?: string; fileDataUrl?: string }) => void) => () => void;
      onEditorGetContent: (callback: () => void) => () => void;
      onEditorAppendContent: (callback: (data: { content: string }) => void) => () => void;
      sendEditorContent: (content: string, title: string, tabs?: { index: number; title: string; contentLength: number }[], activeTabIndex?: number) => void;
      saveConversation: (data: { id: string; messages: Message[]; timestamp: string }) => Promise<{ success: boolean; error?: string }>;
      loadConversation: (id?: string) => Promise<{ success: boolean; data?: { messages: Message[]; timestamp: string } | null; activeId?: string; index?: any; error?: string }>;
      clearConversation: (id?: string) => Promise<{ success: boolean; error?: string }>;
      listConversations: () => Promise<{ success: boolean; data?: { activeId: string; conversations: ConversationMeta[] }; error?: string }>;
      createConversation: (title?: string) => Promise<{ success: boolean; data?: { id: string; meta: ConversationMeta; index: { activeId: string; conversations: ConversationMeta[] } }; error?: string }>;
      switchConversation: (id: string) => Promise<{ success: boolean; data?: { messages: Message[]; timestamp: string }; error?: string }>;
      renameConversation: (id: string, newTitle: string) => Promise<{ success: boolean; error?: string }>;
      generateConversationTitle: (conversationId: string, userMessage: string, assistantMessage: string) => Promise<{ success: boolean; title?: string; error?: string }>;

      deleteConversation: (id: string) => Promise<{ success: boolean; data?: { activeId: string; conversations: ConversationMeta[] }; error?: string }>;
      onFullscreenChange: (callback: (isFullscreen: boolean) => void) => () => void;
      getFilePath: (file: File) => string;
      editorPopOut: (data: { tabs: EditorTab[]; activeTabId: string }) => Promise<{ success: boolean; error?: string }>;
      editorPopIn: () => Promise<{ success: boolean; content?: string; title?: string; error?: string }>;
      onEditorPoppedIn: (callback: (data?: { tabs: EditorTab[]; activeTabId: string }) => void) => () => void;
      onEditorExternalContentUpdated: (callback: (data: { content: string; title: string }) => void) => () => void;
      onEditorTabsSync: (callback: (data: { tabs: EditorTab[]; activeTabId: string }) => void) => () => void;
      // Setup / first-run
      getSetupStatus: () => Promise<{ needsSetup: boolean; settingsPath: string }>;
      openSettingsFile: () => Promise<boolean>;
      reloadSettings: () => Promise<{ success: boolean; needsSetup: boolean }>;
      getSettingsInfo: () => Promise<{ avatarName: string; userName: string; aiModel: string }>;
      // Voice / Whisper
      voiceCheckAvailable: () => Promise<boolean>;
      voiceTranscribe: (audioData: ArrayBuffer, format: string) => Promise<{ success: boolean; text?: string; error?: string }>;
      // TTS events (mic muting during speech)
      onTtsStart: (callback: () => void) => () => void;
      onTtsStop: (callback: () => void) => () => void;
      // A2A events (incoming agent messages)
      onA2AMessage: (callback: (data: { senderName: string; text: string; type: 'incoming' | 'response'; taskId?: string; senderUrl?: string }) => void) => () => void;
      sendA2AReply: (taskId: string, replyText: string) => Promise<{ success: boolean }>;
      sendA2ANewMessage: (url: string, message: string) => Promise<{ success: boolean; response?: string; senderName?: string }>;
      // Workspace: Tasks & Projects
      workspaceListTasks: () => Promise<{ success: boolean; tasks?: TaskMeta[]; error?: string }>;
      workspaceGetTask: (id: string) => Promise<{ success: boolean; task?: any; error?: string }>;
      workspaceCreateTask: (params: { title: string; body?: string; projectId?: string }) => Promise<{ success: boolean; task?: any; error?: string }>;
      workspaceUpdateTask: (params: { id: string; title?: string; status?: string; body?: string }) => Promise<{ success: boolean; task?: any; error?: string }>;
      workspaceDeleteTask: (id: string) => Promise<{ success: boolean; error?: string }>;
      workspaceListProjects: () => Promise<{ success: boolean; projects?: ProjectMeta[]; error?: string }>;
      workspaceGetProject: (id: string) => Promise<{ success: boolean; project?: any; error?: string }>;
      workspaceCreateProject: (params: { title: string; body?: string }) => Promise<{ success: boolean; project?: any; error?: string }>;
      workspaceUpdateProject: (params: { id: string; title?: string; status?: string; body?: string }) => Promise<{ success: boolean; project?: any; error?: string }>;
      workspaceDeleteProject: (id: string) => Promise<{ success: boolean; error?: string }>;
      workspaceMoveTaskToProject: (taskId: string, projectId: string) => Promise<{ success: boolean; error?: string }>;
      workspaceDetachTaskFromProject: (taskId: string) => Promise<{ success: boolean; error?: string }>;


    };
  }
}

// ─── Tab Bar Component (shared between inline & pop-out) ─────────────
function TabBar({ tabs, activeTabId, onSelectTab, onCloseTab, onReorder, onNewTab }: {
  tabs: EditorTab[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onNewTab: () => void;
}) {
  const dragIndexRef = useRef<number | null>(null);

  const handleDragStart = (e: React.DragEvent, index: number) => {
    dragIndexRef.current = index;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
    (e.currentTarget as HTMLElement).classList.add('dragging');
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = (e: React.DragEvent, toIndex: number) => {
    e.preventDefault();
    const fromIndex = dragIndexRef.current;
    if (fromIndex !== null && fromIndex !== toIndex) {
      onReorder(fromIndex, toIndex);
    }
    dragIndexRef.current = null;
  };

  const handleDragEnd = (e: React.DragEvent) => {
    (e.currentTarget as HTMLElement).classList.remove('dragging');
    dragIndexRef.current = null;
  };

  return (
    <div className="editor-tab-bar">
      {tabs.map((tab, index) => (
        <div
          key={tab.id}
          className={`editor-tab-item ${tab.id === activeTabId ? 'active' : ''}`}
          draggable
          onDragStart={(e) => handleDragStart(e, index)}
          onDragOver={handleDragOver}
          onDrop={(e) => handleDrop(e, index)}
          onDragEnd={handleDragEnd}
          onClick={() => onSelectTab(tab.id)}
          title={tab.title || 'Untitled'}
        >
          <span className="editor-tab-title">{tab.title || 'Untitled'}</span>
          <button
            className="editor-tab-close"
            onClick={(e) => { e.stopPropagation(); onCloseTab(tab.id); }}
            title="Close tab"
          >
            ×
          </button>
        </div>
      ))}
      <button className="editor-tab-new" onClick={onNewTab} title="New tab">
        +
      </button>
    </div>
  );
}

// ─── Editor Content Pane (shared between inline & pop-out) ───────────
// ─── Error Boundary for Editor Content ──────────────────────────────
class EditorErrorBoundary extends React.Component<
  { children: React.ReactNode; tabId: string; tabTitle: string },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('[EditorErrorBoundary] Caught error in tab:', this.props.tabTitle, error, errorInfo);
  }
  componentDidUpdate(prevProps: any) {
    // Reset error state when switching tabs
    if (prevProps.tabId !== this.props.tabId) {
      this.setState({ hasError: false, error: null });
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 20, color: '#ff6b6b', fontFamily: 'monospace' }}>
          <h3>⚠️ Error rendering tab: {this.props.tabTitle}</h3>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{this.state.error?.message}</pre>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 10, opacity: 0.7 }}>{this.state.error?.stack}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}


function EditorContent({ tab, onContentChange, onTitleChange, onViewModeChange }: {
  tab: EditorTab;
  onContentChange: (content: string) => void;
  onTitleChange: (title: string) => void;
  onViewModeChange: (mode: 'edit' | 'preview') => void;
}) {
  // For non-text types, render a specialised viewer
  if (tab.type === 'pdf' && (tab.filePath || tab.fileDataUrl)) {
    const pdfSrc = tab.fileDataUrl || `local-file://${tab.filePath}`;
    return (
      <PdfViewer
        src={pdfSrc}
        title={tab.title}
        filePath={tab.filePath}
      />
    );
  }

  if (tab.type === 'image' && (tab.filePath || tab.fileDataUrl)) {
    const imgSrc = tab.fileDataUrl || `local-file://${tab.filePath}`;
    return (
      <>
        <div className="editor-header">
          <span className="editor-title-label" title={tab.filePath}>{tab.title}</span>
        </div>
        <div className="editor-image-viewer">
          <img src={imgSrc} alt={tab.title} />
        </div>
      </>
    );
  }

  if (tab.type === 'html') {
    // File-backed HTML: load via src
    if (tab.filePath || tab.fileDataUrl) {
      const htmlSrc = tab.fileDataUrl || `local-file://${tab.filePath}`;
      return (
        <>
          <div className="editor-header">
            <span className="editor-title-label" title={tab.filePath}>{tab.title}</span>
          </div>
          <iframe
            className="editor-file-viewer"
            src={htmlSrc}
            sandbox="allow-same-origin"
            title={tab.title}
          />
        </>
      );
    }
    // Inline HTML content: check if it's just a single iframe tag pointing to a URL
    // If so, use src directly (srcdoc creates a nested iframe which gets blocked)
    const iframeSrcMatch = tab.content.trim().match(/^<iframe\s[^>]*src=["']([^"']+)["'][^>]*>/i);
    if (iframeSrcMatch) {
      return (
        <>
          <div className="editor-header">
            <span className="editor-title-label">{tab.title}</span>
          </div>
          <iframe
            className="editor-file-viewer"
            src={iframeSrcMatch[1]}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            title={tab.title}
          />
        </>
      );
    }
    // Complex HTML content: render via srcdoc
    return (
      <>
        <div className="editor-header">
          <span className="editor-title-label">{tab.title}</span>
        </div>
        <iframe
          className="editor-file-viewer"
          srcDoc={tab.content}
          sandbox="allow-scripts allow-same-origin"
          title={tab.title}
        />
      </>
    );
  }

  if (tab.type === 'notebook') {
    try {
      JSON.parse(tab.content); // validate JSON
      return <NotebookEditor content={tab.content} filePath={tab.filePath} />;
    } catch {
      // Fall through to code view if JSON parse fails
    }
  }


  if (tab.type === 'code') {
    const safeContent = tab.content || '';
    const language = detectLanguage(tab.filePath, tab.title);
    const grammar = Prism.languages[language] || Prism.languages.plain;
    let highlighted: string;
    try {
      highlighted = grammar
        ? Prism.highlight(safeContent, grammar, language)
        : safeContent.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    } catch (e) {
      console.warn('Prism highlight fallback for language:', language);
      highlighted = safeContent.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    // Inline colors directly on token spans to bypass CSS issues
    const tokenColors: Record<string, string> = {
      'keyword': '#cc99cd',
      'string': '#7ec699',
      'comment': '#999',
      'function': '#f08d49',
      'number': '#f99157',
      'operator': '#67cdcc',
      'class-name': '#e2777a',
      'punctuation': '#ccc',
      'boolean': '#f99157',
      'builtin': '#e2777a',
      'property': '#f8c555',
      'tag': '#e2777a',
      'attr-name': '#e2777a',
      'attr-value': '#7ec699',
      'decorator': '#f8c555',
      'parameter': '#ccc',
      'template-string': '#7ec699',
      'interpolation': '#f8c555',
    };
    // Replace <span class="token keyword"> with <span class="token keyword" style="color:#cc99cd">
    highlighted = highlighted.replace(
      /<span class="token ([^"]+)">/g,
      (match, classes) => {
        const primaryClass = classes.split(' ')[0];
        const color = tokenColors[primaryClass] || tokenColors[classes] || '';
        return color ? `<span class="token ${classes}" style="color:${color}">` : match;
      }
    );
    const lines = safeContent.split('\n');
    return (
      <>
        <div className="editor-header">
          <span className="editor-title-label" title={tab.filePath || tab.title}>{tab.title}</span>
          <span className="editor-code-language">{language}</span>
        </div>
        <div className="editor-code-viewer">
          <div className="editor-code-gutter">
            {lines.map((_, i) => (
              <div key={i} className="editor-code-line-number">{i + 1}</div>
            ))}
          </div>
          <pre className="editor-code-content">
            <code
              className={`language-${language}`}
              dangerouslySetInnerHTML={{ __html: highlighted }}
            />
          </pre>
        </div>
      </>
    );
  }

  // Default: text editor with Edit/Preview toggle
  return (
    <>
      <div className="editor-header">
        <input
          type="text"
          className="editor-title-input"
          value={tab.title}
          onChange={(e) => onTitleChange(e.target.value)}
          placeholder="Document title..."
        />
        <div className="editor-tabs">
          <button
            className={`editor-tab ${tab.viewMode === 'edit' ? 'active' : ''}`}
            onClick={() => onViewModeChange('edit')}
          >
            Edit
          </button>
          <button
            className={`editor-tab ${tab.viewMode === 'preview' ? 'active' : ''}`}
            onClick={() => onViewModeChange('preview')}
          >
            Preview
          </button>
        </div>
      </div>
      {tab.viewMode === 'edit' ? (
        <textarea
          className="editor-textarea"
          value={tab.content}
          onChange={(e) => onContentChange(e.target.value)}
          placeholder="Start typing or ask the assistant to create content here..."
        />
      ) : (
        <div className="editor-preview">
          {tab.content ? (
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeRaw, rehypeKatex]} components={markdownComponents}>
              {tab.content}
            </ReactMarkdown>
          ) : (
            <p className="editor-preview-empty">Nothing to preview</p>
          )}
        </div>
      )}
    </>
  );
}

// ─── Pop-out Editor Window ──────────────────────────────────────────
function EditorWindow() {
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTabId, setActiveTabId] = useState('');
  const tabsRef = useRef(tabs);
  const activeTabIdRef = useRef(activeTabId);

  useEffect(() => {
    tabsRef.current = tabs;
    activeTabIdRef.current = activeTabId;
    // Expose for main process to read before window close
    (window as any).__editorGetTabs = () => ({
      tabs: tabsRef.current,
      activeTabId: activeTabIdRef.current,
    });
  }, [tabs, activeTabId]);

  const activeTab = tabs.find(t => t.id === activeTabId) || tabs[0] || null;

  // Helper to update a specific tab
  const updateTab = useCallback((tabId: string, updates: Partial<EditorTab>) => {
    setTabs(prev => prev.map(t => t.id === tabId ? { ...t, ...updates } : t));
  }, []);

  useEffect(() => {
    // Listen for initial tabs sync (sent when pop-out window loads)
    const unsubscribeTabsSync = window.api.onEditorTabsSync((data) => {
      if (data.tabs.length > 0) {
        setTabs(data.tabs);
        setActiveTabId(data.activeTabId);
      }
    });

    // Listen for set content commands (LLM tool calls)
    const unsubscribeSet = window.api.onEditorSetContent((data) => {
      const tabType = data.type || detectTabType(data.filePath, data.title, data.content);
      setTabs(prev => {
        const currentActiveId = activeTabIdRef.current || prev[0]?.id;
        
        // If no tabs exist, always create a new one
        if (prev.length === 0) {
          const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl);
          setActiveTabId(newTab.id);
          return [newTab];
        }
        
        // If tabIndex is specified, directly update that tab
        if (data.tabIndex !== undefined && data.tabIndex >= 0 && data.tabIndex < prev.length) {
          const targetTab = prev[data.tabIndex];
          setActiveTabId(targetTab.id);
          return prev.map((t, i) => i === data.tabIndex ? { ...t, content: data.content, title: data.title !== 'Untitled' ? data.title : t.title, type: tabType, filePath: data.filePath || t.filePath, fileDataUrl: data.fileDataUrl || t.fileDataUrl } : t);
        }
        
        // For file-backed tabs, match by filePath
        if (data.filePath) {
          const existing = prev.find(t => t.filePath === data.filePath);
          if (existing) {
            setActiveTabId(existing.id);
            return prev.map(t => t.id === existing.id ? { ...t, content: data.content, title: data.title, type: tabType, filePath: data.filePath, fileDataUrl: data.fileDataUrl } : t);
          }
          const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl);
          setActiveTabId(newTab.id);
          return [...prev, newTab];
        }
        
        const isUntitled = !data.title || data.title === 'Untitled';
        
        if (isUntitled && currentActiveId) {
          return prev.map(t => t.id === currentActiveId ? { ...t, content: data.content, type: tabType, fileDataUrl: data.fileDataUrl } : t);
        }
        
        const existing = prev.find(t => t.title === data.title);
        if (existing) {
          setActiveTabId(existing.id);
          return prev.map(t => t.id === existing.id ? { ...t, content: data.content, title: data.title, type: tabType, fileDataUrl: data.fileDataUrl } : t);
        }
        
        const activeTab = prev.find(t => t.id === currentActiveId);
        if (activeTab && (!activeTab.title || activeTab.title === 'Untitled') && !activeTab.content) {
          return prev.map(t => t.id === currentActiveId ? { ...t, content: data.content, title: data.title, type: tabType, fileDataUrl: data.fileDataUrl } : t);
        }
        
        const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl);
        setActiveTabId(newTab.id);
        return [...prev, newTab];
      });
    });

    // Listen for get content requests
    const unsubscribeGet = window.api.onEditorGetContent(() => {
      const tabs = tabsRef.current;
      const tab = tabs.find(t => t.id === activeTabIdRef.current) || tabs[0];
      const activeIndex = tabs.findIndex(t => t.id === activeTabIdRef.current);
      const tabList = tabs.map((t, i) => ({
        index: i,
        title: t.title || 'Untitled',
        contentLength: t.content.length,
      }));
      if (tab) {
        window.api.sendEditorContent(tab.content, tab.title, tabList, activeIndex >= 0 ? activeIndex : 0);
      } else {
        window.api.sendEditorContent('', 'Untitled', tabList, 0);
      }
    });

    // Listen for append content commands
    const unsubscribeAppend = window.api.onEditorAppendContent((data) => {
      setTabs(prev => prev.map(t =>
        t.id === activeTabIdRef.current ? { ...t, content: t.content + data.content } : t
      ));
    });

    return () => {
      unsubscribeTabsSync();
      unsubscribeSet();
      unsubscribeGet();
      unsubscribeAppend();
    };
  }, []);

  const handleCloseTab = useCallback((tabId: string) => {
    setTabs(prev => {
      const newTabs = prev.filter(t => t.id !== tabId);
      if (activeTabIdRef.current === tabId) {
        setActiveTabId(newTabs.length > 0 ? newTabs[newTabs.length - 1].id : '');
      }
      return newTabs;
    });
  }, []);

  const handleReorder = useCallback((fromIndex: number, toIndex: number) => {
    setTabs(prev => {
      const newTabs = [...prev];
      const [moved] = newTabs.splice(fromIndex, 1);
      newTabs.splice(toIndex, 0, moved);
      return newTabs;
    });
  }, []);

  const handleNewTab = useCallback(() => {
    const newTab = createTab();
    setTabs(prev => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, []);

  return (
    <div className="editor-window">
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={setActiveTabId}
        onCloseTab={handleCloseTab}
        onReorder={handleReorder}
        onNewTab={handleNewTab}
      />
      {activeTab ? (
        <EditorErrorBoundary tabId={activeTab.id} tabTitle={activeTab.title}>
          <EditorContent
            tab={activeTab}
            onContentChange={(content) => updateTab(activeTab.id, { content })}
            onTitleChange={(title) => updateTab(activeTab.id, { title })}
            onViewModeChange={(viewMode) => updateTab(activeTab.id, { viewMode })}
          />
        </EditorErrorBoundary>
      ) : null}
    </div>
  );
}

// A2AReplyInput moved to MessageList.tsx


function App() {
  // Check if this is a pop-out editor window
  const isEditorMode = new URLSearchParams(window.location.search).get('mode') === 'editor';

  if (isEditorMode) {
    return <EditorWindow />;
  }

  const [messages, setMessages] = useState<Message[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string>('');
  const [conversationList, setConversationList] = useState<ConversationMeta[]>([]);
  const [showConversationList, setShowConversationList] = useState(false);
  // Workspace state: active task/project tracking
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [showProjectView, setShowProjectView] = useState(false);
  const [showWorkspaceNav, setShowWorkspaceNav] = useState(true);
  const [workspaceRefreshKey, setWorkspaceRefreshKey] = useState(0);
  const bumpWorkspaceRefresh = useCallback(() => setWorkspaceRefreshKey(k => k + 1), []);

  // Tracks which conversations are actively streaming (for UI indicators)
  const [streamingConversationIds, setStreamingConversationIds] = useState<Set<string>>(new Set());

  // Setup / first-run state
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null); // null = loading
  const [settingsPath, setSettingsPath] = useState('');
  const [avatarName, setAvatarName] = useState('AZ-Avatar');
  const [setupReloading, setSetupReloading] = useState(false);

  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [copiedMessageIndex, setCopiedMessageIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [activeTools, setActiveTools] = useState<ToolExecution[]>([]);
  const [availableTools, setAvailableTools] = useState<McpTool[]>([]);
  const [showToolsModal, setShowToolsModal] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [showToolExecutions, setShowToolExecutions] = useState(() => {
    // Load preference from localStorage, default to false
    const saved = localStorage.getItem('showToolExecutions');
    return saved ? JSON.parse(saved) : false;
  });

  // Artifact editor state (multi-tab)
  const [editorVisible, setEditorVisible] = useState(false);
  const [editorTabs, setEditorTabs] = useState<EditorTab[]>([]);
  const [activeTabId, setActiveTabId] = useState('');
  const [editorPoppedOut, setEditorPoppedOut] = useState(false);
  // Horizontal resize state for editor panel
  const [editorWidthPercent, setEditorWidthPercent] = useState(50);
  const isResizingRef = useRef(false);
  const mainContentRef = useRef<HTMLDivElement>(null);
  // Horizontal resize state for navigator panel
  const [navWidthPx, setNavWidthPx] = useState(280);
  const isResizingNavRef = useRef(false);





  // Skills modal state
  const [showSkills, setShowSkills] = useState(false);
  const [skillsList, setSkillsList] = useState<any[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [skillEditContent, setSkillEditContent] = useState('');
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillView, setSkillView] = useState<'list' | 'view' | 'edit'>('list');
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({ 'personal': true, 'built-in': true, 'enterprise': true });


  // Image attachments state
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);
  const [pendingFiles, setPendingFiles] = useState<FileAttachment[]>([]);


  // Fullscreen state (for header padding adjustment)
  const [isFullscreen, setIsFullscreen] = useState(false);

  const chatContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamingContentRef = useRef('');
  const activeConversationIdRef = useRef('');
  const conversationListRef = useRef<ConversationMeta[]>([]);

  // Per-conversation streaming state (allows background streaming when user switches chats)
  const streamingContentMapRef = useRef<Map<string, string>>(new Map());
  const activeToolsMapRef = useRef<Map<string, ToolExecution[]>>(new Map());
  const streamingConversationsRef = useRef<Set<string>>(new Set());
  const messagesMapRef = useRef<Map<string, Message[]>>(new Map());
  const editorTabsRef = useRef<EditorTab[]>([]);
  const activeTabIdRef = useRef('');
  const pendingActiveTabIdRef = useRef<string | null>(null);
  const voiceAutoSendPendingRef = useRef(false);

  // Keep refs in sync with state
  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);
  useEffect(() => {
    conversationListRef.current = conversationList;
  }, [conversationList]);

  // Load config and discover tools on mount
  useEffect(() => {
    // Check if first-run setup is needed
    window.api.getSetupStatus().then(status => {
      setNeedsSetup(status.needsSetup);
      setSettingsPath(status.settingsPath);
    }).catch(() => {
      setNeedsSetup(false); // If the IPC fails, proceed normally
    });

    // Load avatar name from settings
    window.api.getSettingsInfo().then(info => {
      if (info.avatarName) setAvatarName(info.avatarName);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    // Don't load config/tools/conversations if setup is needed
    if (needsSetup !== false) return;

    window.api.getConfig().then(setConfig);
    window.api.discoverTools().then(tools => {
      setAvailableTools(tools);
      console.log('Discovered tools:', tools);
    }).catch(err => {
      console.error('Failed to discover tools:', err);
    });

    // Restore active conversation from multi-conversation store
    window.api.loadConversation().then(result => {
      if (result.success) {
        if (result.activeId) setActiveConversationId(result.activeId);
        if (result.index?.conversations) setConversationList(result.index.conversations);
        if (result.data && result.data.messages.length > 0) {
          console.log('Restored conversation from', result.data.timestamp, `(${result.data.messages.length} messages)`);
          setMessages(result.data.messages);
        }
      }
    }).catch(err => {
      console.error('Failed to restore conversation:', err);
    });
  }, [needsSetup]);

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

  // Auto-save conversation whenever messages change, and keep messagesMapRef in sync
  useEffect(() => {
    if (messages.length > 0 && activeConversationId) {
      // Keep the map in sync so background streaming has the latest messages
      messagesMapRef.current.set(activeConversationId, messages);
      window.api.saveConversation({
        id: activeConversationId,
        messages,
        timestamp: new Date().toISOString(),
      }).catch(err => {
        console.error('Failed to save conversation:', err);
      });
    }
  }, [messages, activeConversationId]);

  // Handle streaming responses — routes chunks to the correct conversation
  // even if the user is viewing a different conversation (background streaming)
  useEffect(() => {
    const unsubscribe = window.api.onStreamChunk((chunk: StreamChunk) => {
      const chunkConvId = chunk.conversationId || activeConversationIdRef.current;
      const isActiveConv = chunkConvId === activeConversationIdRef.current;

      if (chunk.type === 'text' && chunk.content) {
        // Accumulate text in the per-conversation map
        const prev = streamingContentMapRef.current.get(chunkConvId) || '';
        streamingContentMapRef.current.set(chunkConvId, prev + chunk.content);
        // Also update the legacy ref (used by active conversation)
        if (isActiveConv) {
          streamingContentRef.current = streamingContentMapRef.current.get(chunkConvId) || '';
          setStreamingContent(streamingContentRef.current);
        }
      } else if (chunk.type === 'tool_use' && chunk.tool) {
        const prevTools = activeToolsMapRef.current.get(chunkConvId) || [];
        const newTool: ToolExecution = {
          id: chunk.tool!.id,
          name: chunk.tool!.name,
          input: chunk.tool!.input,
          status: 'executing'
        };
        activeToolsMapRef.current.set(chunkConvId, [...prevTools, newTool]);
        if (isActiveConv) {
          setActiveTools(activeToolsMapRef.current.get(chunkConvId) || []);
        }
      } else if (chunk.type === 'tool_result' && chunk.tool_result) {
        const prevTools = activeToolsMapRef.current.get(chunkConvId) || [];
        const updatedTools = prevTools.map(t =>
          t.id === chunk.tool_result!.tool_use_id
            ? {
                ...t,
                status: (chunk.tool_result!.is_error ? 'failed' : 'completed') as ToolExecution['status'],
                result: chunk.tool_result!.content,
                error: chunk.tool_result!.is_error ? String(chunk.tool_result!.content) : undefined
              }
            : t
        );
        activeToolsMapRef.current.set(chunkConvId, updatedTools);
        // Refresh navigator when AI workspace tools complete
        const completedTool = prevTools.find(t => t.id === chunk.tool_result!.tool_use_id);
        if (completedTool?.name?.startsWith('workspace_') && !chunk.tool_result!.is_error) {
          bumpWorkspaceRefresh();
        }
        if (isActiveConv) {
          setActiveTools(updatedTools);
        }
      } else if (chunk.type === 'error') {
        streamingConversationsRef.current.delete(chunkConvId);
        streamingContentMapRef.current.delete(chunkConvId);
        activeToolsMapRef.current.delete(chunkConvId);
        setStreamingConversationIds(prev => {
          const next = new Set(prev);
          next.delete(chunkConvId);
          return next;
        });
        if (isActiveConv) {
          setError(chunk.error || 'An error occurred');
          setIsLoading(false);
          streamingContentRef.current = '';
          setStreamingContent('');
        }
      } else if (chunk.type === 'done') {
        const finalContent = streamingContentMapRef.current.get(chunkConvId) || '';
        // Clean up streaming state for this conversation
        streamingConversationsRef.current.delete(chunkConvId);
        streamingContentMapRef.current.delete(chunkConvId);
        setStreamingConversationIds(prev => {
          const next = new Set(prev);
          next.delete(chunkConvId);
          return next;
        });

        if (isActiveConv) {
          // Active conversation — update UI state directly
          if (finalContent) {
            setMessages(prev => [
              ...prev,
              { role: 'assistant', content: finalContent }
            ]);
          }
          streamingContentRef.current = '';
          setStreamingContent('');
          setTimeout(() => {
            setActiveTools([]);
            activeToolsMapRef.current.delete(chunkConvId);
          }, 2000);
          setIsLoading(false);
        } else {
          // Background conversation — append message to cached messages and save to disk
          const cachedMessages = messagesMapRef.current.get(chunkConvId) || [];
          if (finalContent) {
            const updatedMessages = [...cachedMessages, { role: 'assistant' as const, content: finalContent }];
            messagesMapRef.current.set(chunkConvId, updatedMessages);
            // Persist to disk so it's there when user switches back
            window.api.saveConversation({
              id: chunkConvId,
              messages: updatedMessages,
              timestamp: new Date().toISOString(),
            }).catch(err => console.error('Failed to save background conversation:', err));
          }
          activeToolsMapRef.current.delete(chunkConvId);
        }

        // Auto-generate conversation title after first assistant response
        if (finalContent && chunkConvId) {
          // Find the conversation in the list and check if it still has the default title
          const convMeta = conversationListRef.current.find(c => c.id === chunkConvId);
          if (convMeta && convMeta.title === 'New Chat') {
            // Get the first user message from the messages map
            const convMessages = messagesMapRef.current.get(chunkConvId) || [];
            const firstUserMsg = convMessages.find(m => m.role === 'user');
            if (firstUserMsg) {
              window.api.generateConversationTitle(
                chunkConvId,
                String(firstUserMsg.content),
                finalContent
              ).then(result => {
                if (result.success && result.title) {
                  setConversationList(prev =>
                    prev.map(c => c.id === chunkConvId ? { ...c, title: result.title! } : c)
                  );
                }
              }).catch(err => console.error('Failed to generate title:', err));
            }
          }
        }
      }
    });

    return unsubscribe;
  }, []);

  // Handle incoming A2A (agent-to-agent) messages — show as chat messages
  useEffect(() => {
    const unsubscribe = window.api.onA2AMessage((data) => {
      if (data.type === 'incoming' && data.taskId) {
        // Incoming message — render as a message from the remote person
        setMessages(prev => [
          ...prev,
          {
            role: 'assistant',
            content: data.text,
            a2aTaskId: data.taskId,
            a2aSenderName: data.senderName,
            a2aReplied: false,
          }
        ]);
      } else if (data.type === 'response') {
        // Our reply was sent — mark the task as replied and show our reply as a "user" message
        if (data.taskId) {
          setMessages(prev => prev.map(m =>
            m.a2aTaskId === data.taskId ? { ...m, a2aReplied: true } : m
          ));
        }
        setMessages(prev => [
          ...prev,
          { role: 'user', content: data.text }
        ]);
      } else if (data.type === 'incoming' && data.senderUrl) {
        // Response from a remote agent via a2a_send_message tool — includes senderUrl for continued conversation
        setMessages(prev => [
          ...prev,
          {
            role: 'assistant',
            content: data.text,
            a2aSenderName: data.senderName,
            a2aSenderUrl: data.senderUrl,
          }
        ]);
      } else {
        // Fallback for messages without taskId or senderUrl
        setMessages(prev => [
          ...prev,
          {
            role: data.type === 'incoming' ? 'assistant' : 'user',
            content: data.text,
            a2aSenderName: data.type === 'incoming' ? data.senderName : undefined,
          }
        ]);
      }
    });
    return unsubscribe;
  }, []);

  // Keep refs in sync with state
  useEffect(() => {
    editorTabsRef.current = editorTabs;
    activeTabIdRef.current = activeTabId || (editorTabs[0]?.id ?? '');
    // Check for pending active tab activation (set by IPC callbacks)
    if (pendingActiveTabIdRef.current) {
      const pendingId = pendingActiveTabIdRef.current;
      pendingActiveTabIdRef.current = null;
      // Only activate if the tab exists in current tabs
      if (editorTabs.some(t => t.id === pendingId) && pendingId !== activeTabId) {
        setActiveTabId(pendingId);
      }
    }
  }, [editorTabs, activeTabId]);

  // Handle editor IPC events (mount once)
  useEffect(() => {
    // Listen for set content commands from main process
    // Routes by title: finds existing tab with same title, or creates a new one
    // If title is empty/Untitled, updates the currently active tab
    const unsubscribeSet = window.api.onEditorSetContent((data) => {
      const tabType = data.type || detectTabType(data.filePath, data.title, data.content);
      setEditorTabs(prev => {
        const currentActiveId = activeTabIdRef.current || prev[0]?.id;
        
        // If no tabs exist, always create a new one
        if (prev.length === 0) {
          const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl);
          pendingActiveTabIdRef.current = newTab.id;
          return [newTab];
        }
        
        // If tabIndex is specified, directly update that tab
        if (data.tabIndex !== undefined && data.tabIndex >= 0 && data.tabIndex < prev.length) {
          const targetTab = prev[data.tabIndex];
          pendingActiveTabIdRef.current = targetTab.id;
          return prev.map((t, i) => i === data.tabIndex ? { ...t, content: data.content, title: data.title !== 'Untitled' ? data.title : t.title, type: tabType, filePath: data.filePath || t.filePath, fileDataUrl: data.fileDataUrl || t.fileDataUrl } : t);
        }
        
        // For file-backed tabs, match by filePath
        if (data.filePath) {
          const existing = prev.find(t => t.filePath === data.filePath);
          if (existing) {
            pendingActiveTabIdRef.current = existing.id;
            return prev.map(t => t.id === existing.id ? { ...t, content: data.content, title: data.title, type: tabType, filePath: data.filePath, fileDataUrl: data.fileDataUrl } : t);
          }
          const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl);
          pendingActiveTabIdRef.current = newTab.id;
          return [...prev, newTab];
        }
        
        const isUntitled = !data.title || data.title === 'Untitled';
        
        // If title is "Untitled" or empty, update the active tab in-place
        if (isUntitled && currentActiveId) {
          return prev.map(t => t.id === currentActiveId ? { ...t, content: data.content, type: tabType, fileDataUrl: data.fileDataUrl } : t);
        }
        
        // Look for existing tab with the same title
        const existing = prev.find(t => t.title === data.title);
        if (existing) {
          // Update existing tab and activate it
          pendingActiveTabIdRef.current = existing.id;
          return prev.map(t => t.id === existing.id ? { ...t, content: data.content, title: data.title, type: tabType, fileDataUrl: data.fileDataUrl } : t);
        }
        
        // No match — check if the active tab is untitled AND empty, reuse it
        const activeTab = prev.find(t => t.id === currentActiveId);
        if (activeTab && (!activeTab.title || activeTab.title === 'Untitled') && !activeTab.content) {
          // Reuse the empty untitled active tab
          return prev.map(t => t.id === currentActiveId ? { ...t, content: data.content, title: data.title, type: tabType, fileDataUrl: data.fileDataUrl } : t);
        }
        
        // Create new tab
        const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl);
        pendingActiveTabIdRef.current = newTab.id;
        return [...prev, newTab];
      });
      setEditorVisible(true);
    });

    // Listen for get content requests - returns the active tab's content + all tab info
    const unsubscribeGet = window.api.onEditorGetContent(() => {
      const tabs = editorTabsRef.current;
      const aId = activeTabIdRef.current;
      const tab = tabs.find(t => t.id === aId) || tabs[0];
      const activeIndex = tabs.findIndex(t => t.id === aId);
      const tabList = tabs.map((t, i) => ({
        index: i,
        title: t.title || 'Untitled',
        contentLength: t.content.length,
      }));
      if (tab) {
        window.api.sendEditorContent(tab.content, tab.title, tabList, activeIndex >= 0 ? activeIndex : 0);
      } else {
        window.api.sendEditorContent('', 'Untitled', tabList, 0);
      }
    });

    // Listen for append content commands - appends to the active tab
    const unsubscribeAppend = window.api.onEditorAppendContent((data) => {
      setEditorTabs(prev => prev.map(t =>
        t.id === activeTabIdRef.current ? { ...t, content: t.content + data.content } : t
      ));
      setEditorVisible(true);
    });

    // Listen for editor window being closed (popped back in)
    const unsubscribePoppedIn = window.api.onEditorPoppedIn((data) => {
      setEditorPoppedOut(false);
      if (data && data.tabs && data.tabs.length > 0) {
        setEditorTabs(data.tabs);
        setActiveTabId(data.activeTabId);
      }
      setEditorVisible(true); // Restore inline editor when external window closes
    });

    // Keep main window state in sync when LLM updates content in popped-out editor
    const unsubscribeExternalUpdate = window.api.onEditorExternalContentUpdated((data) => {
      // When popped out, the LLM still sends set_editor_content through main window too
      // This keeps our tab state synced
      setEditorTabs(prev => {
        const existing = prev.find(t => t.title === data.title);
        if (existing) {
          return prev.map(t => t.id === existing.id ? { ...t, content: data.content, title: data.title } : t);
        }
        const newTab = createTab(data.title || 'Untitled', data.content);
        return [...prev, newTab];
      });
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

  const handleCopyMessage = useCallback((content: string, index: number) => {
    navigator.clipboard.writeText(content).then(() => {
      setCopiedMessageIndex(index);
      setTimeout(() => setCopiedMessageIndex(null), 2000);
    });
  }, []);

  // Stable A2A callbacks for MessageList
  const handleA2AReply = useCallback(async (taskId: string, text: string) => {
    await window.api.sendA2AReply(taskId, text);
  }, []);

  const handleA2ANewMessage = useCallback(async (url: string, text: string) => {
    await window.api.sendA2ANewMessage(url, text);
  }, []);

  const handleAddMessage = useCallback((message: Message) => {
    setMessages(prev => [...prev, message]);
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

    // Register this conversation as actively streaming
    const convId = activeConversationId || '';
    if (convId) {
      streamingConversationsRef.current.add(convId);
      streamingContentMapRef.current.set(convId, '');
      activeToolsMapRef.current.set(convId, []);
      messagesMapRef.current.set(convId, newMessages);
      setStreamingConversationIds(prev => new Set(prev).add(convId));
    }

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
    window.api.chatStream(messagesToSend, { voiceMode: voiceMode || undefined, conversationId: activeConversationId || undefined });
  }, [input, isLoading, messages, pendingImages, pendingFiles, voiceMode, activeConversationId]);

  // Auto-send voice transcripts: when VoiceInput triggers onAutoSend,
  // set the input and flag, then this effect fires handleSubmit on the next render.
  useEffect(() => {
    if (voiceAutoSendPendingRef.current && input.trim() && !isLoading) {
      voiceAutoSendPendingRef.current = false;
      handleSubmit();
    }
  }, [input, isLoading, handleSubmit]);

  const handleNewChat = useCallback(async () => {
    // Create a new conversation without confirmation prompt
    try {
      const result = await window.api.createConversation();
      if (result.success && result.data) {
        setActiveConversationId(result.data.id);
        setConversationList(result.data.index.conversations);
        setMessages([]);
        setInput('');
        setPendingImages([]);
        setPendingFiles([]);
        setError(null);
        setStreamingContent('');
        streamingContentRef.current = '';
        setActiveTools([]);
      }
    } catch (err) {
      console.error('Failed to create new conversation:', err);
    }
  }, []);

  const handleSwitchConversation = useCallback(async (id: string) => {
    try {
      // Before switching away, cache current conversation's messages for background streaming
      const currentConvId = activeConversationIdRef.current;
      if (currentConvId && streamingConversationsRef.current.has(currentConvId)) {
        // Stream is in-flight — do NOT abort. Cache current messages so background
        // streaming can append the final assistant message when done.
        messagesMapRef.current.set(currentConvId, [...(messagesMapRef.current.get(currentConvId) || messages)]);
      }

      const result = await window.api.switchConversation(id);
      if (result.success && result.data) {
        setActiveConversationId(id);
        setMessages(result.data.messages || []);
        setShowConversationList(false);
        setActiveTaskId(null);
        setActiveProjectId(null);
        setShowProjectView(false);
        setError(null);

        // Restore streaming state if the target conversation has a background stream
        if (streamingConversationsRef.current.has(id)) {
          streamingContentRef.current = streamingContentMapRef.current.get(id) || '';
          setStreamingContent(streamingContentRef.current);
          setActiveTools(activeToolsMapRef.current.get(id) || []);
          setIsLoading(true);
        } else {
          streamingContentRef.current = '';
          setStreamingContent('');
          setActiveTools([]);
          setIsLoading(false);
        }
      }
    } catch (err) {
      console.error('Failed to switch conversation:', err);
    }
  }, [messages]);

  const handleDeleteConversation = useCallback(async (id: string) => {
    try {
      const result = await window.api.deleteConversation(id);
      if (result.success && result.data) {
        setConversationList(result.data.conversations);
        if (result.data.activeId !== activeConversationId) {
          setActiveConversationId(result.data.activeId);
          // Load the new active conversation
          const loadResult = await window.api.switchConversation(result.data.activeId);
          if (loadResult.success && loadResult.data) {
            setMessages(loadResult.data.messages || []);
          } else {
            setMessages([]);
          }
        }
      }
    } catch (err) {
      console.error('Failed to delete conversation:', err);
    }
  }, [activeConversationId]);

  const handleRenameConversation = useCallback(async (id: string) => {
    const meta = conversationList.find(c => c.id === id);
    const newTitle = prompt('Rename conversation:', meta?.title || '');
    if (!newTitle || newTitle === meta?.title) return;
    try {
      await window.api.renameConversation(id, newTitle);
      setConversationList(prev => prev.map(c => c.id === id ? { ...c, title: newTitle } : c));
    } catch (err) {
      console.error('Failed to rename conversation:', err);
    }
  }, [conversationList]);

  // --- Workspace handlers ---

  const showTaskInEditor = useCallback((task: any) => {
    const statusEmoji: Record<string, string> = { todo: '⬜', 'in-progress': '🔄', done: '✅', blocked: '🚫' };
    const projectLink = task.projectId ? `\n**Project:** [Open project](avatar://project/${task.projectId})` : '';
    const md = [
      `# ${statusEmoji[task.status] || '⬜'} ${task.title}`,
      '',
      `**Status:** ${task.status}${projectLink}`,
      '',
      '---',
      '',
      task.body || '_No description yet._',
    ].join('\n');

    setEditorVisible(true);
    setEditorTabs(prev => {
      const taskTabTitle = `📋 ${task.title}`;
      const existing = prev.find(t => t.title === taskTabTitle);
      if (existing) {
        setActiveTabId(existing.id);
        return prev.map(t => t.id === existing.id ? { ...t, content: md } : t);
      }
      const newTab = createTab(taskTabTitle, md, 'text');
      setActiveTabId(newTab.id);
      return [...prev, newTab];
    });
  }, []);

  const handleSelectTask = useCallback(async (task: TaskMeta) => {
    // Switch to the task's conversation and track the active task
    try {
      const result = await window.api.switchConversation(task.conversationId);
      if (result.success && result.data) {
        setActiveConversationId(task.conversationId);
        setMessages(result.data.messages || []);
        setActiveTaskId(task.id);
        setActiveProjectId(null);
        setShowProjectView(false);
        setError(null);
        streamingContentRef.current = '';
        setStreamingContent('');
        setActiveTools([]);
        setIsLoading(false);
      }
    } catch (err) {
      console.error('Failed to select task:', err);
    }

    // Show task details in editor
    try {
      const res = await window.api.workspaceGetTask(task.id);
      if (res.success && res.task) {
        showTaskInEditor(res.task);
      }
    } catch (err) {
      console.error('Failed to load task for editor:', err);
    }
  }, [showTaskInEditor]);

  const handleSelectProject = useCallback(async (project: ProjectMeta) => {
    setActiveProjectId(project.id);
    setActiveTaskId(null);
    setShowProjectView(false); // Don't show overlay — project goes to editor

    // Switch to the project's conversation (chat)
    if (project.conversationId) {
      try {
        const result = await window.api.switchConversation(project.conversationId);
        if (result.success && result.data) {
          setActiveConversationId(project.conversationId);
          setMessages(result.data.messages || []);
          setError(null);
          streamingContentRef.current = '';
          setStreamingContent('');
          setActiveTools([]);
          setIsLoading(false);
        }
      } catch (err) {
        console.error('Failed to switch to project conversation:', err);
      }
    }

    // Show project description in the editor
    try {
      const res = await window.api.workspaceGetProject(project.id);
      if (res.success && res.project) {
        const p = res.project;
        const statusEmoji: Record<string, string> = { planning: '📋', active: '🚀', completed: '✅', archived: '📦' };
        const taskLines = (p.tasks || []).map((t: any) => {
          const check = t.status === 'done' ? '✅' : t.status === 'in-progress' ? '🔄' : t.status === 'blocked' ? '🚫' : '⬜';
          return `| ${check} | ${t.title} | ${t.status} |`;
        });
        const md = [
          `# ${statusEmoji[p.status] || '📋'} ${p.title}`,
          '',
          `**Status:** ${p.status} &nbsp; **Tasks:** ${(p.tasks || []).length}`,
          '',
          p.body || '_No description yet._',
          '',
          '---',
          '',
          '## Tasks',
          '',
          '| | Task | Status |',
          '|---|------|--------|',
          ...(taskLines.length > 0 ? taskLines : ['| | _No tasks yet_ | |']),
        ].join('\n');

        // Open in editor as a markdown preview
        setEditorVisible(true);
        setEditorTabs(prev => {
          const projectTabTitle = `📁 ${p.title}`;
          const existing = prev.find(t => t.title === projectTabTitle);
          if (existing) {
            setActiveTabId(existing.id);
            return prev.map(t => t.id === existing.id ? { ...t, content: md } : t);
          }
          const newTab = createTab(projectTabTitle, md, 'text');
          setActiveTabId(newTab.id);
          return [...prev, newTab];
        });
      }
    } catch (err) {
      console.error('Failed to load project for editor:', err);
    }
  }, []);

  // Listen for avatar:// navigation links (from editor markdown)
  useEffect(() => {
    const handler = async (e: Event) => {
      const url = (e as CustomEvent).detail?.url as string;
      if (!url) return;

      // Handle task links — switch conversation + show task in editor
      const taskMatch = url.match(/^avatar:\/\/task\/(.+)$/);
      if (taskMatch) {
        const taskId = taskMatch[1];
        try {
          const res = await window.api.workspaceGetTask(taskId);
          if (res.success && res.task) {
            handleSelectTask(res.task as any);
          }
        } catch (err) {
          console.error('Failed to navigate to task:', err);
        }
        return;
      }

      // Handle project links — switch conversation + show project in editor
      const projectMatch = url.match(/^avatar:\/\/project\/(.+)$/);
      if (projectMatch) {
        const projectId = projectMatch[1];
        try {
          const res = await window.api.workspaceGetProject(projectId);
          if (res.success && res.project) {
            handleSelectProject(res.project as any);
          }
        } catch (err) {
          console.error('Failed to navigate to project:', err);
        }
        return;
      }
    };
    window.addEventListener('avatar-navigate', handler);
    return () => window.removeEventListener('avatar-navigate', handler);
  }, [handleSelectTask, handleSelectProject]);


  const handleProjectOpenChat = useCallback(async (conversationId: string) => {
    try {
      const result = await window.api.switchConversation(conversationId);
      if (result.success && result.data) {
        setActiveConversationId(conversationId);
        setMessages(result.data.messages || []);
        setShowProjectView(false);
        setError(null);
        streamingContentRef.current = '';
        setStreamingContent('');
        setActiveTools([]);
        setIsLoading(false);
      }
    } catch (err) {
      console.error('Failed to open project chat:', err);
    }
  }, []);

  const handleProjectSelectTask = useCallback(async (taskId: string, conversationId: string) => {
    try {
      const result = await window.api.switchConversation(conversationId);
      if (result.success && result.data) {
        setActiveConversationId(conversationId);
        setMessages(result.data.messages || []);
        setActiveTaskId(taskId);
        setShowProjectView(false);
        setError(null);
        streamingContentRef.current = '';
        setStreamingContent('');
        setActiveTools([]);
        setIsLoading(false);
      }
    } catch (err) {
      console.error('Failed to select project task:', err);
    }
  }, []);

  const handleNewTask = useCallback(async (title: string, projectId?: string) => {
    if (!title) return;
    try {
      const result = await window.api.workspaceCreateTask({ title, projectId });
      if (result.success && result.task) {
        // Switch to the new task's conversation
        const convResult = await window.api.switchConversation(result.task.conversationId);
        if (convResult.success) {
          setActiveConversationId(result.task.conversationId);
          setMessages(convResult.data?.messages || []);
          // Refresh conversation list
          const listResult = await window.api.listConversations();
          if (listResult.success && listResult.data) {
            setConversationList(listResult.data.conversations);
          }
          setActiveTaskId(result.task.id);
          setActiveProjectId(null);
          setShowProjectView(false);
          setError(null);
          streamingContentRef.current = '';
          setStreamingContent('');
          setActiveTools([]);
          setIsLoading(false);
          bumpWorkspaceRefresh();
        }
      }
    } catch (err) {
      console.error('Failed to create task:', err);
    }
  }, [bumpWorkspaceRefresh]);

  const handleNewProject = useCallback(async (title: string) => {
    if (!title) return;
    try {
      const result = await window.api.workspaceCreateProject({ title });
      if (result.success && result.project) {
        // Refresh conversation list
        const listResult = await window.api.listConversations();
        if (listResult.success && listResult.data) {
          setConversationList(listResult.data.conversations);
        }
        setActiveProjectId(result.project.id);
        setActiveTaskId(null);
        setShowProjectView(true);
        bumpWorkspaceRefresh();
      }
    } catch (err) {
      console.error('Failed to create project:', err);
    }
  }, [bumpWorkspaceRefresh]);

  const handleTaskStatusChange = useCallback(async (taskId: string, status: TaskStatus) => {
    try {
      await window.api.workspaceUpdateTask({ id: taskId, status });
      bumpWorkspaceRefresh();
    } catch (err) {
      console.error('Failed to update task status:', err);
    }
  }, [bumpWorkspaceRefresh]);

  const handleProjectStatusChange = useCallback(async (projectId: string, status: ProjectStatus) => {
    try {
      await window.api.workspaceUpdateProject({ id: projectId, status });
      bumpWorkspaceRefresh();
    } catch (err) {
      console.error('Failed to update project status:', err);
    }
  }, [bumpWorkspaceRefresh]);

  const handleDeleteTask = useCallback(async (taskId: string) => {
    try {
      await window.api.workspaceDeleteTask(taskId);
      if (activeTaskId === taskId) setActiveTaskId(null);
      bumpWorkspaceRefresh();
    } catch (err) {
      console.error('Failed to delete task:', err);
    }
  }, [bumpWorkspaceRefresh, activeTaskId]);

  const handleDeleteProject = useCallback(async (projectId: string) => {
    try {
      await window.api.workspaceDeleteProject(projectId);
      if (activeProjectId === projectId) setActiveProjectId(null);
      bumpWorkspaceRefresh();
    } catch (err) {
      console.error('Failed to delete project:', err);
    }
  }, [bumpWorkspaceRefresh, activeProjectId]);

  const handleTaskClose = useCallback(() => {
    setActiveTaskId(null);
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

  // ─── Editor tab helpers ────────────────────────────────────────────

  // Ensure activeTabId is always valid
  const resolvedActiveTabId = activeTabId && editorTabs.some(t => t.id === activeTabId)
    ? activeTabId
    : editorTabs[0]?.id ?? '';

  const activeTab = editorTabs.find(t => t.id === resolvedActiveTabId) || editorTabs[0];

  const updateEditorTab = useCallback((tabId: string, updates: Partial<EditorTab>) => {
    setEditorTabs(prev => prev.map(t => t.id === tabId ? { ...t, ...updates } : t));
  }, []);

  const handleEditorCloseTab = useCallback((tabId: string) => {
    setEditorTabs(prev => {
      const newTabs = prev.filter(t => t.id !== tabId);
      if (resolvedActiveTabId === tabId) {
        setActiveTabId(newTabs.length > 0 ? newTabs[newTabs.length - 1].id : '');
      }
      return newTabs;
    });
  }, [resolvedActiveTabId]);

  const handleEditorReorder = useCallback((fromIndex: number, toIndex: number) => {
    setEditorTabs(prev => {
      const newTabs = [...prev];
      const [moved] = newTabs.splice(fromIndex, 1);
      newTabs.splice(toIndex, 0, moved);
      return newTabs;
    });
  }, []);

  const handleEditorNewTab = useCallback(() => {
    const newTab = createTab();
    setEditorTabs(prev => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, []);


  // ─── Horizontal resize handlers ─────────────────────────────────────
  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingRef.current || !mainContentRef.current) return;
      const rect = mainContentRef.current.getBoundingClientRect();
      const totalWidth = rect.width;
      const mouseX = moveEvent.clientX - rect.left;
      // Editor is on the right, so editor width = total - mouseX
      const editorPx = totalWidth - mouseX;
      const percent = Math.min(80, Math.max(20, (editorPx / totalWidth) * 100));
      setEditorWidthPercent(percent);
    };

    const onMouseUp = () => {
      isResizingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, []);

  // ─── Navigator resize handlers ────────────────────────────────────
  const handleNavResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizingNavRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingNavRef.current || !mainContentRef.current) return;
      const rect = mainContentRef.current.getBoundingClientRect();
      const mouseX = moveEvent.clientX - rect.left;
      // Clamp between 180px and 500px
      const newWidth = Math.min(500, Math.max(180, mouseX));
      setNavWidthPx(newWidth);
    };

    const onMouseUp = () => {
      isResizingNavRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, []);




  // ─── Setup screen ─────────────────────────────────────────────────
  if (needsSetup === null) {
    // Still checking setup status — show a minimal loading state
    return (
      <div className="app">
        <div className="welcome" style={{ marginTop: '25vh' }}>
          <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
          <p className="tagline">Loading…</p>
        </div>
      </div>
    );
  }

  if (needsSetup) {
    return (
      <div className="app">
        <div className="welcome" style={{ marginTop: '15vh' }}>
          <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
          <h2>Welcome to AZ-Avatar</h2>
          <p className="tagline" style={{ maxWidth: 480, lineHeight: 1.6 }}>
            Before you start, you need to configure your settings file with your
            AI Gateway credentials.
          </p>

          <div style={{
            background: 'var(--bg-secondary, #1e1e2e)',
            border: '1px solid var(--border, #333)',
            borderRadius: 8,
            padding: '16px 20px',
            maxWidth: 520,
            margin: '16px auto',
            textAlign: 'left',
            fontSize: 13,
            lineHeight: 1.7,
          }}>
            <p style={{ margin: '0 0 8px' }}><strong>Steps:</strong></p>
            <ol style={{ margin: 0, paddingLeft: 20 }}>
              <li>Click <strong>"Open settings.json"</strong> below</li>
              <li>Fill in your <code>name</code>, <code>id</code>, and <strong>AI Gateway</strong> fields</li>
              <li>Save the file, then click <strong>"I'm done — reload"</strong></li>
            </ol>
            <p style={{ margin: '12px 0 0', color: '#888', fontSize: 12 }}>
              Path: <code style={{ fontSize: 11 }}>{settingsPath}</code>
            </p>
          </div>

          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', marginTop: 16 }}>
            <button
              className="start-here-btn"
              style={{ background: '#4a6fa5' }}
              onClick={() => window.api.openSettingsFile()}
            >
              📝 Open settings.json
            </button>
            <button
              className="start-here-btn"
              disabled={setupReloading}
              onClick={async () => {
                setSetupReloading(true);
                try {
                  const result = await window.api.reloadSettings();
                  if (result.success && !result.needsSetup) {
                    // Reload avatar name from updated settings
                    window.api.getSettingsInfo().then(info => {
                      if (info.avatarName) setAvatarName(info.avatarName);
                    }).catch(() => {});
                    setNeedsSetup(false);
                  } else {
                    setSetupReloading(false);
                    // Still needs setup — keep showing the screen
                  }
                } catch {
                  setSetupReloading(false);
                }
              }}
            >
              {setupReloading ? '⏳ Reloading…' : '✅ I\'m done — reload'}
            </button>
          </div>

          <span className="welcome-credit">
            Developed by Aleix Puig and Claude — AI Enterprise Architecture
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className={`header${isFullscreen ? ' fullscreen' : ''}`}>
        <div className="header-left">
          <h1>AZ-Avatar</h1>
          <button
            className={`tools-button ${showWorkspaceNav ? 'active' : ''}`}
            onClick={() => setShowWorkspaceNav(!showWorkspaceNav)}
            title="Navigator: projects, tasks & chats"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" style={{marginRight: 4, verticalAlign: 'middle'}}><path d="M0 1h16v14H0V1zm1 1v12h4V2H1zm5 0v12h9V2H6z" fillRule="evenodd"/></svg>Navigator
          </button>
          <button
            className={`tools-button ${showToolExecutions ? 'active' : ''}`}
            onClick={() => setShowToolExecutions(!showToolExecutions)}
            title={showToolExecutions ? "Hide tool executions" : "Show tool executions"}
          >
            {showToolExecutions ? '👁️' : '👁️‍🗨️'} Show tool calls
          </button>
          <button
            className={`tools-button voice-mode-button${voiceMode ? ' active' : ''}`}
            onClick={() => setVoiceMode(v => !v)}
            title={voiceMode ? 'Voice mode ON — responses will be spoken aloud' : 'Voice mode OFF — click to enable'}
          >
            {voiceMode ? '🔊 Voice ON' : '🔇 Voice'}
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
          <span className="version-label" title="AZ-Avatar version">v{__APP_VERSION__}</span>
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
                      {(() => {
                        const groups: Record<string, any[]> = {};
                        const sourceOrder = ['personal', 'built-in', 'enterprise'];
                        const sourceLabels: Record<string, string> = {
                          'personal': '👤 Personal Skills',
                          'built-in': '📦 Built-in Skills',
                          'enterprise': '🏢 Enterprise Skills',
                        };
                        for (const skill of skillsList) {
                          const src = skill.source || 'built-in';
                          if (!groups[src]) groups[src] = [];
                          groups[src].push(skill);
                        }
                        return sourceOrder
                          .filter(src => groups[src] && groups[src].length > 0)
                          .map(src => (
                            <div key={src} className={`skills-group ${collapsedGroups[src] ? 'collapsed' : ''}`}>
                              <h3
                                className={`skills-group-title skills-group-${src}`}
                                onClick={() => setCollapsedGroups(prev => ({ ...prev, [src]: !prev[src] }))}
                              >
                                <span className={`skills-group-chevron ${collapsedGroups[src] ? 'collapsed' : ''}`}>▶</span>
                                {sourceLabels[src] || src}
                                <span className="skills-group-count">{groups[src].length}</span>
                              </h3>
                              <div className={`skills-group-items ${collapsedGroups[src] ? 'collapsed' : ''}`}>
                                {groups[src].map((skill: any) => (
                                  <div key={skill.name} className="skill-card" onClick={() => viewSkill(skill.name)}>
                                    <div className="skill-card-header">
                                      <span className="skill-card-name">{skill.name}</span>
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
                            </div>
                          ));
                      })()}
                    </div>
                  )}
                </>
              )}

              {skillView === 'view' && selectedSkill && (() => {
                const skillInfo = skillsList.find((s: any) => s.name === selectedSkill);
                const isPersonal = skillInfo?.source === 'personal';
                return (
                <div className="skill-detail">
                  <div className="skill-detail-header">
                    <span className={`skill-source-badge skill-source-${skillInfo?.source || 'built-in'}`}>
                      {skillInfo?.source || 'built-in'}
                    </span>
                  </div>
                  <div className="skill-detail-actions">
                    {isPersonal && (
                      <>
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
                      </>
                    )}
                  </div>
                  <pre className="skill-raw-content">{skillEditContent}</pre>
                </div>
                );
              })()}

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

      <div className={`main-content ${editorVisible ? 'split-view' : ''}`} ref={mainContentRef}>
        {/* Docked Workspace Navigator */}
        {showWorkspaceNav && (
          <>
          <WorkspaceNavigator
            style={{ width: navWidthPx, flex: 'none' }}
            activeConversationId={activeConversationId}
            conversationList={conversationList}
            streamingConversationIds={streamingConversationIds}
            refreshKey={workspaceRefreshKey}
            onClose={() => setShowWorkspaceNav(false)}
            onSelectChat={handleSwitchConversation}
            onSelectTask={handleSelectTask}
            onSelectProject={handleSelectProject}
            onNewChat={handleNewChat}
            onNewTask={handleNewTask}
            onNewProject={handleNewProject}
            onRenameConversation={handleRenameConversation}
            onDeleteConversation={handleDeleteConversation}
            onTaskStatusChange={handleTaskStatusChange}
            onProjectStatusChange={handleProjectStatusChange}
            onDeleteTask={handleDeleteTask}
            onDeleteProject={handleDeleteProject}
          />
          <div
            className="resize-handle"
            onMouseDown={handleNavResizeMouseDown}
          />
          </>
        )}
        <div className="chat-area">
        {/* Project header bar when working on a project */}
        {activeProjectId && !activeTaskId && (
          <ProjectHeader
            projectId={activeProjectId}
            onClose={() => setActiveProjectId(null)}
          />
        )}
        {/* Task header bar when working on a task */}
        {activeTaskId && (
          <TaskView
            taskId={activeTaskId}
            onStatusChange={handleTaskStatusChange}
            onClose={handleTaskClose}
            onNavigateToProject={(projectId) => {
              // Find project meta and navigate to it
              window.api.workspaceGetProject(projectId).then(res => {
                if (res.success && res.project) {
                  handleSelectProject(res.project);
                }
              });
            }}
          />
        )}
        <div className="chat-container" ref={chatContainerRef} onScroll={handleChatScroll}>
        {messages.length === 0 && !streamingContent ? (
          <div className="welcome">
            <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
            <h2>Welcome to AZ-Avatar</h2>
            <p className="tagline">
              Talk to your agentic avatar and make things done.
            </p>
            <button
              className="start-here-btn"
              onClick={() => {
                const tutorialMessage: Message = {
                  role: 'user',
                  content: 'Start the tutorial — show me what you can do!',
                };
                setMessages([tutorialMessage]);
                setError(null);
                setIsLoading(true);
                streamingContentRef.current = '';
                setStreamingContent('');
                setActiveTools([]);
                isNearBottomRef.current = true;
                window.api.chatStream([tutorialMessage], { voiceMode: voiceMode || undefined, conversationId: activeConversationId || undefined });
              }}
            >
              🚀 Start tutorial
            </button>
            <span className="welcome-credit">
              Developed by Aleix Puig and Claude — AI Enterprise Architecture
            </span>
          </div>
        ) : (
          <MessageList
              messages={messages}
              streamingContent={streamingContent}
              activeTools={activeTools}
              showToolExecutions={showToolExecutions}
              avatarName={avatarName}
              copiedMessageIndex={copiedMessageIndex}
              onCopyMessage={handleCopyMessage}
              onA2AReply={handleA2AReply}
              onA2ANewMessage={handleA2ANewMessage}
              onAddMessage={handleAddMessage}
            />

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
            <VoiceInput
              onTranscript={(text) => {
                setInput(prev => prev ? prev + ' ' + text : text);
                // Focus textarea after voice input
                setTimeout(() => textareaRef.current?.focus(), 50);
              }}
              onAutoSend={(text) => {
                // Silence-detected stop → set input and flag auto-send
                voiceAutoSendPendingRef.current = true;
                setInput(prev => prev ? prev + ' ' + text : text);
              }}
              disabled={isLoading}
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
                <span className="stop-spinner"></span>
                <span className="stop-label">Stop</span>
              </button>
            ) : (
              <button onClick={handleSubmit} disabled={!input.trim() && pendingImages.length === 0 && pendingFiles.length === 0}>
                Send
              </button>
            )}
          </div>
        </div>

        </div>{/* end chat-area */}

        {editorVisible && (
          <div
            className="resize-handle"
            onMouseDown={handleResizeMouseDown}
          />
        )}
        {editorVisible && (
          <div className="artifact-editor" style={{ width: `${editorWidthPercent}%`, flex: 'none' }}>
            <div className="editor-toolbar">
              <TabBar
                tabs={editorTabs}
                activeTabId={resolvedActiveTabId}
                onSelectTab={setActiveTabId}
                onCloseTab={handleEditorCloseTab}
                onReorder={handleEditorReorder}
                onNewTab={handleEditorNewTab}
              />
              <div className="editor-toolbar-actions">
                <button
                  className="editor-pop-out"
                  onClick={async () => {
                    const result = await window.api.editorPopOut({
                      tabs: editorTabs,
                      activeTabId: resolvedActiveTabId,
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
            </div>
            {activeTab ? (
              <EditorErrorBoundary tabId={activeTab.id} tabTitle={activeTab.title}>
                <EditorContent
                  tab={activeTab}
                  onContentChange={(content) => updateEditorTab(activeTab.id, { content })}
                  onTitleChange={(title) => updateEditorTab(activeTab.id, { title })}
                  onViewModeChange={(viewMode) => updateEditorTab(activeTab.id, { viewMode })}
                />
              </EditorErrorBoundary>
            ) : (
              null
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
