/**
 * CellOutput.tsx — Renders outputs of a notebook cell.
 * Supports: text streams, execute_result, display_data (images, HTML), errors.
 */
import React from 'react';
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

function renderOutput(output: NotebookCellOutput, index: number): React.ReactNode {
  switch (output.output_type) {
    case 'stream': {
      const text = joinText(output.text);
      const isError = output.name === 'stderr';
      return (
        <pre key={index} className={`cell-output-stream ${isError ? 'cell-output-stderr' : ''}`}>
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
        return <div key={index} className="cell-output-html" dangerouslySetInnerHTML={{ __html: joinText(data['text/html']) }} />;
      }
      if (data['text/plain']) {
        return <pre key={index} className="cell-output-text">{stripAnsi(joinText(data['text/plain']))}</pre>;
      }
      return null;
    }
    case 'error': {
      const traceback = (output.traceback || []).map(stripAnsi).join('\n');
      return <pre key={index} className="cell-output-error">{traceback || `${output.ename}: ${output.evalue}`}</pre>;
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
