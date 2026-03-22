/**
 * WorkspaceNavigator — sidebar component showing Projects, Tasks, and Chats
 * in a tree structure. Replaces the old conversation-list sidebar.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { TaskMeta, ProjectMeta, TaskStatus, ProjectStatus } from '../shared/workspace-types';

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
  refreshKey?: number;
  style?: React.CSSProperties;
}

// --- Status helpers ---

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
  refreshKey,
  style,
}: Props) {
  const [tasks, setTasks] = useState<TaskMeta[]>([]);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [expandedSections, setExpandedSections] = useState<Set<string>>(
    new Set(['projects', 'tasks', 'chats'])
  );
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState<CreatingMode>(null);

  // Load tasks and projects on mount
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

  // Create handlers — called from inline input
  const handleCreateTask = (name: string, projectId?: string) => {
    setCreating(null);
    onNewTask(name, projectId);
  };

  const handleCreateProject = (name: string) => {
    setCreating(null);
    onNewProject(name);
  };

  // Separate tasks: standalone vs project-bound
  const standaloneTasks = tasks.filter(t => !t.projectId);
  const tasksByProject = new Map<string, TaskMeta[]>();
  tasks.filter(t => t.projectId).forEach(t => {
    const list = tasksByProject.get(t.projectId!) || [];
    list.push(t);
    tasksByProject.set(t.projectId!, list);
  });

  // Conversations that are NOT tied to tasks/projects (pure chats)
  const taskConvIds = new Set(tasks.map(t => t.conversationId));
  const projectConvIds = new Set(projects.map(p => p.conversationId));
  const pureChats = conversationList.filter(
    c => !taskConvIds.has(c.id) && !projectConvIds.has(c.id)
  );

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
          <div
            className="workspace-section-header"
            onClick={() => toggleSection('projects')}
          >
            <span className="workspace-chevron">
              {expandedSections.has('projects') ? '▾' : '▸'}
            </span>
            <span>Projects</span>
            <span className="workspace-count">{projects.length}</span>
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
              {projects.length === 0 && creating !== 'project' && (
                <div className="workspace-empty">No projects yet</div>
              )}
              {projects.map(project => (
                <div key={project.id} className="workspace-project-group">
                  <div
                    className={`workspace-item project${
                      activeConversationId === project.conversationId ? ' active' : ''
                    }`}
                    onClick={() => onSelectProject(project)}
                  >
                    <span className="workspace-item-icon">
                      {STATUS_ICONS[project.status]}
                    </span>
                    <span className="workspace-item-title">{project.title}</span>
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
                      {(tasksByProject.get(project.id) || []).map(task => (
                        <div
                          key={task.id}
                          className={`workspace-item task nested${
                            activeConversationId === task.conversationId ? ' active' : ''
                          }`}
                          onClick={() => onSelectTask(task)}
                        >
                          <span className="workspace-item-icon">
                            {STATUS_ICONS[task.status]}
                          </span>
                          <span className="workspace-item-title">{task.title}</span>
                        </div>
                      ))}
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
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* --- Standalone Tasks --- */}
        <div className="workspace-section">
          <div
            className="workspace-section-header"
            onClick={() => toggleSection('tasks')}
          >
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
              {standaloneTasks.map(task => (
                <div
                  key={task.id}
                  className={`workspace-item task${
                    activeConversationId === task.conversationId ? ' active' : ''
                  }`}
                  onClick={() => onSelectTask(task)}
                >
                  <span className="workspace-item-icon">
                    {STATUS_ICONS[task.status]}
                  </span>
                  <span className="workspace-item-title">{task.title}</span>
                  <span className="workspace-item-date">
                    {formatDate(task.updatedAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* --- Chats --- */}
        <div className="workspace-section">
          <div
            className="workspace-section-header"
            onClick={() => toggleSection('chats')}
          >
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
                  className={`workspace-item chat${
                    conv.id === activeConversationId ? ' active' : ''
                  }`}
                  onClick={() => onSelectChat(conv.id)}
                >
                  <span className="workspace-item-icon">
                    {streamingConversationIds.has(conv.id) ? '⟳' : '💬'}
                  </span>
                  <span className="workspace-item-title">{conv.title}</span>
                  <span className="workspace-item-date">
                    {formatDate(conv.updatedAt)}
                  </span>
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
      </div>
    </div>
  );
}
