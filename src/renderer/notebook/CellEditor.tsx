/**
 * CellEditor.tsx — A single notebook cell with editable source and outputs.
 * Code cells use a "highlighted overlay" technique: a Prism-highlighted <pre>
 * is shown underneath a transparent <textarea>, giving syntax highlighting
 * during editing. Markdown cells show rendered preview unless in edit mode.
 */
import React, { useCallback, useRef, useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import Prism from 'prismjs';
import { NotebookCell } from './NotebookTypes';
import CellOutput from './CellOutput';

interface CellEditorProps {
  cell: NotebookCell;
  index: number;
  isSelected: boolean;
  isEditing: boolean;
  onSelect: (id: string) => void;
  onDoubleClick: (id: string) => void;
  onSourceChange: (id: string, source: string[]) => void;
  onRun: (id: string) => void;
  onDelete: (id: string) => void;
  onMoveUp: (id: string) => void;
  onMoveDown: (id: string) => void;
  onTypeChange: (id: string, newType: 'code' | 'markdown' | 'raw') => void;
}

/** Map notebook kernel language to Prism grammar key */
function getPrismLang(cell: NotebookCell): string {
  const meta = cell.metadata as any;
  const lang = meta?.language || meta?.kernelspec?.language || 'python';
  const map: Record<string, string> = {
    python: 'python', python3: 'python', py: 'python',
    javascript: 'javascript', js: 'javascript',
    typescript: 'typescript', ts: 'typescript',
    jsx: 'jsx', tsx: 'tsx',
    java: 'java', c: 'c', cpp: 'cpp', csharp: 'csharp',
    go: 'go', rust: 'rust', ruby: 'ruby', php: 'php',
    swift: 'swift', kotlin: 'kotlin',
    html: 'markup', xml: 'markup', svg: 'markup',
  };
  return map[lang.toLowerCase()] || 'python';
}

/** Highlight source code with PrismJS, returns HTML string */
function highlightCode(source: string, lang: string): string {
  const grammar = Prism.languages[lang];
  if (!grammar) return escapeHtml(source);
  return Prism.highlight(source, grammar, lang);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const CellEditor: React.FC<CellEditorProps> = ({
  cell, index, isSelected, isEditing, onSelect, onDoubleClick, onSourceChange,
  onRun, onDelete, onMoveUp, onMoveDown, onTypeChange,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const source = cell.source.join('');

  // Code cells: track whether the user is actively editing (textarea focused)
  const [codeEditing, setCodeEditing] = useState(false);

  // Sync textarea scroll with the highlighted backdrop
  const backdropRef = useRef<HTMLPreElement>(null);
  const handleScroll = useCallback(() => {
    if (textareaRef.current && backdropRef.current) {
      backdropRef.current.scrollTop = textareaRef.current.scrollTop;
      backdropRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  }, []);

  const adjustHeight = useCallback(() => {
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = 'auto';
      ta.style.height = `${ta.scrollHeight}px`;
    }
  }, []);

  useEffect(() => { adjustHeight(); }, [source, adjustHeight]);

  // When entering edit mode, wait for the textarea to mount then adjust height and focus
  useEffect(() => {
    if ((isEditing || codeEditing) && textareaRef.current) {
      requestAnimationFrame(() => {
        adjustHeight();
        textareaRef.current?.focus();
        // Place cursor at end of content
        if (textareaRef.current) {
          const len = textareaRef.current.value.length;
          textareaRef.current.selectionStart = len;
          textareaRef.current.selectionEnd = len;
        }
      });
    }
  }, [isEditing, codeEditing, adjustHeight]);

  // Exit code editing when cell is deselected
  useEffect(() => {
    if (!isSelected) setCodeEditing(false);
  }, [isSelected]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const lines = e.target.value.split('\n').map((line, i, arr) =>
      i < arr.length - 1 ? line + '\n' : line
    );
    onSourceChange(cell.id, lines);
    adjustHeight();
  }, [cell.id, onSourceChange, adjustHeight]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      setCodeEditing(false);
      onRun(cell.id);
    }
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const ta = textareaRef.current;
      if (ta) {
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const newVal = ta.value.substring(0, start) + '    ' + ta.value.substring(end);
        const lines = newVal.split('\n').map((line, i, arr) =>
          i < arr.length - 1 ? line + '\n' : line
        );
        onSourceChange(cell.id, lines);
        requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = start + 4; });
      }
    }
    if (e.key === 'Escape') {
      setCodeEditing(false);
      (e.target as HTMLElement).blur();
    }
  }, [cell.id, onRun, onSourceChange]);

  const execLabel = cell.executing ? '*' : (cell.execution_count ?? ' ');

  // Markdown cells: show rendered preview unless in edit mode (double-click)
  const showMarkdownPreview = cell.cell_type === 'markdown' && !isEditing;

  // Syntax-highlighted HTML for code cells
  const prismLang = useMemo(() => getPrismLang(cell), [cell]);
  const highlightedHtml = useMemo(() => {
    if (cell.cell_type !== 'code') return '';
    // Add a trailing newline so the highlighted pre matches textarea height
    return highlightCode(source, prismLang) + '\n';
  }, [source, prismLang, cell.cell_type]);

  // Code cell: show highlighted preview when not editing, overlay editor when editing
  const showCodePreview = cell.cell_type === 'code' && !codeEditing;

  return (
    <div
      className={`nb-cell ${isSelected ? 'nb-cell-selected' : ''} nb-cell-${cell.cell_type}`}
      onClick={() => onSelect(cell.id)}
      onDoubleClick={() => {
        if (cell.cell_type === 'markdown') {
          onDoubleClick(cell.id);
        } else if (cell.cell_type === 'code') {
          setCodeEditing(true);
        }
      }}
    >
      <div className="nb-cell-gutter">
        {cell.cell_type === 'code' && <span className="nb-exec-count">[{execLabel}]</span>}
        {cell.cell_type === 'markdown' && <span className="nb-cell-type-badge">MD</span>}
        {cell.cell_type === 'raw' && <span className="nb-cell-type-badge">Raw</span>}
      </div>
      <div className="nb-cell-content">
        {isSelected && (
          <div className="nb-cell-toolbar">
            <button onClick={(e) => { e.stopPropagation(); setCodeEditing(false); onRun(cell.id); }} title="Run (Shift+Enter)">▶</button>
            <select value={cell.cell_type} onChange={(e) => onTypeChange(cell.id, e.target.value as any)}
                    onClick={(e) => e.stopPropagation()}>
              <option value="code">Code</option>
              <option value="markdown">Markdown</option>
              <option value="raw">Raw</option>
            </select>
            <button onClick={(e) => { e.stopPropagation(); onMoveUp(cell.id); }} title="Move up">↑</button>
            <button onClick={(e) => { e.stopPropagation(); onMoveDown(cell.id); }} title="Move down">↓</button>
            <button onClick={(e) => { e.stopPropagation(); onDelete(cell.id); }} title="Delete" className="nb-btn-danger">✕</button>
          </div>
        )}
        {showMarkdownPreview ? (
          <div className="nb-markdown-preview">
            <ReactMarkdown>{source || '*empty markdown cell*'}</ReactMarkdown>
          </div>
        ) : cell.cell_type === 'code' ? (
          /* Code cell: always show highlighted overlay; textarea appears on edit */
          showCodePreview ? (
            /* Read-only highlighted preview — click to edit */
            <pre
              className={`nb-code-highlight language-${prismLang}`}
              onClick={() => setCodeEditing(true)}
            >
              <code dangerouslySetInnerHTML={{ __html: highlightedHtml || '\n' }} />
            </pre>
          ) : (
            /* Editing mode: transparent textarea over highlighted backdrop */
            <div className="nb-code-editor-container">
              <pre
                ref={backdropRef}
                className={`nb-code-backdrop language-${prismLang}`}
                aria-hidden="true"
              >
                <code dangerouslySetInnerHTML={{ __html: highlightedHtml || '\n' }} />
              </pre>
              <textarea
                ref={textareaRef}
                className="nb-code-textarea"
                value={source}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                onScroll={handleScroll}
                onBlur={() => setCodeEditing(false)}
                spellCheck={false}
              />
            </div>
          )
        ) : (
          /* Markdown edit mode or raw cells — plain textarea */
          <textarea
            ref={textareaRef}
            className={`nb-cell-source ${cell.cell_type === 'code' ? 'nb-cell-source-code' : ''}`}
            value={source}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onBlur={() => { if (cell.cell_type === 'code') setCodeEditing(false); }}
            spellCheck={false}
            rows={Math.max(source.split('\n').length, 3)}
          />
        )}
        {cell.cell_type === 'code' && <CellOutput outputs={cell.outputs} />}
      </div>
    </div>
  );
};

export default React.memo(CellEditor);
