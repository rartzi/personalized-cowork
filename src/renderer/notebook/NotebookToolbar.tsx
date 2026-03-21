/**
 * NotebookToolbar.tsx — Top toolbar for the notebook editor.
 */
import React from 'react';
import { KernelSpec, KernelInfo } from './NotebookTypes';

interface NotebookToolbarProps {
  kernelSpecs: KernelSpec[];
  activeKernel: KernelInfo | null;
  kernelBusy: boolean;
  serverRunning: boolean;
  connecting: boolean;
  dirty: boolean;
  onStartServer: () => void;
  onSelectKernel: (specName: string) => void;
  onRestartKernel: () => void;
  onInterruptKernel: () => void;
  onRunAll: () => void;
  onRunSelected: () => void;
  onAddCell: (type: 'code' | 'markdown') => void;
  onSave: () => void;
}

const NotebookToolbar: React.FC<NotebookToolbarProps> = ({
  kernelSpecs, activeKernel, kernelBusy, serverRunning, connecting, dirty,
  onStartServer, onSelectKernel, onRestartKernel, onInterruptKernel,
  onRunAll, onRunSelected, onAddCell, onSave,
}) => {
  const kernelStatus = activeKernel
    ? kernelBusy ? '🟡 Busy' : '🟢 Idle'
    : serverRunning ? '⚪ No kernel' : '⚫ Disconnected';

  return (
    <div className="nb-toolbar">
      <div className="nb-toolbar-left">
        <button onClick={onSave} title="Save notebook" className={dirty ? 'nb-btn-dirty' : ''}>
          💾{dirty ? '*' : ''}
        </button>
        <button onClick={() => onAddCell('code')} title="Add code cell">+ Code</button>
        <button onClick={() => onAddCell('markdown')} title="Add markdown cell">+ MD</button>
        <div className="nb-toolbar-sep" />
        <button onClick={onRunSelected} title="Run selected cell (Shift+Enter)">▶ Run</button>
        <button onClick={onRunAll} title="Run all cells">⏩ Run All</button>
        {kernelBusy && (
          <button onClick={onInterruptKernel} title="Interrupt kernel" className="nb-btn-danger">⏹ Stop</button>
        )}
      </div>
      <div className="nb-toolbar-right">
        <span className="nb-kernel-status">{kernelStatus}</span>
        {!serverRunning ? (
          <button onClick={onStartServer} disabled={connecting}>
            {connecting ? '⏳ Connecting...' : '🚀 Start Jupyter'}
          </button>
        ) : (
          <>
            <select value={activeKernel?.name || ''} onChange={(e) => onSelectKernel(e.target.value)} title="Select kernel">
              <option value="" disabled>Select kernel...</option>
              {kernelSpecs.map(spec => (
                <option key={spec.name} value={spec.name}>{spec.displayName}</option>
              ))}
            </select>
            {activeKernel && <button onClick={onRestartKernel} title="Restart kernel">🔄</button>}
          </>
        )}
      </div>
    </div>
  );
};

export default React.memo(NotebookToolbar);
