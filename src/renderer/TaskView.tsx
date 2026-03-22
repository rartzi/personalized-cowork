/**
 * TaskView — header bar shown above the chat when a task is active.
 * Displays task title, status, project membership, and quick actions.
 */
import React, { useState, useEffect, useCallback } from 'react';
import type { Task, TaskStatus } from '../shared/workspace-types';

interface Props {
  taskId: string;
  onStatusChange: (taskId: string, status: TaskStatus) => void;
  onClose: () => void;
}

const STATUS_OPTIONS: { value: TaskStatus; label: string; icon: string }[] = [
  { value: 'todo', label: 'To Do', icon: '○' },
  { value: 'in-progress', label: 'In Progress', icon: '◐' },
  { value: 'done', label: 'Done', icon: '●' },
  { value: 'blocked', label: 'Blocked', icon: '⊘' },
];

export default function TaskView({ taskId, onStatusChange, onClose }: Props) {
  const [task, setTask] = useState<Task | null>(null);
  const [showStatusMenu, setShowStatusMenu] = useState(false);

  const loadTask = useCallback(async () => {
    try {
      const result = await window.api.workspaceGetTask(taskId);
      if (result.success && result.task) setTask(result.task);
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
        {task.projectId && (
          <span className="task-view-project-badge" title="Part of a project">
            📁 Project
          </span>
        )}
      </div>
      <div className="task-view-right">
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
