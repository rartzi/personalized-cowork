/**
 * NotebookEditor.tsx — Main interactive notebook editor component.
 * Manages: server connection, kernel lifecycle, cell state, execution.
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { NotebookDocument, NotebookCell, KernelSpec, KernelInfo, CellOutputEvent } from './NotebookTypes';
import NotebookToolbar from './NotebookToolbar';
import CellEditor from './CellEditor';
import './notebook-editor.css';

const api = (window as any).api;

interface NotebookEditorProps {
  content: string;
  filePath?: string;
}

function uid(): string {
  return Math.random().toString(36).substring(2, 10);
}

function parseNotebook(json: string): NotebookDocument {
  const nb = JSON.parse(json);
  const cells: NotebookCell[] = (nb.cells || []).map((c: any) => ({
    id: c.id || uid(),
    cell_type: c.cell_type || 'code',
    source: Array.isArray(c.source) ? c.source : [c.source || ''],
    metadata: c.metadata || {},
    outputs: c.outputs || [],
    execution_count: c.execution_count ?? null,
    executing: false,
  }));
  return {
    nbformat: nb.nbformat || 4,
    nbformat_minor: nb.nbformat_minor || 5,
    metadata: nb.metadata || {},
    cells,
  };
}

function serializeNotebook(doc: NotebookDocument): string {
  const nb = {
    nbformat: doc.nbformat,
    nbformat_minor: doc.nbformat_minor,
    metadata: doc.metadata,
    cells: doc.cells.map(c => ({
      id: c.id,
      cell_type: c.cell_type,
      source: c.source,
      metadata: c.metadata,
      ...(c.cell_type === 'code' ? { outputs: c.outputs, execution_count: c.execution_count } : {}),
    })),
  };
  return JSON.stringify(nb, null, 1);
}

function convertOutput(output: CellOutputEvent['output'], execCount: number): any {
  switch (output.type) {
    case 'stream':
      return { output_type: 'stream', name: output.content.name || 'stdout', text: [output.content.text as string] };
    case 'execute_result':
      return { output_type: 'execute_result', data: output.content.data, metadata: output.content.metadata || {}, execution_count: execCount };
    case 'display_data':
      return { output_type: 'display_data', data: output.content.data, metadata: output.content.metadata || {} };
    case 'error':
      return { output_type: 'error', ename: output.content.ename, evalue: output.content.evalue, traceback: output.content.traceback || [] };
    default:
      return null;
  }
}

const NotebookEditor: React.FC<NotebookEditorProps> = ({ content, filePath }) => {
  const [doc, setDoc] = useState<NotebookDocument>(() => parseNotebook(content));
  const [selectedCell, setSelectedCell] = useState<string>(doc.cells[0]?.id || '');
  const [editingCell, setEditingCell] = useState<string>('');
  const [dirty, setDirty] = useState(false);

  // Re-parse when content prop changes (e.g. file read completes after initial mount)
  const prevContentRef = useRef(content);
  useEffect(() => {
    if (content !== prevContentRef.current) {
      prevContentRef.current = content;
      try {
        const newDoc = parseNotebook(content);
        if (newDoc.cells.length > 0) {
          setDoc(newDoc);
          setSelectedCell(newDoc.cells[0]?.id || '');
          setDirty(false);
        }
      } catch (e) {
        console.error('[NotebookEditor] Failed to re-parse content:', e);
      }
    }
  }, [content]);
  const [serverRunning, setServerRunning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [kernelSpecs, setKernelSpecs] = useState<KernelSpec[]>([]);
  const [activeKernel, setActiveKernel] = useState<KernelInfo | null>(null);
  const [kernelBusy, setKernelBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const execCountRef = useRef(0);
  const docRef = useRef(doc);
  const activeKernelRef = useRef(activeKernel);
  docRef.current = doc;
  activeKernelRef.current = activeKernel;

  // Track whether setCwd has been confirmed working for this kernel session
  const cwdSetRef = useRef(false);

  // Listen for cell output, status, done, and error events from backend
  useEffect(() => {
    const cleanups: (() => void)[] = [];

    if (api?.onJupyterCellOutput) {
      cleanups.push(api.onJupyterCellOutput((data: CellOutputEvent) => {
        const { cellId, output } = data;

        // Capture setCwd diagnostic output for logging
        if (cellId === '__cwd__') {
          if (output.type === 'stream') {
            console.log('[Notebook] setCwd output:', output.content.text);
          } else if (output.type === 'error') {
            console.error('[Notebook] setCwd error:', output.content.ename, output.content.evalue);
          }
          return; // Don't add to any cell
        }

        const newOutput = convertOutput(output, execCountRef.current);
        if (!newOutput) return;
        setDoc(prev => ({
          ...prev,
          cells: prev.cells.map((c: NotebookCell) =>
            c.id === cellId ? { ...c, outputs: [...c.outputs, newOutput] } : c
          ),
        }));
      }));
    }

    if (api?.onJupyterCellStatus) {
      cleanups.push(api.onJupyterCellStatus((data: { cellId: string; status: string }) => {
        // Don't update kernelBusy for internal __cwd__ execution
        if (data.cellId === '__cwd__') return;
        setKernelBusy(data.status === 'busy');
        if (data.status === 'idle') {
          setDoc(prev => ({
            ...prev,
            cells: prev.cells.map((c: NotebookCell) =>
              c.id === data.cellId ? { ...c, executing: false } : c
            ),
          }));
        }
      }));
    }

    if (api?.onJupyterCellDone) {
      cleanups.push(api.onJupyterCellDone((data: { cellId: string }) => {
        if (data.cellId === '__cwd__') return;
        setDoc(prev => ({
          ...prev,
          cells: prev.cells.map((c: NotebookCell) =>
            c.id === data.cellId ? { ...c, executing: false } : c
          ),
        }));
        setKernelBusy(false);
      }));
    }

    if (api?.onJupyterCellError) {
      cleanups.push(api.onJupyterCellError((data: { cellId: string; error: string }) => {
        if (data.cellId === '__cwd__') {
          console.error('[Notebook] setCwd IPC error:', data.error);
          return;
        }
        console.error(`Cell ${data.cellId} error:`, data.error);
        setStatusMsg(`Error: ${data.error}`);
        setDoc(prev => ({
          ...prev,
          cells: prev.cells.map((c: NotebookCell) =>
            c.id === data.cellId ? { ...c, executing: false } : c
          ),
        }));
        setKernelBusy(false);
      }));
    }

    return () => cleanups.forEach(fn => fn());
  }, []);

  // Keep ref to latest filePath — log when it changes for debugging
  const filePathRef = useRef(filePath);
  useEffect(() => {
    console.log(`[Notebook] filePath prop changed: ${filePath}`);
    filePathRef.current = filePath;
  }, [filePath]);

  /**
   * Derive the notebook directory from a filePath string.
   * Returns null if the path is not set or has no directory component.
   */
  const getDirFromPath = useCallback((fp: string | undefined): string | null => {
    if (!fp) return null;
    const lastSlash = fp.lastIndexOf('/');
    if (lastSlash <= 0) return null;
    return fp.substring(0, lastSlash);
  }, []);

  /**
   * Derive the notebook directory from the current filePath ref.
   */
  const getNotebookDir = useCallback((): string | null => {
    return getDirFromPath(filePathRef.current);
  }, [getDirFromPath]);

  /**
   * Build a Python preamble that ensures os.chdir + sys.path are set
   * to the notebook's directory. This is prepended to every cell execution
   * so it works even if setCwd failed or the kernel was restarted.
   * Returns empty string if no filePath is available.
   */
  const buildCwdPreamble = useCallback((): string => {
    const dir = getNotebookDir();
    if (!dir) return '';
    const escaped = dir.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return [
      `import os as _os, sys as _sys`,
      `if _os.getcwd() != '${escaped}':`,
      `    _os.chdir('${escaped}')`,
      `if '${escaped}' not in _sys.path:`,
      `    _sys.path.insert(0, '${escaped}')`,
      `del _os, _sys`,
      ``,  // blank line to separate from user code
    ].join('\n');
  }, [getNotebookDir]);

  /**
   * Set the kernel's cwd and sys.path to the notebook's directory.
   * Called once after kernel start/restart. Also sets cwdSetRef so we
   * know the initial setup completed.
   */
  const setCwd = useCallback(async (kernelId: string) => {
    const dir = getNotebookDir();
    if (!dir) {
      console.warn('[Notebook] setCwd skipped: no filePath or directory');
      return;
    }
    const escaped = dir.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const code = [
      'import os, sys',
      `_target = '${escaped}'`,
      `os.chdir(_target)`,
      `if _target not in sys.path:`,
      `    sys.path.insert(0, _target)`,
      `_cwd = os.getcwd()`,
      `_py = [f for f in os.listdir(_cwd) if f.endswith(".py")]`,
      `print(f"[setCwd] cwd={_cwd}")`,
      `print(f"[setCwd] sys.path[0]={sys.path[0]}")`,
      `print(f"[setCwd] .py files={_py}")`,
      `del _target, _cwd, _py`,
    ].join('\n');
    console.log(`[Notebook] setCwd: setting kernel cwd to ${dir}`);
    try {
      const result = await api.jupyterExecute(kernelId, code, '__cwd__');
      if (result.success) {
        cwdSetRef.current = true;
        console.log('[Notebook] setCwd completed (check output above for verification)');
      } else {
        console.error('[Notebook] setCwd IPC failed:', result.error);
        cwdSetRef.current = false;
      }
    } catch (err: any) {
      console.error('[Notebook] setCwd exception:', err.message || err);
      cwdSetRef.current = false;
    }
  }, [getNotebookDir]);

  // Start kernel by spec name
  const startKernel = useCallback(async (specName: string) => {
    setStatusMsg(`Starting kernel: ${specName}...`);
    cwdSetRef.current = false;
    const current = activeKernelRef.current;
    if (current) {
      await api.jupyterStopKernel(current.id);
    }
    const result = await api.jupyterStartKernel(specName);
    if (result.success) {
      setActiveKernel(result.kernel);
      setKernelBusy(false);
      // Wait for kernel to be fully ready (WebSocket handshake, etc.)
      await new Promise(r => setTimeout(r, 500));
      await setCwd(result.kernel.id);
      setStatusMsg(`Kernel ready: ${specName}`);
    } else {
      setStatusMsg(`Failed to start kernel: ${result.error || 'unknown error'}`);
    }
  }, [setCwd]);

  // Server & Kernel Management
  const startServer = useCallback(async () => {
    setConnecting(true);
    setStatusMsg('Starting Jupyter server...');
    try {
      console.log('[Notebook] Calling jupyterEnsureServer...');
      const result = await api.jupyterEnsureServer();
      console.log('[Notebook] ensureServer result:', JSON.stringify(result));
      if (result.success) {
        setServerRunning(true);
        setStatusMsg('Server started. Fetching kernels...');
        await new Promise(r => setTimeout(r, 500));
        console.log('[Notebook] Calling jupyterListKernelSpecs...');
        const specsResult = await api.jupyterListKernelSpecs();
        console.log('[Notebook] kernelSpecs result:', JSON.stringify(specsResult));
        if (specsResult.success && specsResult.specs && specsResult.specs.length > 0) {
          setKernelSpecs(specsResult.specs);
          const nbKernel = doc.metadata.kernelspec?.name || 'python3';
          const match = specsResult.specs.find((s: KernelSpec) => s.name === nbKernel);
          console.log('[Notebook] Looking for kernel:', nbKernel, 'match:', match?.name);
          if (match) {
            await startKernel(match.name);
          } else {
            setStatusMsg(`Kernel "${nbKernel}" not found. Select one manually.`);
          }
        } else {
          const errMsg = specsResult.error || 'No kernel specs returned';
          console.warn('[Notebook] No kernel specs:', errMsg, specsResult);
          setStatusMsg(`Kernel specs failed: ${errMsg}`);
        }
      } else {
        console.error('[Notebook] Server failed:', result.error);
        setStatusMsg(`Server failed: ${result.error || 'unknown error'}`);
      }
    } catch (err: any) {
      console.error('[Notebook] Failed to start server:', err);
      setStatusMsg(`Error: ${err.message || err}`);
    }
    setConnecting(false);
  }, [doc.metadata.kernelspec?.name, startKernel]);

  const selectKernel = useCallback(async (specName: string) => {
    await startKernel(specName);
  }, [startKernel]);

  const restartKernel = useCallback(async () => {
    if (!activeKernelRef.current) return;
    setStatusMsg('Restarting kernel...');
    cwdSetRef.current = false;
    await api.jupyterRestartKernel(activeKernelRef.current.id);
    execCountRef.current = 0;
    setKernelBusy(false);
    await new Promise(r => setTimeout(r, 500));
    await setCwd(activeKernelRef.current.id);
    setStatusMsg('Kernel restarted.');
  }, [setCwd]);

  const interruptKernel = useCallback(async () => {
    if (!activeKernelRef.current) return;
    await api.jupyterInterruptKernel(activeKernelRef.current.id);
  }, []);

  // Cell Operations
  const handleSelectCell = useCallback((cellId: string) => {
    setSelectedCell(cellId);
    if (cellId !== editingCell) {
      setEditingCell('');
    }
  }, [editingCell]);

  const handleDoubleClick = useCallback((cellId: string) => {
    const cell = docRef.current.cells.find(c => c.id === cellId);
    if (cell?.cell_type === 'markdown') {
      setEditingCell(cellId);
    }
  }, []);

  const updateCellSource = useCallback((cellId: string, source: string[]) => {
    setDoc(prev => ({ ...prev, cells: prev.cells.map(c => c.id === cellId ? { ...c, source } : c) }));
    setDirty(true);
  }, []);

  const advanceToNextCell = useCallback((cellId: string) => {
    const cells = docRef.current.cells;
    const idx = cells.findIndex(c => c.id === cellId);
    if (idx >= 0 && idx < cells.length - 1) {
      setSelectedCell(cells[idx + 1].id);
    }
  }, []);

  const runCell = useCallback(async (cellId: string) => {
    const cell = docRef.current.cells.find(c => c.id === cellId);
    if (!cell) {
      setStatusMsg(`Cell not found: ${cellId}`);
      return;
    }

    // Markdown/raw cells: exit edit mode, render, and advance
    if (cell.cell_type !== 'code') {
      setEditingCell('');
      advanceToNextCell(cellId);
      return;
    }

    // Code cells: need a kernel
    if (!activeKernelRef.current) {
      setStatusMsg('No kernel running. Click "Start Jupyter" first.');
      return;
    }

    execCountRef.current += 1;
    const count = execCountRef.current;
    setDoc(prev => ({
      ...prev,
      cells: prev.cells.map(c => c.id === cellId ? { ...c, outputs: [], executing: true, execution_count: count } : c),
    }));
    setStatusMsg(`Executing cell [${count}]...`);

    // Build the code to execute: prepend cwd preamble to ensure imports work
    const userCode = cell.source.join('');
    const preamble = buildCwdPreamble();
    const fullCode = preamble ? preamble + userCode : userCode;

    try {
      const result = await api.jupyterExecute(activeKernelRef.current.id, fullCode, cellId);
      if (!result.success) {
        setStatusMsg(`Execute failed: ${result.error || 'unknown'}`);
      }
    } catch (err: any) {
      console.error('[Notebook] jupyterExecute error:', err);
      setStatusMsg(`Execute error: ${err.message || err}`);
    }
    advanceToNextCell(cellId);
  }, [advanceToNextCell, buildCwdPreamble]);

  const runAllCells = useCallback(async () => {
    for (const cell of docRef.current.cells) {
      if (cell.cell_type === 'code') {
        await runCell(cell.id);
        await new Promise(r => setTimeout(r, 100));
      }
    }
  }, [runCell]);

  const addCell = useCallback((type: 'code' | 'markdown') => {
    const newCell: NotebookCell = {
      id: uid(), cell_type: type, source: [''], metadata: {}, outputs: [], execution_count: null,
    };
    const idx = docRef.current.cells.findIndex(c => c.id === selectedCell);
    setDoc(prev => {
      const cells = [...prev.cells];
      cells.splice(idx >= 0 ? idx + 1 : cells.length, 0, newCell);
      return { ...prev, cells };
    });
    setSelectedCell(newCell.id);
    setDirty(true);
  }, [selectedCell]);

  const deleteCell = useCallback((cellId: string) => {
    setDoc(prev => {
      if (prev.cells.length <= 1) return prev;
      const cells = prev.cells.filter(c => c.id !== cellId);
      if (selectedCell === cellId) setSelectedCell(cells[0]?.id || '');
      return { ...prev, cells };
    });
    setDirty(true);
  }, [selectedCell]);

  const moveCell = useCallback((cellId: string, direction: 'up' | 'down') => {
    setDoc(prev => {
      const idx = prev.cells.findIndex(c => c.id === cellId);
      if (idx < 0 || (direction === 'up' && idx === 0) || (direction === 'down' && idx === prev.cells.length - 1)) return prev;
      const cells = [...prev.cells];
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      [cells[idx], cells[swapIdx]] = [cells[swapIdx], cells[idx]];
      return { ...prev, cells };
    });
    setDirty(true);
  }, []);

  const changeCellType = useCallback((cellId: string, newType: 'code' | 'markdown' | 'raw') => {
    setDoc(prev => ({
      ...prev,
      cells: prev.cells.map(c => c.id === cellId ? { ...c, cell_type: newType, outputs: newType !== 'code' ? [] : c.outputs } : c),
    }));
    setDirty(true);
  }, []);

  const saveNotebook = useCallback(async () => {
    if (!filePath) return;
    const json = serializeNotebook(docRef.current);
    try {
      await api.writeFile(filePath, json);
      setDirty(false);
      setStatusMsg('Saved.');
    } catch (err) {
      console.error('Failed to save:', err);
    }
  }, [filePath]);

  // Retry setCwd when filePath becomes available after kernel is already running.
  // This handles the race condition where the kernel starts before the filePath prop is set.
  useEffect(() => {
    if (filePath && activeKernel && !cwdSetRef.current) {
      const dir = getDirFromPath(filePath);
      if (dir) {
        console.log(`[Notebook] filePath now available (${filePath}), retrying setCwd for kernel ${activeKernel.id}`);
        setCwd(activeKernel.id);
      }
    }
  }, [filePath, activeKernel, setCwd, getDirFromPath]);

  // Cmd+S to save
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); saveNotebook(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [saveNotebook]);

  return (
    <div className="nb-editor">
      <NotebookToolbar
        kernelSpecs={kernelSpecs} activeKernel={activeKernel} kernelBusy={kernelBusy}
        serverRunning={serverRunning} connecting={connecting} dirty={dirty}
        onStartServer={startServer} onSelectKernel={selectKernel}
        onRestartKernel={restartKernel} onInterruptKernel={interruptKernel}
        onRunAll={runAllCells} onRunSelected={() => runCell(selectedCell)}
        onAddCell={addCell} onSave={saveNotebook}
      />
      {statusMsg && (
        <div className="nb-status-bar" onClick={() => setStatusMsg('')}>
          {statusMsg}
        </div>
      )}
      <div className="nb-cells">
        {doc.cells.map((cell, index) => (
          <CellEditor key={cell.id} cell={cell} index={index}
            isSelected={cell.id === selectedCell}
            isEditing={cell.cell_type === 'code' || cell.id === editingCell}
            onSelect={handleSelectCell} onDoubleClick={handleDoubleClick}
            onSourceChange={updateCellSource} onRun={runCell}
            onDelete={deleteCell} onMoveUp={(id) => moveCell(id, 'up')}
            onMoveDown={(id) => moveCell(id, 'down')} onTypeChange={changeCellType}
          />
        ))}
      </div>
    </div>
  );
};

export default NotebookEditor;
