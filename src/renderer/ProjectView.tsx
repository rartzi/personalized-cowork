/**
 * ProjectView — overview panel shown when a project is selected.
 * Displays project description, plan, task list with statuses, and actions.
 */
import React, { useState, useEffect, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markdownComponents } from './MessageList';
import type { Project, Task, TaskStatus, ProjectStatus } from '../shared/workspace-types';

interface Props {
  projectId: string;
  onSelectTask: (taskId: string, conversationId: string) => void;
  onNewTask: (projectId: string) => void;
  onOpenChat: (conversationId: string) => void;
}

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

export default function ProjectView({ projectId, onSelectTask, onNewTask, onOpenChat }: Props) {
  const [project, setProject] = useState<Project | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);

  const loadProject = useCallback(async () => {
    try {
      const projResult = await window.api.workspaceGetProject(projectId);
      if (!projResult.success || !projResult.project) return;
      const proj = projResult.project as Project;
      setProject(proj);

      // Load tasks for this project
      const taskPromises = proj.taskIds.map(tid => window.api.workspaceGetTask(tid));
      const taskResults = await Promise.all(taskPromises);
      setTasks(
        taskResults
          .filter(r => r.success && r.task)
          .map(r => r.task as Task)
      );
    } catch (err) {
      console.error('Failed to load project:', err);
    }
  }, [projectId]);

  useEffect(() => { loadProject(); }, [loadProject]);

  if (!project) {
    return (
      <div className="project-view">
        <div className="project-view-loading">Loading project…</div>
      </div>
    );
  }

  const doneCount = tasks.filter(t => t.status === 'done').length;
  const progressPercent = tasks.length > 0 ? Math.round((doneCount / tasks.length) * 100) : 0;

  return (
    <div className="project-view">
      <div className="project-view-header">
        <div className="project-view-title-row">
          <span className="project-view-icon">{STATUS_ICONS[project.status]}</span>
          <h2 className="project-view-title">{project.title}</h2>
        </div>
        <div className="project-view-meta">
          <span className={`project-view-status project-status-${project.status}`}>
            {project.status}
          </span>
          <span className="project-view-date">
            Updated {new Date(project.updatedAt).toLocaleDateString()}
          </span>
        </div>
      </div>

      {/* Progress bar */}
      {tasks.length > 0 && (
        <div className="project-view-progress">
          <div className="project-progress-bar">
            <div
              className="project-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <span className="project-progress-label">
            {doneCount}/{tasks.length} tasks done ({progressPercent}%)
          </span>
        </div>
      )}

      {/* Project body (markdown) */}
      {project.body && (
        <div className="project-view-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {project.body}
          </ReactMarkdown>
        </div>
      )}

      {/* Task list */}
      <div className="project-view-tasks">
        <div className="project-view-tasks-header">
          <h3>Tasks</h3>
          <button
            className="project-add-task-btn"
            onClick={() => onNewTask(projectId)}
          >
            + Add Task
          </button>
        </div>
        {tasks.length === 0 ? (
          <div className="project-view-empty">
            No tasks yet. Add one to get started!
          </div>
        ) : (
          <div className="project-task-list">
            {tasks.map(task => (
              <div
                key={task.id}
                className={`project-task-item task-status-${task.status}`}
                onClick={() => onSelectTask(task.id, task.conversationId)}
              >
                <span className="project-task-icon">{STATUS_ICONS[task.status]}</span>
                <span className="project-task-title">{task.title}</span>
                <span className="project-task-status">{task.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Open project chat */}
      <div className="project-view-chat-link">
        <button
          className="project-chat-btn"
          onClick={() => onOpenChat(project.conversationId)}
        >
          💬 Open project chat
        </button>
      </div>
    </div>
  );
}
