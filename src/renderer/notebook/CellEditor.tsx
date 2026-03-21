/**
 * CellEditor.tsx — A single notebook cell with editable source and outputs.
 * Code cells use a syntax-highlighted overlay (PrismJS) behind a transparent textarea.
 * Markdown cells show rendered preview unless in edit mode (double-click to edit).
 */
import React, { useCallback, useRef, useEffect, useMemo } from 'react';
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

  const adjustHeight = useCallback(() => {
    const ta = textareaRef.current;
    if (ta) { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`; }
  }, []);

  useEffect(() => { adjustHeight(); }, [source, adjustHeight]);

  // Auto-focus textarea when entering edit mode
  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [isEditing]);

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
  }, [cell.id, onRun, onSourceChange]);

  const execLabel = cell.executing ? '*' : (cell.execution_count ?? ' ');

  // Markdown cells: show rendered preview unless in edit mode (double-click)
  const showMarkdownPreview = cell.cell_type === 'markdown' && !isEditing;

  // Syntax-highlighted HTML for code cells
  const prismLang = useMemo(() => getPrismLang(cell), [cell]);
  const highlightedHtml = useMemo(() => {
    if (cell.cell_type !== 'code') return '';
    return highlightCode(source, prismLang);
  }, [source, prismLang, cell.cell_type]);

  // Ensure highlighted <pre> ends with newline so it matches textarea height
  const displayHtml = highlightedHtml + '\n';

  return (
    <div
      className={`nb-cell ${isSelected ? 'nb-cell-selected' : ''} nb-cell-${cell.cell_type}`}
      onClick={() => onSelect(cell.id)}
      onDoubleClick={() => onDoubleClick(cell.id)}
    >
      <div className="nb-cell-gutter">
        {cell.cell_type === 'code' && <span className="nb-exec-count">[{execLabel}]</span>}
        {cell.cell_type === 'markdown' && <span className="nb-cell-type-badge">MD</span>}
        {cell.cell_type === 'raw' && <span className="nb-cell-type-badge">Raw</span>}
      </div>
      <div className="nb-cell-content">
        {isSelected && (
          <div className="nb-cell-toolbar">
            <button onClick={(e) => { e.stopPropagation(); onRun(cell.id); }} title="Run (Shift+Enter)">▶</button>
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
          /* Syntax-highlighted code editor: overlay <pre> + transparent <textarea> */
          <div className="nb-code-editor">
            <pre className={`nb-code-highlight language-${prismLang}`} aria-hidden="true">
              <code dangerouslySetInnerHTML={{ __html: displayHtml }} />
            </pre>
            <textarea
              ref={textareaRef}
              className="nb-cell-source nb-cell-source-overlay"
              value={source}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              spellCheck={false}
              rows={1}
            />
          </div>
        ) : (
          /* Markdown edit mode or raw cells */
          <textarea ref={textareaRef} className="nb-cell-source" value={source}
                    onChange={handleChange} onKeyDown={handleKeyDown} spellCheck={false} rows={1} />
        )}
        {cell.cell_type === 'code' && <CellOutput outputs={cell.outputs} />}
      </div>
    </div>
  );
};

export default React.memo(CellEditor);
