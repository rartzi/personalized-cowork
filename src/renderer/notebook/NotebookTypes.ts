/**
 * NotebookTypes.ts — Shared types for the notebook editor components.
 */

export interface NotebookCellOutput {
  output_type: 'stream' | 'execute_result' | 'display_data' | 'error';
  name?: string;
  text?: string | string[];
  data?: Record<string, string | string[]>;
  metadata?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
  execution_count?: number | null;
}

export interface NotebookCell {
  id: string;
  cell_type: 'code' | 'markdown' | 'raw';
  source: string[];
  metadata: Record<string, unknown>;
  outputs: NotebookCellOutput[];
  execution_count: number | null;
  executing?: boolean;
}

export interface NotebookMetadata {
  kernelspec?: { display_name: string; language: string; name: string };
  language_info?: { name: string; version: string };
  [key: string]: unknown;
}

export interface NotebookDocument {
  nbformat: number;
  nbformat_minor: number;
  metadata: NotebookMetadata;
  cells: NotebookCell[];
}

export interface KernelSpec {
  name: string;
  displayName: string;
  language: string;
}

export interface KernelInfo {
  id: string;
  name: string;
  state: 'starting' | 'idle' | 'busy' | 'dead';
}

export interface CellOutputEvent {
  cellId: string;
  output: {
    type: 'stream' | 'execute_result' | 'display_data' | 'error' | 'status';
    content: Record<string, unknown>;
  };
}
