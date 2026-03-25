/**
 * WorkspaceNavigator — sidebar component showing Projects, Tasks, and Chats
 * in a tree structure. Supports drag-and-drop to move tasks between projects
 * and standalone, status changes, and archiving completed items.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { TaskMeta, ProjectMeta, TaskStatus, ProjectStatus } from '../shared/workspace-types';
import { repairMojibake } from '../shared/text-repair';

// --- Types ---

interface ConversationMeta {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export type WorkspaceSelection =
  | { type: 'chat'; id: string }
  | { type: 'task'; id: string; conversationId: string }
  | { type: 'project'; id: string; conversationId: string };

type CreatingMode = null | 'task' | 'project' | { type: 'project-task'; projectId: string };

interface ContextMenuState {
  x: number;
  y: number;
  item: { type: 'task'; meta: TaskMeta } | { type: 'project'; meta: ProjectMeta };
}

/** Drag-and-drop MIME type for task moves */
const DRAG_TYPE = 'application/x-workspace-task';

interface Props {
  activeConversationId: string;
  conversationList: ConversationMeta[];
  streamingConversationIds: Set<string>;
  onClose: () => void;
  onSelectChat: (id: string) => void;
  onSelectTask: (task: TaskMeta) => void;
  onSelectProject: (project: ProjectMeta) => void;
  onNewChat: () => void;
  onNewTask: (name: string, projectId?: string) => void;
  onNewProject: (name: string) => void;
  onRenameConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onTaskStatusChange?: (taskId: string, status: TaskStatus) => void;
  onProjectStatusChange?: (projectId: string, status: ProjectStatus) => void;
  onDeleteTask?: (taskId: string) => void;
  onDeleteProject?: (projectId: string) => void;
  onRenameTask?: (taskId: string, newTitle: string) => void;
  onRenameProject?: (projectId: string, newTitle: string) => void;
  /** Conversations that finished streaming and are waiting for user input (orange blink) */
  attentionConversationIds: Set<string>;
  /** Conversations where blinking stopped but still need attention (solid orange) */
  attentionSteadyConversationIds: Set<string>;
  onClearAttention?: (conversationId: string) => void;
  refreshKey?: number;
  style?: React.CSSProperties;
}

// --- Status helpers ---

const TASK_STATUS_OPTIONS: { value: TaskStatus; label: string; icon: string }[] = [
  { value: 'todo', label: 'To Do', icon: '○' },
  { value: 'in-progress', label: 'In Progress', icon: '◐' },
  { value: 'done', label: 'Done', icon: '●' },
  { value: 'blocked', label: 'Blocked', icon: '⊘' },
];

const PROJECT_STATUS_OPTIONS: { value: ProjectStatus; label: string; icon: string }[] = [
  { value: 'planning', label: 'Planning', icon: '📋' },
  { value: 'active', label: 'Active', icon: '🔵' },
  { value: 'completed', label: 'Completed', icon: '✅' },
  { value: 'archived', label: 'Archived', icon: '📦' },
];

const STATUS_ICONS: Record<TaskStatus | ProjectStatus, string> = {
  'todo': '○',
  'in-progress': '◐',
  'done': '●',
  'blocked': '⊘',
  'planning': '📋',
  'active': '🔵',
  'completed': '✅',
  'archived': '📦',
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

// --- Inline Name Input ---

function InlineNameInput({ placeholder, onSubmit, onCancel }: {
  placeholder: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && value.trim()) {
      onSubmit(value.trim());
    } else if (e.key === 'Escape') {
      onCancel();
    }
  };

  return (
    <div className="workspace-inline-input">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={onCancel}
        placeholder={placeholder}
      />
    </div>
  );
}

// --- Inline Rename Input ---

function InlineRenameInput({ currentTitle, onSubmit, onCancel }: {
  currentTitle: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(currentTitle);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.focus(); el.select(); }
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      const trimmed = value.trim();
      if (trimmed && trimmed !== currentTitle) onSubmit(trimmed);
      else onCancel();
    } else if (e.key === 'Escape') {
      onCancel();
    }
  };

  return (
    <input
      ref={inputRef}
      className="workspace-rename-input"
      type="text"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        const trimmed = value.trim();
        if (trimmed && trimmed !== currentTitle) onSubmit(trimmed);
        else onCancel();
      }}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

// --- Context Menu ---

function ContextMenu({ state, onClose, onTaskStatusChange, onProjectStatusChange, onDelete, onRename }: {
  state: ContextMenuState;
  onClose: () => void;
  onTaskStatusChange?: (taskId: string, status: TaskStatus) => void;
  onProjectStatusChange?: (projectId: string, status: ProjectStatus) => void;
  onDelete?: () => void;
  onRename?: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  const isTask = state.item.type === 'task';
  const statusOptions = isTask ? TASK_STATUS_OPTIONS : PROJECT_STATUS_OPTIONS;
  const currentStatus = state.item.meta.status;

  return (
    <div
      ref={menuRef}
      className="workspace-context-menu"
      style={{ top: state.y, left: state.x }}
    >
      <div className="workspace-context-menu-section">Status</div>
      {statusOptions.map(opt => (
        <button
          key={opt.value}
          className={`workspace-context-menu-item${opt.value === currentStatus ? ' active' : ''}`}
          onClick={() => {
            if (isTask && onTaskStatusChange) {
              onTaskStatusChange((state.item.meta as TaskMeta).id, opt.value as TaskStatus);
            } else if (!isTask && onProjectStatusChange) {
              onProjectStatusChange((state.item.meta as ProjectMeta).id, opt.value as ProjectStatus);
            }
            onClose();
          }}
        >
          <span>{opt.icon}</span>
          <span>{opt.label}</span>
          {opt.value === currentStatus && <span className="workspace-context-check">✓</span>}
        </button>
      ))}
      <div className="workspace-context-menu-divider" />
      <button
        className="workspace-context-menu-item"
        onClick={() => { onRename?.(); onClose(); }}
      >
        <span>✏️</span>
        <span>Rename</span>
      </button>
      <button
        className="workspace-context-menu-item danger"
        onClick={() => { onDelete?.(); onClose(); }}
      >
        <span>🗑️</span>
        <span>Delete</span>
      </button>
    </div>
  );
}

// --- Component ---

export default function WorkspaceNavigator({
  activeConversationId,
  conversationList,
  streamingConversationIds,
  onClose,
  onSelectChat,
  onSelectTask,
  onSelectProject,
  onNewChat,
  onNewTask,
  onNewProject,
  onRenameConversation,
  onDeleteConversation,
  onTaskStatusChange,
  onProjectStatusChange,
  onDeleteTask,
  onDeleteProject,
  onRenameTask,
  onRenameProject,
  attentionConversationIds,
  attentionSteadyConversationIds,
  onClearAttention,
  refreshKey,
  style,
}: Props) {
  const [tasks, setTasks] = useState<TaskMeta[]>([]);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [expandedSections, setExpandedSections] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('nav:expandedSections');
      if (saved) return new Set(JSON.parse(saved));
    } catch { /* ignore */ }
    return new Set(['projects', 'tasks', 'chats']);
  });
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('nav:expandedProjects');
      if (saved) return new Set(JSON.parse(saved));
    } catch { /* ignore */ }
    return new Set();
  });
  const [creating, setCreating] = useState<CreatingMode>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);

  // Load tasks and projects
  const loadWorkspace = useCallback(async () => {
    try {
      const [tasksResult, projectsResult] = await Promise.all([
        window.api.workspaceListTasks(),
        window.api.workspaceListProjects(),
      ]);
      if (tasksResult.success && tasksResult.tasks) setTasks(tasksResult.tasks);
      if (projectsResult.success && projectsResult.projects) setProjects(projectsResult.projects);
    } catch (err) {
      console.error('Failed to load workspace:', err);
    }
  }, []);

  useEffect(() => { loadWorkspace(); }, [loadWorkspace, refreshKey]);

  // Persist navigator fold/unfold state to localStorage
  useEffect(() => {
    localStorage.setItem('nav:expandedSections', JSON.stringify([...expandedSections]));
  }, [expandedSections]);

  useEffect(() => {
    localStorage.setItem('nav:expandedProjects', JSON.stringify([...expandedProjects]));
  }, [expandedProjects]);

  // Section toggle
  const toggleSection = (section: string) => {
    setExpandedSections(prev => {
      const next = new Set(prev);
      next.has(section) ? next.delete(section) : next.add(section);
      return next;
    });
  };

  const toggleProject = (projectId: string) => {
    setExpandedProjects(prev => {
      const next = new Set(prev);
      next.has(projectId) ? next.delete(projectId) : next.add(projectId);
      return next;
    });
  };

  // Create handlers
  const handleCreateTask = (name: string, projectId?: string) => {
    setCreating(null);
    onNewTask(name, projectId);
  };

  const handleCreateProject = (name: string) => {
    setCreating(null);
    onNewProject(name);
  };

  // Context menu handler
  const handleContextMenu = (
    e: React.MouseEvent,
    item: ContextMenuState['item']
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, item });
  };

  // Quick toggle: click status icon to cycle task status
  const handleQuickToggle = (e: React.MouseEvent, task: TaskMeta) => {
    e.stopPropagation();
    if (!onTaskStatusChange) return;
    const nextStatus: TaskStatus = task.status === 'done' ? 'todo' : 'done';
    onTaskStatusChange(task.id, nextStatus);
    setTasks(prev => prev.map(t => t.id === task.id ? { ...t, status: nextStatus } : t));
  };

  // ─── Drag & Drop ────────────────────────────────────────────────────

  /** Start dragging a task */
  const handleDragStart = (e: React.DragEvent, task: TaskMeta) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({
      taskId: task.id,
      sourceProjectId: task.projectId || null,
    }));
    e.dataTransfer.effectAllowed = 'move';
    // Style the dragged element
    (e.currentTarget as HTMLElement).classList.add('dragging');
  };

  const handleDragEnd = (e: React.DragEvent) => {
    (e.currentTarget as HTMLElement).classList.remove('dragging');
    setDragOverTarget(null);
  };

  /** Check if a drag event contains a workspace task */
  const hasTaskDrag = (e: React.DragEvent): boolean =>
    e.dataTransfer.types.includes(DRAG_TYPE);

  /** Allow drop on valid targets */
  const handleDragOver = (e: React.DragEvent, targetId: string) => {
    if (!hasTaskDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverTarget(targetId);
  };

  const handleDragLeave = (e: React.DragEvent, targetId: string) => {
    // Only clear if we're leaving the target (not entering a child)
    const related = e.relatedTarget as Node | null;
    if (related && (e.currentTarget as Node).contains(related)) return;
    if (dragOverTarget === targetId) setDragOverTarget(null);
  };

  /** Drop a task onto a project */
  const handleDropOnProject = async (e: React.DragEvent, projectId: string) => {
    e.preventDefault();
    setDragOverTarget(null);
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    const { taskId, sourceProjectId } = JSON.parse(raw);
    if (sourceProjectId === projectId) return; // already in this project

    // Optimistic update
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, projectId } : t));
    // Expand the target project to show the moved task
    setExpandedProjects(prev => new Set([...prev, projectId]));

    const result = await window.api.workspaceMoveTaskToProject(taskId, projectId);
    if (!result.success) {
      console.error('Failed to move task to project:', result.error);
      loadWorkspace(); // revert
    }
  };

  /** Drop a task onto the standalone Tasks section (detach from project) */
  const handleDropOnTasks = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverTarget(null);
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    const { taskId, sourceProjectId } = JSON.parse(raw);
    if (!sourceProjectId) return; // already standalone

    // Optimistic update
    setTasks(prev => prev.map(t =>
      t.id === taskId ? { ...t, projectId: undefined } : t
    ));

    const result = await window.api.workspaceDetachTaskFromProject(taskId);
    if (!result.success) {
      console.error('Failed to detach task from project:', result.error);
      loadWorkspace(); // revert
    }
  };

  // ─── Rename handlers ─────────────────────────────────────────────────

  const handleRenameTask = (taskId: string, newTitle: string) => {
    setRenamingId(null);
    // Optimistic update
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, title: newTitle } : t));
    onRenameTask?.(taskId, newTitle);
  };

  const handleRenameProject = (projectId: string, newTitle: string) => {
    setRenamingId(null);
    // Optimistic update
    setProjects(prev => prev.map(p => p.id === projectId ? { ...p, title: newTitle } : p));
    onRenameProject?.(projectId, newTitle);
  };

  // ─── Data partitioning ──────────────────────────────────────────────

  const activeProjects = projects.filter(p => p.status !== 'archived' && p.status !== 'completed');
  const archivedProjects = projects.filter(p => p.status === 'archived' || p.status === 'completed');

  const tasksByProject = new Map<string, TaskMeta[]>();
  tasks.filter(t => t.projectId).forEach(t => {
    const list = tasksByProject.get(t.projectId!) || [];
    list.push(t);
    tasksByProject.set(t.projectId!, list);
  });

  const standaloneTasks = tasks.filter(t => !t.projectId && t.status !== 'done');
  const doneTasks = tasks.filter(t => !t.projectId && t.status === 'done');
  const hasArchived = archivedProjects.length > 0 || doneTasks.length > 0;

  // Conversations that are NOT tied to tasks/projects
  const taskConvIds = new Set(tasks.map(t => t.conversationId));
  const projectConvIds = new Set(projects.map(p => p.conversationId));
  const pureChats = conversationList.filter(
    c => !taskConvIds.has(c.id) && !projectConvIds.has(c.id)
  );

  // ─── Streaming helper ────────────────────────────────────────────────

  /** Check if a conversation is actively streaming a response */
  const isStreaming = (conversationId: string | undefined): boolean =>
    !!conversationId && streamingConversationIds.has(conversationId);

  /** Check if a conversation is waiting for user input (attention blink, first 60s) */
  const needsAttention = (conversationId: string | undefined): boolean =>
    !!conversationId && attentionConversationIds.has(conversationId);

  /** Check if a conversation needs attention but blinking has stopped (solid orange, after 60s) */
  const needsSteadyAttention = (conversationId: string | undefined): boolean =>
    !!conversationId && attentionSteadyConversationIds.has(conversationId);

  // ─── Render helpers ─────────────────────────────────────────────────

  const renderProject = (project: ProjectMeta) => {
    const isDropTarget = dragOverTarget === `project:${project.id}`;
    const projectStreaming = isStreaming(project.conversationId);
    const projectAttention = needsAttention(project.conversationId);
    const projectSteady = needsSteadyAttention(project.conversationId);
    const projectTasks = tasksByProject.get(project.id) || [];
    const activeTasks = projectTasks.filter(t => t.status !== 'done');
    const archivedTasks = projectTasks.filter(t => t.status === 'done');
    return (
      <div
        key={project.id}
        className={`workspace-project-group${isDropTarget ? ' drop-target' : ''}`}
        onDragOver={(e) => handleDragOver(e, `project:${project.id}`)}
        onDragLeave={(e) => handleDragLeave(e, `project:${project.id}`)}
        onDrop={(e) => handleDropOnProject(e, project.id)}
      >
        <div
          className={`workspace-item project${
            activeConversationId === project.conversationId ? ' active' : ''
          }${projectStreaming ? ' streaming' : ''}${projectAttention ? ' attention' : ''}${projectSteady ? ' attention-steady' : ''}`}
          onClick={() => { onClearAttention?.(project.conversationId); onSelectProject(project); }}
          onContextMenu={(e) => handleContextMenu(e, { type: 'project', meta: project })}
        >
          <span className={`workspace-item-icon${projectStreaming ? '' : ''}`}>
            {projectStreaming
              ? <span className="workspace-streaming-icon">⟳</span>
              : STATUS_ICONS[project.status]}
          </span>
          {renamingId === project.id ? (
            <InlineRenameInput
              currentTitle={project.title}
              onSubmit={(name) => handleRenameProject(project.id, name)}
              onCancel={() => setRenamingId(null)}
            />
          ) : (
            <span
              className="workspace-item-title"
              onDoubleClick={(e) => { e.stopPropagation(); setRenamingId(project.id); }}
            >{repairMojibake(project.title)}</span>
          )}
          <button
            className="workspace-expand-btn"
            onClick={(e) => { e.stopPropagation(); toggleProject(project.id); }}
            title={expandedProjects.has(project.id) ? 'Collapse' : 'Expand'}
          >
            {expandedProjects.has(project.id) ? '▾' : '▸'}
          </button>
        </div>
        {expandedProjects.has(project.id) && (
          <div className="workspace-project-tasks">
            {activeTasks.map(task => renderTask(task, true))}
            {creating && typeof creating === 'object' && creating.projectId === project.id ? (
              <InlineNameInput
                placeholder="Task name…"
                onSubmit={(name) => handleCreateTask(name, project.id)}
                onCancel={() => setCreating(null)}
              />
            ) : (
              <button
                className="workspace-add-task-btn"
                onClick={() => {
                  setCreating({ type: 'project-task', projectId: project.id });
                  setExpandedProjects(prev => new Set([...prev, project.id]));
                }}
              >
                + Add task
              </button>
            )}
            {archivedTasks.length > 0 && (
              <div className="workspace-project-archived">
                <div
                  className="workspace-project-archived-header"
                  onClick={() => {
                    setExpandedSections(prev => {
                      const key = `archived:${project.id}`;
                      const next = new Set(prev);
                      next.has(key) ? next.delete(key) : next.add(key);
                      return next;
                    });
                  }}
                >
                  <span className="workspace-chevron">
                    {expandedSections.has(`archived:${project.id}`) ? '▾' : '▸'}
                  </span>
                  <span className="workspace-archived-label">Archived</span>
                  <span className="workspace-count">{archivedTasks.length}</span>
                </div>
                {expandedSections.has(`archived:${project.id}`) && (
                  <div className="workspace-project-archived-tasks">
                    {archivedTasks.map(task => renderTask(task, true))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderTask = (task: TaskMeta, nested = false) => {
    const taskStreaming = isStreaming(task.conversationId);
    const taskAttention = needsAttention(task.conversationId);
    const taskSteady = needsSteadyAttention(task.conversationId);
    return (
      <div
        key={task.id}
        className={`workspace-item task${nested ? ' nested' : ''}${
          activeConversationId === task.conversationId ? ' active' : ''
        }${task.status === 'done' ? ' done' : ''}${taskStreaming ? ' streaming' : ''}${taskAttention ? ' attention' : ''}${taskSteady ? ' attention-steady' : ''}`}
        draggable
        onDragStart={(e) => handleDragStart(e, task)}
        onDragEnd={handleDragEnd}
        onClick={() => { onClearAttention?.(task.conversationId); onSelectTask(task); }}
        onContextMenu={(e) => handleContextMenu(e, { type: 'task', meta: task })}
      >
        <span
          className={`workspace-item-icon clickable task-status-${task.status}`}
          onClick={(e) => handleQuickToggle(e, task)}
          title={task.status === 'done' ? 'Mark as to-do' : 'Mark as done'}
        >
          {taskStreaming
            ? <span className="workspace-streaming-icon">⟳</span>
            : STATUS_ICONS[task.status]}
        </span>
        {renamingId === task.id ? (
          <InlineRenameInput
            currentTitle={task.title}
            onSubmit={(name) => handleRenameTask(task.id, name)}
            onCancel={() => setRenamingId(null)}
          />
        ) : (
          <span
            className="workspace-item-title"
            onDoubleClick={(e) => { e.stopPropagation(); setRenamingId(task.id); }}
          >{repairMojibake(task.title)}</span>
        )}
        <span className="workspace-drag-handle" title="Drag to move">⠿</span>
      </div>
    );
  };

  // ─── Main render ────────────────────────────────────────────────────

  const isTasksSectionDropTarget = dragOverTarget === 'tasks-section';

  return (
    <div className="workspace-navigator" style={style}>
      <div className="workspace-nav-header">
        <span>Navigator</span>
      </div>

      <div className="workspace-nav-actions">
        <button className="workspace-action-btn" onClick={onNewChat} title="New chat">
          ✨ Chat
        </button>
        <button
          className="workspace-action-btn"
          onClick={() => { setCreating('task'); setExpandedSections(prev => new Set([...prev, 'tasks'])); }}
          title="New task"
        >
          ＋ Task
        </button>
        <button
          className="workspace-action-btn"
          onClick={() => { setCreating('project'); setExpandedSections(prev => new Set([...prev, 'projects'])); }}
          title="New project"
        >
          ＋ Project
        </button>
      </div>

      <div className="workspace-nav-tree">
        {/* --- Projects --- */}
        <div className="workspace-section">
          <div className="workspace-section-header" onClick={() => toggleSection('projects')}>
            <span className="workspace-chevron">
              {expandedSections.has('projects') ? '▾' : '▸'}
            </span>
            <span>Projects</span>
            <span className="workspace-count">{activeProjects.length}</span>
          </div>
          {expandedSections.has('projects') && (
            <div className="workspace-section-body">
              {creating === 'project' && (
                <InlineNameInput
                  placeholder="Project name…"
                  onSubmit={handleCreateProject}
                  onCancel={() => setCreating(null)}
                />
              )}
              {activeProjects.length === 0 && creating !== 'project' && (
                <div className="workspace-empty">No projects yet</div>
              )}
              {activeProjects.map(renderProject)}
            </div>
          )}
        </div>

        {/* --- Standalone Tasks (drop target to detach from project) --- */}
        <div
          className={`workspace-section${isTasksSectionDropTarget ? ' drop-target' : ''}`}
          onDragOver={(e) => handleDragOver(e, 'tasks-section')}
          onDragLeave={(e) => handleDragLeave(e, 'tasks-section')}
          onDrop={handleDropOnTasks}
        >
          <div className="workspace-section-header" onClick={() => toggleSection('tasks')}>
            <span className="workspace-chevron">
              {expandedSections.has('tasks') ? '▾' : '▸'}
            </span>
            <span>Tasks</span>
            <span className="workspace-count">{standaloneTasks.length}</span>
          </div>
          {expandedSections.has('tasks') && (
            <div className="workspace-section-body">
              {creating === 'task' && (
                <InlineNameInput
                  placeholder="Task name…"
                  onSubmit={(name) => handleCreateTask(name)}
                  onCancel={() => setCreating(null)}
                />
              )}
              {standaloneTasks.length === 0 && creating !== 'task' && (
                <div className="workspace-empty">No standalone tasks</div>
              )}
              {standaloneTasks.map(task => renderTask(task))}
            </div>
          )}
        </div>

        {/* --- Chats --- */}
        <div className="workspace-section">
          <div className="workspace-section-header" onClick={() => toggleSection('chats')}>
            <span className="workspace-chevron">
              {expandedSections.has('chats') ? '▾' : '▸'}
            </span>
            <span>Chats</span>
            <span className="workspace-count">{pureChats.length}</span>
          </div>
          {expandedSections.has('chats') && (
            <div className="workspace-section-body">
              {pureChats.map(conv => (
                <div
                  key={conv.id}
                  className={`workspace-item chat${conv.id === activeConversationId ? ' active' : ''}${streamingConversationIds.has(conv.id) ? ' streaming' : ''}`}
                  onClick={() => onSelectChat(conv.id)}
                >
                  <span className="workspace-item-icon">
                    {streamingConversationIds.has(conv.id)
                      ? <span className="workspace-streaming-icon">⟳</span>
                      : '💬'}
                  </span>
                  <span className="workspace-item-title">{conv.title}</span>
                  <span className="workspace-item-date">{formatDate(conv.updatedAt)}</span>
                  <div className="workspace-item-actions">
                    <button
                      onClick={(e) => { e.stopPropagation(); onRenameConversation(conv.id); }}
                      title="Rename"
                    >✏️</button>
                    {pureChats.length > 1 && (
                      <button
                        onClick={(e) => { e.stopPropagation(); onDeleteConversation(conv.id); }}
                        title="Delete"
                      >🗑️</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* --- Archive (done tasks + completed/archived projects) --- */}
        {hasArchived && (
          <div className="workspace-section archive">
            <div className="workspace-section-header" onClick={() => toggleSection('archive')}>
              <span className="workspace-chevron">
                {expandedSections.has('archive') ? '▾' : '▸'}
              </span>
              <span>Archive</span>
              <span className="workspace-count">
                {archivedProjects.length + doneTasks.length}
              </span>
            </div>
            {expandedSections.has('archive') && (
              <div className="workspace-section-body">
                {archivedProjects.map(renderProject)}
                {doneTasks.map(task => renderTask(task))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Context menu */}
      {contextMenu && (
        <ContextMenu
          state={contextMenu}
          onClose={() => setContextMenu(null)}
          onTaskStatusChange={(id, status) => {
            onTaskStatusChange?.(id, status);
            setTasks(prev => prev.map(t => t.id === id ? { ...t, status } : t));
          }}
          onProjectStatusChange={(id, status) => {
            onProjectStatusChange?.(id, status);
            setProjects(prev => prev.map(p => p.id === id ? { ...p, status } : p));
          }}
          onDelete={() => {
            if (contextMenu.item.type === 'task') {
              onDeleteTask?.(contextMenu.item.meta.id);
              setTasks(prev => prev.filter(t => t.id !== contextMenu.item.meta.id));
            } else {
              onDeleteProject?.(contextMenu.item.meta.id);
              setProjects(prev => prev.filter(p => p.id !== contextMenu.item.meta.id));
            }
          }}
          onRename={() => setRenamingId(contextMenu.item.meta.id)}
        />
      )}
    </div>
  );
}
