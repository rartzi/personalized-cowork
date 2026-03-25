/**
 * TaskView — header bar shown above the chat when a task is active.
 * Displays task title, status, parent project name, and quick actions.
 */
import React, { useState, useEffect, useCallback } from 'react';
import type { Task, TaskStatus } from '../shared/workspace-types';
import { ContextIndicator } from './ContextIndicator';

interface Props {
  taskId: string;
  onStatusChange: (taskId: string, status: TaskStatus) => void;
  onClose: () => void;
  onNavigateToProject?: (projectId: string) => void;
  onResetContext?: () => void;
  contextUsage?: { percent: number; tokens: number; maxTokens: number };
  conversationId?: string;
}

const STATUS_OPTIONS: { value: TaskStatus; label: string; icon: string }[] = [
  { value: 'todo', label: 'To Do', icon: '○' },
  { value: 'in-progress', label: 'In Progress', icon: '◐' },
  { value: 'done', label: 'Done', icon: '●' },
  { value: 'blocked', label: 'Blocked', icon: '⊘' },
];

export default function TaskView({ taskId, onStatusChange, onClose, onNavigateToProject, onResetContext, contextUsage, conversationId }: Props) {
  const [task, setTask] = useState<Task | null>(null);
  const [projectTitle, setProjectTitle] = useState<string | null>(null);
  const [showStatusMenu, setShowStatusMenu] = useState(false);

  const loadTask = useCallback(async () => {
    try {
      const result = await window.api.workspaceGetTask(taskId);
      if (result.success && result.task) {
        setTask(result.task);
        // Load parent project name if task belongs to a project
        if (result.task.projectId) {
          const projResult = await window.api.workspaceGetProject(result.task.projectId);
          if (projResult.success && projResult.project) {
            setProjectTitle(projResult.project.title);
          }
        } else {
          setProjectTitle(null);
        }
      }
    } catch (err) {
      console.error('Failed to load task:', err);
    }
  }, [taskId]);

  useEffect(() => { loadTask(); }, [loadTask]);

  if (!task) return null;

  const currentStatus = STATUS_OPTIONS.find(s => s.value === task.status) || STATUS_OPTIONS[0];

  return (
    <div className="task-view-header">
      <div className="task-view-left">
        {task.projectId && projectTitle && (
          <span
            className="task-view-project-badge"
            title={`Project: ${projectTitle}`}
            onClick={() => onNavigateToProject?.(task.projectId!)}
            style={{ cursor: onNavigateToProject ? 'pointer' : 'default' }}
          >
            📁 {projectTitle}
          </span>
        )}
        <span className="task-view-separator">›</span>
        <div className="task-view-status-wrapper">
          <button
            className={`task-view-status task-status-${task.status}`}
            onClick={() => setShowStatusMenu(!showStatusMenu)}
            title="Change status"
          >
            {currentStatus.icon} {currentStatus.label}
          </button>
          {showStatusMenu && (
            <div className="task-view-status-menu">
              {STATUS_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  className={`task-status-option${opt.value === task.status ? ' active' : ''}`}
                  onClick={() => {
                    onStatusChange(task.id, opt.value);
                    setTask(prev => prev ? { ...prev, status: opt.value } : null);
                    setShowStatusMenu(false);
                  }}
                >
                  {opt.icon} {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <span className="task-view-title">{task.title}</span>
        {task.worktreeBranch && (
          <span
            className="task-view-branch-badge"
            title={`Worktree: ${task.worktreePath || task.worktreeBranch}`}
          >
            🌿 {task.worktreeBranch}
          </span>
        )}
      </div>
      <div className="task-view-right">
        {contextUsage && (
          <ContextIndicator percent={contextUsage.percent} tokens={contextUsage.tokens} maxTokens={contextUsage.maxTokens} conversationId={conversationId} />
        )}
        {onResetContext && (
          <button
            className="reset-context-btn"
            onClick={onResetContext}
            title="Clear the AI's short-term memory for this conversation"
          >
            🧹 Reset Context
          </button>
        )}
        <button
          className="task-view-close"
          onClick={onClose}
          title="Detach from task (back to plain chat)"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
