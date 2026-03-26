/**
 * CellOutput.tsx — Renders outputs of a notebook cell.
 * Supports: text streams, execute_result, display_data (images, HTML), errors.
 * Each output block has a copy button (hover-visible) for easy clipboard access.
 */
import React, { useState, useCallback, useRef } from 'react';
import { NotebookCellOutput } from './NotebookTypes';

interface CellOutputProps {
  outputs: NotebookCellOutput[];
}

function joinText(text: string | string[] | undefined): string {
  if (!text) return '';
  return Array.isArray(text) ? text.join('') : text;
}

function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

/** Extract plain-text content from an output for clipboard copying. */
function getOutputText(output: NotebookCellOutput): string | null {
  switch (output.output_type) {
    case 'stream':
      return stripAnsi(joinText(output.text));
    case 'execute_result':
    case 'display_data': {
      const data = output.data || {};
      // Prefer plain text, then HTML (strip tags), then null for images
      if (data['text/plain']) return stripAnsi(joinText(data['text/plain']));
      if (data['text/html']) {
        // Extract text from HTML using a temporary element
        const tmp = document.createElement('div');
        tmp.innerHTML = joinText(data['text/html']);
        return tmp.textContent || tmp.innerText || '';
      }
      return null;
    }
    case 'error': {
      const traceback = (output.traceback || []).map(stripAnsi).join('\n');
      return traceback || `${output.ename}: ${output.evalue}`;
    }
    default:
      return null;
  }
}

/** Small copy button that appears on hover over an output block. */
const CopyOutputButton: React.FC<{ getText: () => string | null }> = ({ getText }) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>();

  const handleCopy = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    const text = getText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      console.error('Failed to copy output:', err);
    }
  }, [getText]);

  return (
    <button
      className={`cell-output-copy-btn ${copied ? 'copied' : ''}`}
      onClick={handleCopy}
      title={copied ? 'Copied!' : 'Copy output'}
    >
      {copied ? '✓' : '⧉'}
    </button>
  );
};

function renderOutput(output: NotebookCellOutput, index: number): React.ReactNode {
  const textGetter = () => getOutputText(output);
  const copyable = getOutputText(output) !== null;

  const wrapWithCopy = (content: React.ReactNode) => (
    <div key={index} className="cell-output-wrapper">
      {copyable && <CopyOutputButton getText={textGetter} />}
      {content}
    </div>
  );

  switch (output.output_type) {
    case 'stream': {
      const text = joinText(output.text);
      const isError = output.name === 'stderr';
      return wrapWithCopy(
        <pre className={`cell-output-stream ${isError ? 'cell-output-stderr' : ''}`}>
          {stripAnsi(text)}
        </pre>
      );
    }
    case 'execute_result':
    case 'display_data': {
      const data = output.data || {};
      if (data['image/png']) {
        const imgData = Array.isArray(data['image/png']) ? data['image/png'].join('') : data['image/png'];
        return (
          <div key={index} className="cell-output-image">
            <img src={`data:image/png;base64,${imgData}`} alt="output" />
          </div>
        );
      }
      if (data['image/svg+xml']) {
        return <div key={index} className="cell-output-image" dangerouslySetInnerHTML={{ __html: joinText(data['image/svg+xml']) }} />;
      }
      if (data['text/html']) {
        return wrapWithCopy(
          <div className="cell-output-html" dangerouslySetInnerHTML={{ __html: joinText(data['text/html']) }} />
        );
      }
      if (data['text/plain']) {
        return wrapWithCopy(
          <pre className="cell-output-text">{stripAnsi(joinText(data['text/plain']))}</pre>
        );
      }
      return null;
    }
    case 'error': {
      const traceback = (output.traceback || []).map(stripAnsi).join('\n');
      return wrapWithCopy(
        <pre className="cell-output-error">{traceback || `${output.ename}: ${output.evalue}`}</pre>
      );
    }
    default:
      return null;
  }
}

const CellOutput: React.FC<CellOutputProps> = ({ outputs }) => {
  if (!outputs || outputs.length === 0) return null;
  return <div className="cell-outputs">{outputs.map((o, i) => renderOutput(o, i))}</div>;
};

export default React.memo(CellOutput);
