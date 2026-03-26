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
import VoiceSelector from './VoiceSelector';
import WorkspaceNavigator from './WorkspaceNavigator';
import TaskView from './TaskView';
import ProjectHeader from './ProjectHeader';
import { ContextIndicator } from './ContextIndicator';

// ProjectView no longer rendered inline — project description shown in editor
import type { TaskMeta, ProjectMeta, TaskStatus, ProjectStatus } from '../shared/workspace-types';
import { repairMojibake } from '../shared/text-repair';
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
  /** The task that owns this tab — used to filter which tabs get persisted to which task folder */
  ownerTaskId?: string;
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

function createTab(title = 'Untitled', content = '', type: EditorTabType = 'text', filePath?: string, fileDataUrl?: string, ownerTaskId?: string): EditorTab {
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
  return { id: generateTabId(), title, content, viewMode: defaultViewMode, type, filePath, fileDataUrl, ownerTaskId };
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
      abortStream: (conversationId?: string) => void;
      onStreamChunk: (callback: (chunk: StreamChunk) => void) => () => void;
      getConfig: () => Promise<Config>;
      listModels: () => Promise<{ success: boolean; models?: { id: string; owned_by: string }[]; currentModel?: string; error?: string }>;
      switchModel: (modelId: string) => Promise<{ success: boolean; model?: string; error?: string }>;
      discoverTools: () => Promise<McpTool[]>;
      refreshTools: () => Promise<McpTool[]>;
      onEditorSetContent: (callback: (data: { content: string; title: string; tabIndex?: number; type?: EditorTabType; filePath?: string; fileDataUrl?: string }) => void) => () => void;
      onEditorGetContent: (callback: (data: { tabIndex?: number }) => void) => () => void;
      onEditorAppendContent: (callback: (data: { content: string }) => void) => () => void;
      sendEditorContent: (content: string, title: string, tabs?: { index: number; title: string; contentLength: number }[], activeTabIndex?: number) => void;
      saveConversation: (data: { id: string; messages: Message[]; timestamp: string }) => Promise<{ success: boolean; error?: string }>;
      loadConversation: (id?: string) => Promise<{ success: boolean; data?: { messages: Message[]; timestamp: string } | null; activeId?: string; index?: any; contextUsage?: { percent: number; tokens: number; maxTokens: number }; error?: string }>;
      clearConversation: (id?: string) => Promise<{ success: boolean; error?: string }>;
      listConversations: () => Promise<{ success: boolean; data?: { activeId: string; conversations: ConversationMeta[] }; error?: string }>;
      createConversation: (title?: string) => Promise<{ success: boolean; data?: { id: string; meta: ConversationMeta; index: { activeId: string; conversations: ConversationMeta[] } }; error?: string }>;
      switchConversation: (id: string) => Promise<{ success: boolean; data?: { messages: Message[]; timestamp: string }; contextUsage?: { percent: number; tokens: number; maxTokens: number }; error?: string }>;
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
      getSetupStatus: () => Promise<{ needsSetup: boolean; settingsPath: string; disclaimerAccepted: boolean; tutorialShown: boolean }>;
      acceptDisclaimer: () => Promise<{ success: boolean }>;
      markTutorialShown: () => Promise<{ success: boolean }>;
      openSettingsFile: () => Promise<boolean>;
      reloadSettings: () => Promise<{ success: boolean; needsSetup: boolean }>;
      // Automated setup — single sign-in for profile + gateway token
      setupAzureProfile: () => Promise<{ success: boolean; needsSetup?: boolean; profile?: { name: string; id: string; role: string; organisation: string }; error?: string }>;
      getSettingsInfo: () => Promise<{ avatarName: string; userName: string; aiModel: string }>;
      // Voice / Whisper
      voiceCheckAvailable: () => Promise<boolean>;
      voiceTranscribe: (audioData: ArrayBuffer, format: string) => Promise<{ success: boolean; text?: string; error?: string }>;
      // TTS events (mic muting during speech)
      onTtsStart: (callback: () => void) => () => void;
      onTtsStop: (callback: () => void) => () => void;
      ttsStop: () => Promise<{ success: boolean }>;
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
      workspaceSaveTaskTabs: (taskId: string, tabs: any[], activeTabId: string) => Promise<{ success: boolean; error?: string }>;
      workspaceLoadTaskTabs: (taskId: string) => Promise<{ success: boolean; data?: { tabs: any[]; activeTabId: string } | null; error?: string }>;
      onWorkspaceTaskUpdated: (callback: (task: any) => void) => () => void;
      onWorkspaceProjectUpdated: (callback: (project: any) => void) => () => void;

      resetContext: (id?: string) => Promise<{ success: boolean; error?: string }>;
      onContextUsage: (callback: (data: { percent: number; tokens: number; maxTokens: number }) => void) => () => void;

      // Skills
      skillsList: () => Promise<{ success: boolean; skills?: any[]; error?: string }>;
      // Plugin marketplace
      pluginBrowse: (options?: { category?: string; group?: string; limit?: number }) => Promise<{ success: boolean; stats?: any; plugins?: any[]; error?: string }>;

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
    // Complex HTML content: render via srcdoc (ensure UTF-8 charset)
    const srcdocContent = tab.content?.startsWith('<!DOCTYPE') || tab.content?.startsWith('<html')
      ? tab.content
      : `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>${tab.content}</body></html>`;
    return (
      <>
        <div className="editor-header">
          <span className="editor-title-label">{tab.title}</span>
        </div>
        <iframe
          className="editor-file-viewer"
          srcDoc={srcdocContent}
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
        <div className="editor-preview" onClick={(e) => {
          // Intercept clicks on file:// or open-file:// links at the container level
          const target = e.target as HTMLElement;
          const anchor = target.closest('a[href^="file://"], a[href^="open-file://"]') as HTMLAnchorElement | null;
          if (anchor) {
            e.preventDefault();
            e.stopPropagation();
            const href = anchor.getAttribute('href') || '';
            let filePath: string;
            if (href.startsWith('open-file://')) {
              filePath = decodeURIComponent(href.replace('open-file://', ''));
            } else {
              filePath = decodeURIComponent(new URL(href).pathname);
            }
            console.log('[editor-preview] Intercepted file link click:', filePath);
            (window as any).api?.openFilePath(filePath);
            return;
          }
        }}>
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
    const unsubscribeGet = window.api.onEditorGetContent((data) => {
      const tabs = tabsRef.current;
      const activeIndex = tabs.findIndex(t => t.id === activeTabIdRef.current);
      const tabList = tabs.map((t, i) => ({
        index: i,
        title: t.title || 'Untitled',
        contentLength: t.content.length,
      }));
      // If tabIndex is specified, return that tab's content; otherwise return the active tab
      const requestedIndex = data?.tabIndex;
      let tab;
      if (requestedIndex !== undefined && requestedIndex >= 0 && requestedIndex < tabs.length) {
        tab = tabs[requestedIndex];
      } else {
        tab = tabs.find(t => t.id === activeTabIdRef.current) || tabs[0];
      }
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
  const [activeTaskStatus, setActiveTaskStatus] = useState<string | null>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [showProjectView, setShowProjectView] = useState(false);
  const [showWorkspaceNav, setShowWorkspaceNav] = useState(() => {
    const saved = localStorage.getItem('showWorkspaceNav');
    return saved !== null ? JSON.parse(saved) : true;
  });
  const [workspaceRefreshKey, setWorkspaceRefreshKey] = useState(0);
  const bumpWorkspaceRefresh = useCallback(() => setWorkspaceRefreshKey(k => k + 1), []);

  // Tracks which conversations are actively streaming (for UI indicators)
  const [streamingConversationIds, setStreamingConversationIds] = useState<Set<string>>(new Set());
  const [stoppingConversationIds, setStoppingConversationIds] = useState<Set<string>>(new Set());
  // Tracks conversations that finished streaming and need user attention (orange blink for 60s)
  const [attentionConversationIds, setAttentionConversationIds] = useState<Set<string>>(new Set());
  const [attentionSteadyConversationIds, setAttentionSteadyConversationIds] = useState<Set<string>>(new Set());
  const attentionTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Setup / first-run state
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null); // null = loading
  const [settingsPath, setSettingsPath] = useState('');
  const [avatarName, setAvatarName] = useState('AZ-Avatar');
  const [setupReloading, setSetupReloading] = useState(false);
  const [disclaimerAccepted, setDisclaimerAccepted] = useState<boolean | null>(null); // null = loading
  const [tutorialShown, setTutorialShown] = useState(false);

  // Automated setup wizard state
  const [setupStep, setSetupStep] = useState<'idle' | 'profile-loading' | 'profile-done' | 'tfy-loading' | 'tfy-done'>('idle');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupProfile, setSetupProfile] = useState<{ name: string; id: string; role: string; organisation: string } | null>(null);

  const [input, setInput] = useState('');
  // isLoading is derived from whether the active conversation is streaming
  // This ensures the send/stop button always reflects the correct state
  const isLoading = streamingConversationIds.has(activeConversationId);
  const isStopping = stoppingConversationIds.has(activeConversationId);
  const [copiedMessageIndex, setCopiedMessageIndex] = useState<number | null>(null);
  const [speakingMessageIndex, setSpeakingMessageIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [availableModels, setAvailableModels] = useState<{ id: string; owned_by: string }[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [activeTools, setActiveTools] = useState<ToolExecution[]>([]);
  const [availableTools, setAvailableTools] = useState<McpTool[]>([]);

  const [voiceMode, setVoiceMode] = useState(false);
  const [showVoiceSelector, setShowVoiceSelector] = useState(false);
  const [showToolExecutions, setShowToolExecutions] = useState(() => {
    // Load preference from localStorage, default to false
    const saved = localStorage.getItem('showToolExecutions');
    return saved ? JSON.parse(saved) : false;
  });

  // Artifact editor state (multi-tab)
  const [editorVisible, setEditorVisible] = useState(() => {
    const saved = localStorage.getItem('editorVisible');
    return saved !== null ? JSON.parse(saved) : true;
  });
  const [editorTabs, setEditorTabs] = useState<EditorTab[]>([]);
  const [activeTabId, setActiveTabId] = useState('');
  const [editorPoppedOut, setEditorPoppedOut] = useState(false);
  // Horizontal resize state for editor panel
  const [editorWidthPercent, setEditorWidthPercent] = useState(() => {
    const saved = localStorage.getItem('editorWidthPercent');
    return saved !== null ? Number(JSON.parse(saved)) : 50;
  });
  const isResizingRef = useRef(false);
  const mainContentRef = useRef<HTMLDivElement>(null);
  // Horizontal resize state for navigator panel
  const [navWidthPx, setNavWidthPx] = useState(() => {
    const saved = localStorage.getItem('navWidthPx');
    return saved !== null ? Number(JSON.parse(saved)) : 280;
  });
  const isResizingNavRef = useRef(false);





  // Skills modal state



  // Image attachments state
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);
  const [pendingFiles, setPendingFiles] = useState<FileAttachment[]>([]);

  // Context window usage tracking
  const [contextUsage, setContextUsage] = useState<{ percent: number; tokens: number; maxTokens: number }>({ percent: 0, tokens: 0, maxTokens: 200000 });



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
  // Per-conversation editor tabs cache
  // Per-conversation editor tabs cache — initialized from localStorage
  const editorTabsMapRef = useRef<Map<string, { tabs: EditorTab[]; activeTabId: string }>>(
    (() => {
      try {
        const saved = localStorage.getItem('editorTabsMap');
        if (saved) {
          const entries = JSON.parse(saved) as [string, { tabs: EditorTab[]; activeTabId: string }][];
          return new Map(entries);
        }
      } catch { /* ignore corrupt data */ }
      return new Map();
    })()
  );

  // Helper: persist the editor tabs map to localStorage (debounced)
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistEditorTabsMap = useCallback(() => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      try {
        const entries = Array.from(editorTabsMapRef.current.entries());
        localStorage.setItem('editorTabsMap', JSON.stringify(entries));
      } catch (e) {
        console.warn('Failed to persist editor tabs map:', e);
      }
    }, 500);
  }, []);

  const editorTabsRef = useRef<EditorTab[]>([]);
  const activeTabIdRef = useRef('');
  const pendingActiveTabIdRef = useRef<string | null>(null);
  const voiceAutoSendPendingRef = useRef(false);

  // Refs for task/project IDs (needed inside callbacks for editor tab keying)
  const activeTaskIdRef = useRef<string | null>(null);
  const activeProjectIdRef = useRef<string | null>(null);

  // Keep refs in sync with state
  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);
  useEffect(() => {
    conversationListRef.current = conversationList;
  }, [conversationList]);
  useEffect(() => {
    activeTaskIdRef.current = activeTaskId;
  }, [activeTaskId]);
  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  }, [activeProjectId]);

  /** Returns the key used to store/restore editor tabs: taskId > projectId > conversationId.
   *  Pass overrides when the target entity IDs are known but not yet set in state/refs. */
  const getEditorContextKey = useCallback((overrides?: { taskId?: string | null; projectId?: string | null; conversationId?: string }) => {
    if (overrides) {
      return overrides.taskId || overrides.projectId || overrides.conversationId || '';
    }
    return activeTaskIdRef.current || activeProjectIdRef.current || activeConversationIdRef.current || '';
  }, []);

  // Helper: persist editor tabs to task folder on disk (debounced, separate timer)
  // Only saves tabs that belong to the current task (ownerTaskId matches or is unset)
  const diskPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistTaskTabsToDisk = useCallback(() => {
    if (diskPersistTimerRef.current) clearTimeout(diskPersistTimerRef.current);
    diskPersistTimerRef.current = setTimeout(() => {
      const taskId = activeTaskIdRef.current;
      if (!taskId) return; // only persist for tasks
      const currentTabs = editorTabsRef.current;
      if (currentTabs.length === 0) return;
      // Filter: only persist tabs owned by this task (or unowned legacy tabs)
      const ownedTabs = currentTabs.filter(t => !t.ownerTaskId || t.ownerTaskId === taskId);
      if (ownedTabs.length === 0) return;
      const serializable = ownedTabs.map(t => ({
        id: t.id, title: t.title, content: t.content || '',
        type: t.type, viewMode: t.viewMode, filePath: t.filePath,
        ownerTaskId: t.ownerTaskId,
      }));
      window.api.workspaceSaveTaskTabs(taskId, serializable, activeTabIdRef.current)
        .catch(e => console.warn('Failed to persist task tabs to disk:', e));
    }, 1500); // longer debounce than localStorage — disk writes are heavier
  }, []);

  /** Immediately save current editor tabs & cache before navigating away.
   *  Call this in every handler that switches context (conversation, task, project, new chat). */
  const flushEditorTabsBeforeSwitch = useCallback(() => {
    const editorKey = getEditorContextKey();
    if (editorKey) {
      editorTabsMapRef.current.set(editorKey, {
        tabs: [...editorTabsRef.current],
        activeTabId: activeTabIdRef.current,
      });
    }
    // Flush to disk if the current entity is a task
    const taskId = activeTaskIdRef.current;
    if (taskId && editorTabsRef.current.length > 0) {
      if (diskPersistTimerRef.current) clearTimeout(diskPersistTimerRef.current);
      const serializable = editorTabsRef.current.map(t => ({
        id: t.id, title: t.title, content: t.content || '',
        type: t.type, viewMode: t.viewMode, filePath: t.filePath,
      }));
      window.api.workspaceSaveTaskTabs(taskId, serializable, activeTabIdRef.current).catch(() => {});
    }
  }, [getEditorContextKey]);



  // Load config and discover tools on mount
  useEffect(() => {
    // Check if first-run setup is needed
    window.api.getSetupStatus().then(status => {
      setNeedsSetup(status.needsSetup);
      setSettingsPath(status.settingsPath);
      setDisclaimerAccepted(status.disclaimerAccepted);
      setTutorialShown(status.tutorialShown);
    }).catch(() => {
      setNeedsSetup(false); // If the IPC fails, proceed normally
      setDisclaimerAccepted(true);
      setTutorialShown(true);
    });

    // Load avatar name from settings
    window.api.getSettingsInfo().then(info => {
      if (info.avatarName) setAvatarName(info.avatarName);
    }).catch(() => {});
  }, []);

  // Close model picker dropdown when clicking outside
  useEffect(() => {
    if (!showModelPicker) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.model-picker-wrapper')) {
        setShowModelPicker(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showModelPicker]);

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
        // Restore context usage for the loaded conversation
        if (result.contextUsage) {
          setContextUsage(result.contextUsage);
        }
        // Restore editor tabs — try entity key first (task/project), then conversationId
        if (result.activeId) {
          const lastEntityKey = localStorage.getItem('lastEditorContextKey');
          const savedEditorState = (lastEntityKey && editorTabsMapRef.current.get(lastEntityKey))
            || editorTabsMapRef.current.get(result.activeId);
          if (savedEditorState && savedEditorState.tabs.length > 0) {
            setEditorTabs(savedEditorState.tabs);
            setActiveTabId(savedEditorState.activeTabId);
          }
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

  // Persist layout preferences to localStorage
  useEffect(() => {
    localStorage.setItem('showWorkspaceNav', JSON.stringify(showWorkspaceNav));
  }, [showWorkspaceNav]);

  useEffect(() => {
    localStorage.setItem('editorVisible', JSON.stringify(editorVisible));
  }, [editorVisible]);

  useEffect(() => {
    localStorage.setItem('editorWidthPercent', JSON.stringify(editorWidthPercent));
  }, [editorWidthPercent]);

  useEffect(() => {
    localStorage.setItem('navWidthPx', JSON.stringify(navWidthPx));
  }, [navWidthPx]);

  // Track whether user is near the bottom of the chat
  const isNearBottomRef = useRef(true);
  // Track whether user has intentionally scrolled away (disables auto-scroll until re-engaged)
  const userScrolledAwayRef = useRef(false);
  // Flag to distinguish programmatic scrolls from user-initiated ones
  const isProgrammaticScrollRef = useRef(false);
  // State to show/hide the "scroll to bottom" floating button
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  // Flush editor tabs to localStorage (and disk for tasks) on app close
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
      if (diskPersistTimerRef.current) clearTimeout(diskPersistTimerRef.current);
      try {
        // Save current tabs to the map before persisting
        const editorKey = getEditorContextKey();
        if (editorKey) {
          editorTabsMapRef.current.set(editorKey, {
            tabs: [...editorTabsRef.current],
            activeTabId: activeTabIdRef.current,
          });
        }
        const entries = Array.from(editorTabsMapRef.current.entries());
        localStorage.setItem('editorTabsMap', JSON.stringify(entries));
        localStorage.setItem('lastEditorContextKey', editorKey || '');
        // Synchronous disk save for active task (best effort — sendBeacon won't work for IPC)
        const taskId = activeTaskIdRef.current;
        if (taskId && editorTabsRef.current.length > 0) {
          const serializable = editorTabsRef.current.map(t => ({
            id: t.id, title: t.title, content: t.content || '',
            type: t.type, viewMode: t.viewMode, filePath: t.filePath,
          }));
          window.api.workspaceSaveTaskTabs(taskId, serializable, activeTabIdRef.current)
            .catch(() => { /* best effort */ });
        }
      } catch { /* best effort */ }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const handleChatScroll = useCallback(() => {
    if (chatContainerRef.current) {
      // Skip tracking when we caused the scroll programmatically
      if (isProgrammaticScrollRef.current) return;

      const { scrollTop, scrollHeight, clientHeight } = chatContainerRef.current;
      const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
      const nearBottom = distanceFromBottom < 150;

      isNearBottomRef.current = nearBottom;

      if (nearBottom) {
        // User scrolled back to bottom — re-engage auto-scroll
        userScrolledAwayRef.current = false;
        setShowScrollToBottom(false);
      } else {
        // User scrolled away from bottom — disengage auto-scroll
        userScrolledAwayRef.current = true;
        setShowScrollToBottom(true);
      }
    }
  }, []);

  // Helper: programmatically scroll to bottom without triggering the scroll handler
  const scrollToBottomProgrammatic = useCallback(() => {
    if (chatContainerRef.current) {
      isProgrammaticScrollRef.current = true;
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
      // Reset the flag after the scroll event has fired
      requestAnimationFrame(() => {
        isProgrammaticScrollRef.current = false;
      });
    }
  }, []);

  // User-initiated scroll to bottom (e.g., clicking the button)
  const handleScrollToBottom = useCallback(() => {
    userScrolledAwayRef.current = false;
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    scrollToBottomProgrammatic();
  }, [scrollToBottomProgrammatic]);

  // Auto-scroll to bottom only if user hasn't scrolled away
  useEffect(() => {
    if (!userScrolledAwayRef.current && isNearBottomRef.current) {
      scrollToBottomProgrammatic();
    }
  }, [messages, streamingContent, scrollToBottomProgrammatic]);

  // Scroll to bottom when switching conversations
  useEffect(() => {
    if (chatContainerRef.current && activeConversationId) {
      isNearBottomRef.current = true;
      userScrolledAwayRef.current = false;
      setShowScrollToBottom(false);
      // Use requestAnimationFrame to scroll after React renders the new messages
      requestAnimationFrame(() => {
        scrollToBottomProgrammatic();
      });
    }
  }, [activeConversationId, scrollToBottomProgrammatic]);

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

  // Refresh task/project editor tab content in-place
  const refreshTaskTabContent = useCallback((task: any) => {
    const statusEmoji: Record<string, string> = { todo: '⬜', 'in-progress': '🔄', done: '✅', blocked: '🚫' };
    const safeTitle = repairMojibake(task.title);
    const safeBody = repairMojibake(task.body || '');
    const taskTabTitle = `📋 ${safeTitle}`;
    const projectLink = task.projectId ? `\n**Project:** [Open project](avatar://project/${task.projectId})` : '';
    const md = [
      `# ${statusEmoji[task.status] || '⬜'} ${safeTitle}`,
      '', `**Status:** ${task.status}${projectLink}`, '', '---', '',
      safeBody || '_No description yet._',
    ].join('\n');
    setEditorTabs(prev => {
      // Match by exact title, or by title starting with 📋 (handles title renames)
      const existing = prev.find(t => t.title === taskTabTitle)
        || prev.find(t => t.title.startsWith('📋 '));
      if (!existing) return prev; // tab not open — don't create one
      return prev.map(t => t.id === existing.id ? { ...t, title: taskTabTitle, content: md } : t);
    });
  }, []);

  const refreshProjectTabContent = useCallback((project: any) => {
    const projTabTitle = `📁 ${project.title}`;
    const md = [
      `# ${project.title}`, '', `**Status:** ${project.status}`, '', '---', '',
      project.body || '_No description yet._',
    ].join('\n');
    setEditorTabs(prev => {
      const existing = prev.find(t => t.title === projTabTitle)
        || prev.find(t => t.title.startsWith('📁 '));
      if (!existing) return prev;
      return prev.map(t => t.id === existing.id ? { ...t, title: projTabTitle, content: md } : t);
    });
  }, []);

  // Refresh task/project editor tab after workspace tool completes (streaming path)
  const refreshWorkspaceEditorTab = useCallback(async (tool: ToolExecution) => {
    try {
      if (tool.name === 'workspace_update_task' || tool.name === 'workspace_create_task') {
        const taskId = (tool.input as any)?.id || (tool.input as any)?.taskId;
        if (!taskId) return;
        const res = await window.api.workspaceGetTask(taskId);
        if (!res.success || !res.task) return;
        refreshTaskTabContent(res.task);
      } else if (tool.name === 'workspace_update_project' || tool.name === 'workspace_create_project') {
        const projectId = (tool.input as any)?.id || (tool.input as any)?.projectId;
        if (!projectId) return;
        const res = await window.api.workspaceGetProject(projectId);
        if (!res.success || !res.project) return;
        refreshProjectTabContent(res.project);
      }
    } catch (err) {
      console.error('Failed to refresh workspace editor tab:', err);
    }
  }, [refreshTaskTabContent, refreshProjectTabContent]);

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
        // Refresh navigator and editor tabs when AI workspace tools complete
        const completedTool = prevTools.find(t => t.id === chunk.tool_result!.tool_use_id);
        if (completedTool?.name?.startsWith('workspace_') && !chunk.tool_result!.is_error) {
          bumpWorkspaceRefresh();
          // Also refresh the task/project editor tab if it's open
          refreshWorkspaceEditorTab(completedTool);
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
        setStoppingConversationIds(prev => {
          const next = new Set(prev);
          next.delete(chunkConvId);
          return next;
        });
        if (isActiveConv) {
          setError(chunk.error || 'An error occurred');
          // isLoading derived from streamingConversationIds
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
        setStoppingConversationIds(prev => {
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
          // isLoading derived from streamingConversationIds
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

        // Flag this conversation for attention (orange blink in navigator for 10s)
        // This helps the user notice when a background task finishes and needs input
        if (chunkConvId) {
          setAttentionConversationIds(prev => new Set(prev).add(chunkConvId));
          // Clear any existing timer for this conversation
          const existingTimer = attentionTimersRef.current.get(chunkConvId);
          if (existingTimer) clearTimeout(existingTimer);
          // After 10s, stop blinking but keep solid orange until user opens it
          const timer = setTimeout(() => {
            setAttentionConversationIds(prev => {
              const next = new Set(prev);
              next.delete(chunkConvId);
              return next;
            });
            setAttentionSteadyConversationIds(prev => new Set(prev).add(chunkConvId));
            attentionTimersRef.current.delete(chunkConvId);
          }, 10_000);
          attentionTimersRef.current.set(chunkConvId, timer);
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

  // Keep refs in sync with state and persist editor tabs to localStorage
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
    // Persist current entity's editor tabs to the map and localStorage
    const editorKey = getEditorContextKey();
    if (editorKey) {
      editorTabsMapRef.current.set(editorKey, {
        tabs: [...editorTabs],
        activeTabId: activeTabIdRef.current,
      });
      persistEditorTabsMap();
      // Also persist to disk if this is a task
      persistTaskTabsToDisk();
    }
  }, [editorTabs, activeTabId, persistEditorTabsMap, persistTaskTabsToDisk, getEditorContextKey]);

  // Handle editor IPC events (mount once)
  useEffect(() => {
    // Listen for set content commands from main process
    // Routes by title: finds existing tab with same title, or creates a new one
    // If title is empty/Untitled, updates the currently active tab
    const unsubscribeSet = window.api.onEditorSetContent((data) => {
      const tabType = data.type || detectTabType(data.filePath, data.title, data.content);
      // Stamp new tabs with the currently active task (LLM tool calls belong to the active task)
      const currentOwnerTaskId = activeTaskIdRef.current || undefined;
      setEditorTabs(prev => {
        const currentActiveId = activeTabIdRef.current || prev[0]?.id;
        
        // If no tabs exist, always create a new one
        if (prev.length === 0) {
          const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl, currentOwnerTaskId);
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
          const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl, currentOwnerTaskId);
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
        const newTab = createTab(data.title || 'Untitled', data.content, tabType, data.filePath, data.fileDataUrl, currentOwnerTaskId);
        pendingActiveTabIdRef.current = newTab.id;
        return [...prev, newTab];
      });
      setEditorVisible(true);
    });

    // Listen for get content requests - returns the active tab or a specific tab by index
    const unsubscribeGet = window.api.onEditorGetContent((data) => {
      const tabs = editorTabsRef.current;
      const aId = activeTabIdRef.current;
      const activeIndex = tabs.findIndex(t => t.id === aId);
      const tabList = tabs.map((t, i) => ({
        index: i,
        title: t.title || 'Untitled',
        contentLength: t.content.length,
      }));
      // If tabIndex is specified, return that tab's content; otherwise return the active tab
      const requestedIndex = data?.tabIndex;
      let tab;
      if (requestedIndex !== undefined && requestedIndex >= 0 && requestedIndex < tabs.length) {
        tab = tabs[requestedIndex];
      } else {
        tab = tabs.find(t => t.id === aId) || tabs[0];
      }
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
  // Listen for context usage updates from main process (only apply to the active conversation)
  useEffect(() => {
    const unsubscribe = window.api.onContextUsage((data: { percent: number; tokens: number; maxTokens: number; conversationId?: string }) => {
      // Only update indicator if the event belongs to the currently visible conversation
      // (or if no conversationId is provided, for backwards compatibility)
      if (!data.conversationId || data.conversationId === activeConversationIdRef.current) {
        setContextUsage(data);
      }
    });
    return () => unsubscribe();
  }, []);

  // Listen for live workspace task/project updates pushed from main process
  // This fires when workspace_update_task/project is called from any path (IPC or MCP tools)
  useEffect(() => {
    const unsubTask = window.api.onWorkspaceTaskUpdated((task) => {
      refreshTaskTabContent(task);
      bumpWorkspaceRefresh();
    });
    const unsubProject = window.api.onWorkspaceProjectUpdated((project) => {
      refreshProjectTabContent(project);
      bumpWorkspaceRefresh();
    });
    return () => { unsubTask(); unsubProject(); };
  }, [refreshTaskTabContent, refreshProjectTabContent, bumpWorkspaceRefresh]);

  // Listen for external workspace changes (file watcher on _index.json files)
  // This fires when tasks/projects are created externally (e.g. by the AI agent via write_file)
  useEffect(() => {
    const unsub = window.api.onWorkspaceChanged(() => {
      bumpWorkspaceRefresh();
    });
    return () => unsub();
  }, [bumpWorkspaceRefresh]);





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

  const handleSpeakMessage = useCallback(async (content: string, index: number) => {
    console.log('[SpeakBtn] clicked, index:', index, 'speakingMessageIndex:', speakingMessageIndex);
    console.log('[SpeakBtn] api.ttsSpeakText exists:', typeof window.api?.ttsSpeakText);
    console.log('[SpeakBtn] content length:', content?.length);
    if (speakingMessageIndex === index) {
      // Stop current speech
      await window.api.ttsStop();
      setSpeakingMessageIndex(null);
      return;
    }
    // Stop any ongoing speech first
    if (speakingMessageIndex !== null) {
      await window.api.ttsStop();
    }
    setSpeakingMessageIndex(index);
    try {
      console.log('[SpeakBtn] calling ttsSpeakText...');
      const result = await window.api.ttsSpeakText(content);
      console.log('[SpeakBtn] ttsSpeakText result:', result);
    } catch (err) {
      console.error('[SpeakBtn] TTS speak error:', err);
    }
    setSpeakingMessageIndex(null);
  }, [speakingMessageIndex]);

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

    // Auto-promote "todo" tasks to "in-progress" on first message
    if (activeTaskId && activeTaskStatus === 'todo' && messages.filter(m => m.role === 'user').length === 0) {
      setActiveTaskStatus('in-progress');
      window.api.workspaceUpdateTask({ id: activeTaskId, status: 'in-progress' })
        .then(() => bumpWorkspaceRefresh())
        .catch(err => console.error('Failed to auto-promote task to in-progress:', err));
    }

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
    // isLoading derived from streamingConversationIds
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
    userScrolledAwayRef.current = false;
    setShowScrollToBottom(false);

    // Use streaming
    window.api.chatStream(messagesToSend, { voiceMode: voiceMode || undefined, conversationId: activeConversationId || undefined });
  }, [input, streamingConversationIds, messages, pendingImages, pendingFiles, voiceMode, activeConversationId, activeTaskId, activeTaskStatus, bumpWorkspaceRefresh]);

  // Auto-send voice transcripts: when VoiceInput triggers onAutoSend,
  // set the input and flag, then this effect fires handleSubmit on the next render.
  useEffect(() => {
    if (voiceAutoSendPendingRef.current && input.trim() && !isLoading) {
      voiceAutoSendPendingRef.current = false;
      handleSubmit();
    }
  }, [input, streamingConversationIds, activeConversationId, handleSubmit]);

  const handleNewChat = useCallback(async () => {
    // Create a new conversation without confirmation prompt
    try {
      // Save current editor tabs before switching away
      flushEditorTabsBeforeSwitch();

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
        setContextUsage(result.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });
        // Clear editor for new conversation
        setEditorTabs([]);
        setActiveTabId('');
      }
    } catch (err) {
      console.error('Failed to create new conversation:', err);
    }
  }, []);


  const handleResetContext = useCallback(async () => {
    const confirmed = window.confirm(
      '⚠️ Reset Context Window?\n\n' +
      'This will clear the short-term memory (distilled context) for this conversation. ' +
      'The AI will lose track of what was discussed, decisions made, and in-progress work.\n\n' +
      'Chat messages will remain visible, but the AI won\'t remember them.\n\n' +
      'This is useful when the context becomes stale or confused.'
    );
    if (!confirmed) return;

    try {
      const result = await window.api.resetContext();
      if (result.success) {
        console.log('[App] Context reset successfully');
      } else {
        console.error('[App] Context reset failed:', result.error);
      }
    } catch (err) {
      console.error('[App] Failed to reset context:', err);
    }
  }, []);


  /** Clear the orange attention indicator for a conversation (e.g., when user clicks on it) */
  const handleClearAttention = useCallback((conversationId: string) => {
    setAttentionConversationIds(prev => {
      const next = new Set(prev);
      next.delete(conversationId);
      return next;
    });
    setAttentionSteadyConversationIds(prev => {
      const next = new Set(prev);
      next.delete(conversationId);
      return next;
    });
    const timer = attentionTimersRef.current.get(conversationId);
    if (timer) {
      clearTimeout(timer);
      attentionTimersRef.current.delete(conversationId);
    }
  }, []);



  const handleSwitchConversation = useCallback(async (id: string) => {
    try {
      // Clear attention blink for the conversation being switched to
      handleClearAttention(id);
      // Before switching away, cache current conversation's messages for background streaming
      const currentConvId = activeConversationIdRef.current;
      if (currentConvId && streamingConversationsRef.current.has(currentConvId)) {
        // Stream is in-flight — do NOT abort. Cache current messages so background
        // streaming can append the final assistant message when done.
        messagesMapRef.current.set(currentConvId, [...(messagesMapRef.current.get(currentConvId) || messages)]);
      }

      // Save current editor tabs state before switching away
      flushEditorTabsBeforeSwitch();

      const result = await window.api.switchConversation(id);
      if (result.success && result.data) {
        setActiveConversationId(id);
        setMessages(result.data.messages || []);
        setShowConversationList(false);
        setActiveTaskId(null); setActiveTaskStatus(null);
        setActiveProjectId(null);
        setShowProjectView(false);
        setError(null);
        setContextUsage(result.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });

        // Restore streaming state if the target conversation has a background stream
        if (streamingConversationsRef.current.has(id)) {
          streamingContentRef.current = streamingContentMapRef.current.get(id) || '';
          setStreamingContent(streamingContentRef.current);
          setActiveTools(activeToolsMapRef.current.get(id) || []);
        } else {
          streamingContentRef.current = '';
          setStreamingContent('');
          setActiveTools([]);
        }

        // Restore editor tabs for the target conversation
        const savedEditorState = editorTabsMapRef.current.get(id);
        if (savedEditorState && savedEditorState.tabs.length > 0) {
          setEditorTabs(savedEditorState.tabs);
          setActiveTabId(savedEditorState.activeTabId);
        } else {
          // No saved tabs — clear editor
          setEditorTabs([]);
          setActiveTabId('');
        }
      }
    } catch (err) {
      console.error('Failed to switch conversation:', err);
    }
  }, [messages, handleClearAttention]);

  const handleDeleteConversation = useCallback(async (id: string) => {
    try {
      const result = await window.api.deleteConversation(id);
      if (result.success && result.data) {
        // Remove cached editor tabs for deleted conversation
        editorTabsMapRef.current.delete(id);
        persistEditorTabsMap();
        setConversationList(result.data.conversations);
        if (result.data.activeId !== activeConversationId) {
          setActiveConversationId(result.data.activeId);
          // Load the new active conversation
          const loadResult = await window.api.switchConversation(result.data.activeId);
          if (loadResult.success && loadResult.data) {
            setMessages(loadResult.data.messages || []);
            setContextUsage(loadResult.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });
          } else {
            setMessages([]);
            setContextUsage({ percent: 0, tokens: 0, maxTokens: 200000 });
          }
          // Restore editor tabs for the new active conversation
          const savedEditorState = editorTabsMapRef.current.get(result.data.activeId);
          if (savedEditorState && savedEditorState.tabs.length > 0) {
            setEditorTabs(savedEditorState.tabs);
            setActiveTabId(savedEditorState.activeTabId);
          } else {
            setEditorTabs([]);
            setActiveTabId('');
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
    const safeTitle = repairMojibake(task.title);
    const safeBody = repairMojibake(task.body || '');
    const projectLink = task.projectId ? `\n**Project:** [Open project](avatar://project/${task.projectId})` : '';
    const md = [
      `# ${statusEmoji[task.status] || '⬜'} ${safeTitle}`,
      '',
      `**Status:** ${task.status}${projectLink}`,
      '',
      '---',
      '',
      safeBody || '_No description yet._',
    ].join('\n');

    setEditorVisible(true);
    setEditorTabs(prev => {
      const taskTabTitle = `📋 ${safeTitle}`;
      const existing = prev.find(t => t.title === taskTabTitle);
      if (existing) {
        setActiveTabId(existing.id);
        return prev.map(t => t.id === existing.id ? { ...t, content: md, ownerTaskId: task.id } : t);
      }
      const newTab = createTab(taskTabTitle, md, 'text', undefined, undefined, task.id);
      setActiveTabId(newTab.id);
      return [...prev, newTab];
    });
  }, []);

  const handleSelectTask = useCallback(async (task: TaskMeta) => {
    // Switch to the task's conversation and track the active task
    try {
      // Save current editor tabs before switching away, then clear them
      flushEditorTabsBeforeSwitch();
      setEditorTabs([]);

      const result = await window.api.switchConversation(task.conversationId);
      if (result.success && result.data) {
        setActiveConversationId(task.conversationId);
        setMessages(result.data.messages || []);
        setContextUsage(result.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });
        setActiveTaskId(task.id);
        setActiveTaskStatus(task.status);
        setActiveProjectId(null);
        setShowProjectView(false);
        setError(null);
        streamingContentRef.current = '';
        setStreamingContent('');
        setActiveTools([]);
        // isLoading derived from streamingConversationIds
      }
    } catch (err) {
      console.error('Failed to select task:', err);
    }

    // Show task details in editor — try disk first, then in-memory cache, then default
    try {
      // 1. Try loading from disk (source of truth for tasks)
      const diskResult = await window.api.workspaceLoadTaskTabs(task.id);
      if (diskResult.success && diskResult.data && diskResult.data.tabs.length > 0) {
        const diskTabs = diskResult.data.tabs.map(t => createTab(t.title, t.content, t.type as EditorTabType, t.filePath, undefined, t.ownerTaskId || task.id));
        // Preserve the tab IDs from the manifest for activeTabId matching
        const restoredTabs = diskResult.data.tabs.map((t, i) => ({ ...diskTabs[i], id: t.id, viewMode: (t.viewMode as any) || diskTabs[i].viewMode, ownerTaskId: t.ownerTaskId || task.id }));
        setEditorTabs(restoredTabs);
        setActiveTabId(diskResult.data.activeTabId || restoredTabs[0]?.id || '');
        // Also update in-memory cache
        editorTabsMapRef.current.set(task.id, { tabs: restoredTabs, activeTabId: diskResult.data.activeTabId });
      } else {
        // 2. Fall back to in-memory cache
        const savedEditorState = editorTabsMapRef.current.get(task.id);
        if (savedEditorState && savedEditorState.tabs.length > 0) {
          setEditorTabs(savedEditorState.tabs);
          setActiveTabId(savedEditorState.activeTabId);
        } else {
          // 3. Default: show task card
          const res = await window.api.workspaceGetTask(task.id);
          if (res.success && res.task) {
            showTaskInEditor(res.task);
          }
        }
      }
    } catch (err) {
      console.error('Failed to load task for editor:', err);
    }
  }, [showTaskInEditor, bumpWorkspaceRefresh, getEditorContextKey]);

  const handleSelectProject = useCallback(async (project: ProjectMeta) => {
    setActiveProjectId(project.id);
    setActiveTaskId(null); setActiveTaskStatus(null);
    setShowProjectView(false); // Don't show overlay — project goes to editor

    // Switch to the project's conversation (chat)
    if (project.conversationId) {
      try {
        // Save current editor tabs before switching away
        flushEditorTabsBeforeSwitch();

        const result = await window.api.switchConversation(project.conversationId);
        if (result.success && result.data) {
          setActiveConversationId(project.conversationId);
          setMessages(result.data.messages || []);
          setContextUsage(result.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });
          setError(null);
          streamingContentRef.current = '';
          setStreamingContent('');
          setActiveTools([]);
          // isLoading derived from streamingConversationIds
        }
      } catch (err) {
        console.error('Failed to switch to project conversation:', err);
      }
    }

    // Show project description in the editor — or restore saved tabs
    try {
      const savedEditorState = editorTabsMapRef.current.get(project.id);
      if (savedEditorState && savedEditorState.tabs.length > 0) {
        setEditorTabs(savedEditorState.tabs);
        setActiveTabId(savedEditorState.activeTabId);
      } else {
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
      }
    } catch (err) {
      console.error('Failed to load project for editor:', err);
    }
  }, [getEditorContextKey]);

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
      // Save current editor tabs before switching away
      flushEditorTabsBeforeSwitch();

      const result = await window.api.switchConversation(conversationId);
      if (result.success && result.data) {
        setActiveConversationId(conversationId);
        setMessages(result.data.messages || []);
        setContextUsage(result.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });
        setShowProjectView(false);
        setError(null);
        streamingContentRef.current = '';
        setStreamingContent('');
        setActiveTools([]);
        // isLoading derived from streamingConversationIds
      }
    } catch (err) {
      console.error('Failed to open project chat:', err);
    }

    // Restore saved editor tabs for this project's chat context
    const projectKey = activeProjectIdRef.current;
    if (projectKey) {
      const savedEditorState = editorTabsMapRef.current.get(projectKey);
      if (savedEditorState && savedEditorState.tabs.length > 0) {
        setEditorTabs(savedEditorState.tabs);
        setActiveTabId(savedEditorState.activeTabId);
      }
    }
  }, [getEditorContextKey]);

  const handleProjectSelectTask = useCallback(async (taskId: string, conversationId: string) => {
    try {
      // Save current editor tabs before switching away
      flushEditorTabsBeforeSwitch();

      const result = await window.api.switchConversation(conversationId);
      if (result.success && result.data) {
        setActiveConversationId(conversationId);
        setMessages(result.data.messages || []);
        setContextUsage(result.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });
        setActiveTaskId(taskId);
        // Fetch task status for auto-promote logic
        const taskRes = await window.api.workspaceGetTask(taskId);
        setActiveTaskStatus(taskRes.success && taskRes.task ? taskRes.task.status : null);
        setShowProjectView(false);
        setError(null);
        streamingContentRef.current = '';
        setStreamingContent('');
        setActiveTools([]);
        // isLoading derived from streamingConversationIds
      }
    } catch (err) {
      console.error('Failed to select project task:', err);
    }

    // Restore saved editor tabs for this task, or show task details
    try {
      const savedEditorState = editorTabsMapRef.current.get(taskId);
      if (savedEditorState && savedEditorState.tabs.length > 0) {
        setEditorTabs(savedEditorState.tabs);
        setActiveTabId(savedEditorState.activeTabId);
      } else {
        const res = await window.api.workspaceGetTask(taskId);
        if (res.success && res.task) {
          showTaskInEditor(res.task);
        }
      }
    } catch (err) {
      console.error('Failed to load task for editor:', err);
    }
  }, [getEditorContextKey, showTaskInEditor]);

  const handleNewTask = useCallback(async (title: string, projectId?: string) => {
    if (!title) return;
    try {
      // Save current editor tabs before switching away
      flushEditorTabsBeforeSwitch();

      const result = await window.api.workspaceCreateTask({ title, projectId });
      if (result.success && result.task) {
        // Switch to the new task's conversation
        const convResult = await window.api.switchConversation(result.task.conversationId);
        if (convResult.success) {
          setActiveConversationId(result.task.conversationId);
          setMessages(convResult.data?.messages || []);
          setContextUsage(convResult.contextUsage || { percent: 0, tokens: 0, maxTokens: 200000 });
          // Refresh conversation list
          const listResult = await window.api.listConversations();
          if (listResult.success && listResult.data) {
            setConversationList(listResult.data.conversations);
          }
          setActiveTaskId(result.task.id);
          setActiveTaskStatus(result.task.status || 'todo');
          setActiveProjectId(null);
          setShowProjectView(false);
          setError(null);
          streamingContentRef.current = '';
          setStreamingContent('');
          setActiveTools([]);
          // isLoading derived from streamingConversationIds
          bumpWorkspaceRefresh();
          // Clear editor for new task conversation
          setEditorTabs([]);
          setActiveTabId('');
        }
      }
    } catch (err) {
      console.error('Failed to create task:', err);
    }
  }, [bumpWorkspaceRefresh, getEditorContextKey]);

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
        setActiveTaskId(null); setActiveTaskStatus(null);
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

  const handleRenameTask = useCallback(async (taskId: string, newTitle: string) => {
    try {
      await window.api.workspaceUpdateTask({ id: taskId, title: newTitle });
      bumpWorkspaceRefresh();
    } catch (err) {
      console.error('Failed to rename task:', err);
    }
  }, [bumpWorkspaceRefresh]);

  const handleRenameProject = useCallback(async (projectId: string, newTitle: string) => {
    try {
      await window.api.workspaceUpdateProject({ id: projectId, title: newTitle });
      bumpWorkspaceRefresh();
    } catch (err) {
      console.error('Failed to rename project:', err);
    }
  }, [bumpWorkspaceRefresh]);

  const handleDeleteTask = useCallback(async (taskId: string) => {
    try {
      await window.api.workspaceDeleteTask(taskId);
      if (activeTaskId === taskId) setActiveTaskId(null); setActiveTaskStatus(null);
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
    setActiveTaskId(null); setActiveTaskStatus(null);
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

  // ─── Skills & Tools in Editor ──────────────────────────────────────

  const showSkillsInEditor = async () => {
    try {
      const result = await window.api.skillsList();
      const skills = result.success ? (result.skills || []) : [];
      const sourceLabels: Record<string, string> = {
        personal: '👤 Personal Skills',
        'built-in': '📦 Built-in Skills',
        enterprise: '🏢 Enterprise Skills',
      };
      const groups: Record<string, any[]> = {};
      for (const skill of skills) {
        const src = skill.source || 'built-in';
        if (!groups[src]) groups[src] = [];
        groups[src].push(skill);
      }
      const lines = ['# ⚡ Skills\n'];
      for (const src of ['personal', 'built-in', 'enterprise']) {
        if (!groups[src]?.length) continue;
        lines.push(`## ${sourceLabels[src]}\n`);
        for (const s of groups[src]) {
          lines.push(`### ${s.name}`);
          lines.push(`${s.description || '_No description_'}\n`);
          if (s.tags?.length) lines.push(`**Tags:** ${s.tags.join(', ')}\n`);
        }
      }
      if (skills.length === 0) lines.push('_No skills installed yet._\n');
      const md = lines.join('\n');
      const tabTitle = '⚡ Skills';
      setEditorVisible(true);
      setEditorTabs(prev => {
        const existing = prev.find(t => t.title === tabTitle);
        if (existing) {
          setActiveTabId(existing.id);
          return prev.map(t => t.id === existing.id ? { ...t, content: md } : t);
        }
        const newTab = createTab(tabTitle, md, 'text');
        setActiveTabId(newTab.id);
        return [...prev, newTab];
      });
    } catch {
      // ignore
    }
  };

  const showToolsInEditor = () => {
    const localToolNames = [
      'read_file', 'write_file', 'list_directory', 'execute_command', 'get_file_info',
      'set_editor_content', 'get_editor_content', 'append_editor_content', 'save_editor_to_file',
      'git_status', 'git_diff', 'git_add', 'git_commit', 'git_log', 'git_branch', 'git_checkout',
      'search_in_file', 'replace_in_file', 'insert_at_line', 'delete_lines',
    ];
    const localTools = availableTools.filter(t => localToolNames.includes(t.name));
    const gatewayTools = availableTools.filter(t => !localToolNames.includes(t.name));

    const renderToolsMd = (tools: McpTool[]) => tools.map(t => {
      const params = t.input_schema?.properties ? Object.entries(t.input_schema.properties) : [];
      let md = `### ${t.name}\n${t.description || '_No description_'}\n`;
      if (params.length > 0) {
        md += '\n| Parameter | Type | Required | Description |\n|-----------|------|----------|-------------|\n';
        for (const [name, schema] of params) {
          const s = schema as any;
          const req = t.input_schema.required?.includes(name) ? '✅' : '';
          md += `| \`${name}\` | ${s.type || ''} | ${req} | ${s.description || ''} |\n`;
        }
      }
      return md;
    }).join('\n');

    const lines = [`# 🔧 Available Tools (${availableTools.length})\n`];
    if (localTools.length > 0) {
      lines.push(`## 📁 Local Tools (${localTools.length})\n`);
      lines.push('In-process tools for filesystem, git, code editing, and artifact editor operations.\n');
      lines.push(renderToolsMd(localTools));
    }
    if (gatewayTools.length > 0) {
      lines.push(`## 🌐 Gateway Tools (${gatewayTools.length})\n`);
      lines.push('Remote tools from TrueFoundry MCP gateway.\n');
      lines.push(renderToolsMd(gatewayTools));
    }
    if (availableTools.length === 0) lines.push('_No tools available._\n');

    const md = lines.join('\n');
    const tabTitle = '🔧 Tools';
    setEditorVisible(true);
    setEditorTabs(prev => {
      const existing = prev.find(t => t.title === tabTitle);
      if (existing) {
        setActiveTabId(existing.id);
        return prev.map(t => t.id === existing.id ? { ...t, content: md } : t);
      }
      const newTab = createTab(tabTitle, md, 'text');
      setActiveTabId(newTab.id);
      return [...prev, newTab];
    });
  };

  const showMarketplaceInEditor = async () => {
    try {
      const result = await window.api.pluginBrowse({ limit: 100 });
      const plugins = result.success ? (result.plugins || []) : [];
      const stats = result.stats || {};

      // Group by category
      const byCategory: Record<string, any[]> = {};
      for (const p of plugins) {
        const cat = p.category || 'Uncategorized';
        if (!byCategory[cat]) byCategory[cat] = [];
        byCategory[cat].push(p);
      }

      const lines = [
        '# 🔌 Plugin Marketplace\n',
        `> **${stats.totalPlugins || plugins.length} plugins** available from [Pluginfish](https://pluginfish.odsai.astrazeneca.net) — AstraZeneca\'s internal plugin marketplace.\n`,
        '## 📊 At a Glance\n',
        '| Component | Count |',
        '|-----------|-------|',
        `| ⚡ Skills | ${stats.totalSkills || '—'} |`,
        `| 🔧 Commands | ${stats.totalCommands || '—'} |`,
        `| 🖥️ MCP Servers | ${stats.totalMcpServers || '—'} |`,
        `| 🪝 Hooks | ${stats.totalHooks || '—'} |`,
        '',
        '---\n',
        '## 💬 How to Use Plugins\n',
        'Just ask me in the chat! Here are some example prompts:\n',
        '| What you want | What to say |',
        '|---------------|-------------|',
        '| Browse all plugins | *"Browse the marketplace"* or *"Show me available plugins"* |',
        '| Search by topic | *"Search for plugins about git"* or *"Find architecture plugins"* |',
        '| Install a plugin | *"Install the git-boost plugin"* |',
        '| Uninstall | *"Uninstall the brand-standards plugin"* |',
        '| Start an MCP server | *"Start the MCP server from the figma plugin"* |',
        '| List installed | *"What plugins do I have installed?"* |',
        '| See hooks | *"List plugin hooks"* |',
        '',
        '---\n',
      ];

      // Render each category
      const categoryIcons: Record<string, string> = {
        'Development': '💻',
        'Productivity': '🚀',
        'Architecture': '🏗️',
        'Documentation': '📝',
        'Testing': '🧪',
        'Security': '🔒',
        'Data': '📊',
        'Research': '🔬',
        'Design': '🎨',
        'Infrastructure': '☁️',
      };

      for (const [category, catPlugins] of Object.entries(byCategory).sort((a, b) => a[0].localeCompare(b[0]))) {
        const icon = categoryIcons[category] || '📦';
        lines.push(`## ${icon} ${category} (${catPlugins.length})\n`);

        for (const p of catPlugins) {
          const badge = p.installed ? ' ✅ Installed' : '';
          const stars = p.stars ? ` ⭐ ${p.stars}` : '';
          const components: string[] = [];
          if (p.components.skills.length > 0) components.push(`${p.components.skills.length} skills`);
          if (p.components.commands.length > 0) components.push(`${p.components.commands.length} commands`);
          if (p.components.mcpServers.length > 0) components.push(`${p.components.mcpServers.length} MCP servers`);
          if (p.components.hooks.length > 0) components.push(`${p.components.hooks.length} hooks`);

          lines.push(`### ${p.displayName || p.name}${badge}${stars}`);
          lines.push(`${p.description || '_No description_'}\n`);
          lines.push(`**v${p.version}** · by ${p.author} · ${p.governanceGroup} · ${components.join(', ') || 'No components'}\n`);

          // List component details
          if (p.components.skills.length > 0) {
            lines.push(`<details><summary>⚡ Skills (${p.components.skills.length})</summary>\n`);
            for (const s of p.components.skills) {
              lines.push(`- **${s.name}** — ${s.description || '_No description_'}`);
            }
            lines.push('</details>\n');
          }
          if (p.components.commands.length > 0) {
            lines.push(`<details><summary>🔧 Commands (${p.components.commands.length})</summary>\n`);
            for (const c of p.components.commands) {
              lines.push(`- **${c.name}** — ${c.description || '_No description_'}`);
            }
            lines.push('</details>\n');
          }
          if (p.components.mcpServers.length > 0) {
            lines.push(`<details><summary>🖥️ MCP Servers (${p.components.mcpServers.length})</summary>\n`);
            for (const m of p.components.mcpServers) {
              lines.push(`- **${m.name}** — ${m.description || '_No description_'}`);
            }
            lines.push('</details>\n');
          }
        }
      }

      if (plugins.length === 0) {
        lines.push('_Could not load plugins from the marketplace. Check your network connection._\n');
      }

      const md = lines.join('\n');
      const tabTitle = '🔌 Marketplace';
      setEditorVisible(true);
      setEditorTabs(prev => {
        const existing = prev.find(t => t.title === tabTitle);
        if (existing) {
          setActiveTabId(existing.id);
          return prev.map(t => t.id === existing.id ? { ...t, content: md } : t);
        }
        const newTab = createTab(tabTitle, md, 'text');
        setActiveTabId(newTab.id);
        return [...prev, newTab];
      });
    } catch {
      // ignore
    }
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
  if (needsSetup === null || disclaimerAccepted === null) {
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

  // ─── Disclaimer screen (first run only) ───────────────────────────
  if (!disclaimerAccepted) {
    return (
      <div className="app">
        <div className="welcome" style={{ marginTop: '15vh' }}>
          <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
          <h2>⚠️ Disclaimer</h2>
          <div style={{
            background: 'var(--bg-secondary, #1e1e2e)',
            border: '1px solid var(--border, #333)',
            borderRadius: 8,
            padding: '24px 28px',
            maxWidth: 520,
            margin: '20px auto',
            textAlign: 'left',
            fontSize: 14,
            lineHeight: 1.8,
          }}>
            <p style={{ margin: 0 }}>
              <strong>AZ-Avatar</strong> is an agentic AI experiment and it has <strong>no guardrails</strong>.
              It has full access to your computer CLI and files.
              Agentic AI may be unpredictable. Use it at your own risk.
            </p>
          </div>
          <button
            className="start-here-btn"
            style={{ marginTop: 16, minWidth: 120 }}
            onClick={async () => {
              await window.api.acceptDisclaimer();
              setDisclaimerAccepted(true);
            }}
          >
            OK
          </button>
          <span className="welcome-credit">
            Developed by Aleix Puig and Claude — AI Enterprise Architecture
          </span>
        </div>
      </div>
    );
  }

  if (needsSetup) {
    const isDone = setupStep === 'profile-done';
    const isLoading = setupStep === 'profile-loading';

    return (
      <div className="app">
        <div className="welcome" style={{ marginTop: '15vh' }}>
          <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
          <h2>Welcome to AZ-Avatar</h2>
          <p className="tagline" style={{ maxWidth: 480, lineHeight: 1.6 }}>
            Sign in with your AstraZeneca account to get started.
          </p>

          <div style={{
            background: 'var(--bg-secondary, #1e1e2e)',
            border: '1px solid var(--border, #333)',
            borderRadius: 8,
            padding: '20px 24px',
            maxWidth: 520,
            margin: '16px auto',
            textAlign: 'center',
            fontSize: 13,
            lineHeight: 1.7,
          }}>
            {isDone && setupProfile ? (
              <div style={{ color: '#8b8' }}>
                Signed in as <strong>{setupProfile.name}</strong> ({setupProfile.id})
              </div>
            ) : (
              <button
                className="start-here-btn"
                style={{ padding: '10px 28px', fontSize: 14, background: '#4a6fa5' }}
                disabled={isLoading}
                onClick={async () => {
                  setSetupStep('profile-loading');
                  setSetupError(null);
                  try {
                    const result = await window.api.setupAzureProfile();
                    if (result.success && result.profile) {
                      setSetupProfile(result.profile);
                      setSetupStep('profile-done');
                      // Auto-proceed to chat
                      window.api.getSettingsInfo().then(info => {
                        if (info.avatarName) setAvatarName(info.avatarName);
                      }).catch(() => {});
                      setTimeout(() => setNeedsSetup(false), 600);
                    } else {
                      setSetupError(result.error || 'Sign-in failed — please try again');
                      setSetupStep('idle');
                    }
                  } catch (err) {
                    setSetupError(err instanceof Error ? err.message : String(err));
                    setSetupStep('idle');
                  }
                }}
              >
                {isLoading ? 'Signing in...' : 'Sign in with Microsoft'}
              </button>
            )}

            {/* Error display */}
            {setupError && (
              <div style={{
                marginTop: 12, padding: '8px 12px', borderRadius: 6,
                background: 'rgba(255, 80, 80, 0.12)', border: '1px solid rgba(255, 80, 80, 0.3)',
                color: '#f88', fontSize: 12,
              }}>
                {setupError}
              </div>
            )}
          </div>

          {/* Manual fallback */}
          <div style={{ marginTop: 12, fontSize: 12, color: '#888' }}>
            <span
              style={{ cursor: 'pointer', textDecoration: 'underline' }}
              onClick={() => window.api.openSettingsFile()}
            >
              Skip — set up manually
            </span>
            {' '}
            <span style={{ margin: '0 4px' }}>|</span>
            {' '}
            <span
              style={{ cursor: 'pointer', textDecoration: 'underline' }}
              onClick={async () => {
                setSetupReloading(true);
                try {
                  const result = await window.api.reloadSettings();
                  if (result.success && !result.needsSetup) {
                    window.api.getSettingsInfo().then(info => {
                      if (info.avatarName) setAvatarName(info.avatarName);
                    }).catch(() => {});
                    setNeedsSetup(false);
                  } else {
                    setSetupReloading(false);
                  }
                } catch {
                  setSetupReloading(false);
                }
              }}
            >
              {setupReloading ? 'Reloading...' : 'Reload settings'}
            </span>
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
            onClick={() => setVoiceMode(v => {
              if (v) {
                // Turning voice OFF — immediately stop any playing TTS audio
                window.api.ttsStop?.();
              }
              return !v;
            })}
            title={voiceMode ? 'Voice mode ON — responses will be spoken aloud' : 'Voice mode OFF — click to enable'}
          >
            {voiceMode ? '🔊 Voice ON' : '🔇 Voice'}
          </button>
          <button
            className="voice-settings-btn"
            onClick={() => setShowVoiceSelector(true)}
            title="Select TTS voice"
          >
            ⚙️
          </button>
        </div>
        <div className="header-info">
          {config && (
            <div className="model-picker-wrapper">
              <button
                className="model-picker-button"
                onClick={async () => {
                  if (showModelPicker) {
                    setShowModelPicker(false);
                    return;
                  }
                  setShowModelPicker(true);
                  if (availableModels.length === 0) {
                    setModelsLoading(true);
                    try {
                      const result = await window.api.listModels();
                      if (result.success && result.models) {
                        setAvailableModels(result.models);
                      }
                    } catch (err) {
                      console.error('Failed to list models:', err);
                    } finally {
                      setModelsLoading(false);
                    }
                  }
                }}
                title="Click to switch AI model"
              >
                {config.model.split('/').pop()?.split(':')[0] || config.model}
                <span className="model-picker-caret">▾</span>
              </button>
              {showModelPicker && (
                <div className="model-picker-dropdown">
                  {modelsLoading ? (
                    <div className="model-picker-loading">Loading models…</div>
                  ) : (
                    availableModels.map(m => {
                      const shortName = m.id.split('/').pop() || m.id;
                      const isActive = m.id === config.model;
                      return (
                        <button
                          key={m.id}
                          className={`model-picker-item${isActive ? ' active' : ''}`}
                          onClick={async () => {
                            if (isActive) {
                              setShowModelPicker(false);
                              return;
                            }
                            const result = await window.api.switchModel(m.id);
                            if (result.success) {
                              setConfig({ ...config, model: m.id });
                            }
                            setShowModelPicker(false);
                          }}
                          title={m.id}
                        >
                          <span className="model-picker-item-name">{shortName}</span>
                          <span className="model-picker-item-provider">{m.owned_by}</span>
                          {isActive && <span className="model-picker-item-check">✓</span>}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
          <button
            className="tools-button"
            onClick={() => setEditorVisible(!editorVisible)}
            title={editorVisible ? "Hide editor" : "Show editor"}
          >
            📝 Editor
          </button>
          <button
            className="tools-button"
            onClick={showSkillsInEditor}
            title="View Skills"
          >
            ⚡ Skills
          </button>
          {availableTools.length > 0 && (
            <button
              className="tools-button"
              onClick={showToolsInEditor}
              title="View available tools"
            >
              🔧 {availableTools.length} tools
            </button>
          )}
          <button
            className="tools-button"
            onClick={showMarketplaceInEditor}
            title="Browse Plugin Marketplace"
          >
            🔌 Marketplace
          </button>

          <span className="version-label" title="AZ-Avatar version">v{__APP_VERSION__}</span>
        </div>
      </header>


      <div className={`main-content ${editorVisible ? 'split-view' : ''}`} ref={mainContentRef}>
        {/* Docked Workspace Navigator */}
        {showWorkspaceNav && (
          <>
          <WorkspaceNavigator
            style={{ width: navWidthPx, flex: 'none' }}
            activeConversationId={activeConversationId}
            conversationList={conversationList}
            streamingConversationIds={streamingConversationIds}
            attentionConversationIds={attentionConversationIds}
            attentionSteadyConversationIds={attentionSteadyConversationIds}
            onClearAttention={handleClearAttention}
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
            onRenameTask={handleRenameTask}
            onRenameProject={handleRenameProject}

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
            onResetContext={handleResetContext}
            contextUsage={contextUsage}
            conversationId={activeConversationId}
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
            onResetContext={handleResetContext}
            contextUsage={contextUsage}
            conversationId={activeConversationId}
          />
        )}
        {/* Minimal header bar when no task/project is active — just shows reset context */}
        {!activeTaskId && !activeProjectId && (
          <div className="task-view-header minimal-header">
            <div className="task-view-left" />
            <div className="task-view-right">
              <ContextIndicator percent={contextUsage.percent} tokens={contextUsage.tokens} maxTokens={contextUsage.maxTokens} conversationId={activeConversationId} />
              <button
                className="reset-context-btn"
                onClick={handleResetContext}
                title="Clear the AI's short-term memory for this conversation"
              >
                🧹 Reset Context
              </button>
            </div>
          </div>
        )}

        <div className="chat-container" ref={chatContainerRef} onScroll={handleChatScroll}>
        {messages.length === 0 && !streamingContent ? (
          <div className="welcome">
            <img src={azLogo} alt="AZ Logo" className="welcome-logo" />
            <h2>Welcome to AZ-Avatar</h2>
            <p className="tagline">
              Talk to your agentic avatar and make things done.
            </p>
            {!tutorialShown && (
            <button
              className="start-here-btn"
              onClick={() => {
                const tutorialMessage: Message = {
                  role: 'user',
                  content: 'Start the tutorial — show me what you can do!',
                };
                setMessages([tutorialMessage]);
                setError(null);
                streamingContentRef.current = '';
                setStreamingContent('');
                setActiveTools([]);
                isNearBottomRef.current = true;
                userScrolledAwayRef.current = false;
                setShowScrollToBottom(false);
                // Register this conversation as streaming
                if (activeConversationId) {
                  streamingConversationsRef.current.add(activeConversationId);
                  streamingContentMapRef.current.set(activeConversationId, '');
                  setStreamingConversationIds(prev => new Set(prev).add(activeConversationId));
                }
                window.api.chatStream([tutorialMessage], { voiceMode: voiceMode || undefined, conversationId: activeConversationId || undefined });
                // Mark tutorial as shown so it won't appear again
                setTutorialShown(true);
                window.api.markTutorialShown().catch(() => {});
              }}
            >
              🚀 Start tutorial
            </button>
            )}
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
              onSpeakMessage={handleSpeakMessage}
              speakingMessageIndex={speakingMessageIndex}
              onA2AReply={handleA2AReply}
              onA2ANewMessage={handleA2ANewMessage}
              onAddMessage={handleAddMessage}
            />

        )}
        </div>
        {showScrollToBottom && (
          <button
            className="scroll-to-bottom-btn"
            onClick={handleScrollToBottom}
            title="Scroll to bottom"
          >
            ↓
          </button>
        )}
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
              <button className={`stop-button${isStopping ? ' stopping' : ''}`} onClick={() => {
                  if (!isStopping) {
                    setStoppingConversationIds(prev => new Set(prev).add(activeConversationId));
                    window.api.abortStream(activeConversationId || undefined);
                  }
                }} disabled={isStopping}>
                <span className="stop-spinner"></span>
                <span className="stop-label">{isStopping ? 'Stopping…' : 'Stop'}</span>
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
      {showVoiceSelector && (
        <VoiceSelector onClose={() => setShowVoiceSelector(false)} />
      )}
    </div>
  );
}

export default App;
