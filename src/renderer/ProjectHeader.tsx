/**
 * ProjectHeader — header bar shown above the chat when a project conversation is active.
 * Displays project title, status, and quick actions.
 */
import React, { useState, useEffect, useCallback } from 'react';
import { ContextIndicator } from './ContextIndicator';

interface Props {
  projectId: string;
  onClose: () => void;
  onResetContext?: () => void;
  contextUsage?: { percent: number; tokens: number; maxTokens: number };
  conversationId?: string;
}

const STATUS_EMOJI: Record<string, string> = {
  planning: '📋',
  active: '🚀',
  completed: '✅',
  archived: '📦',
};

export default function ProjectHeader({ projectId, onClose, onResetContext, contextUsage, conversationId }: Props) {
  const [project, setProject] = useState<{ title: string; status: string; tasks?: any[] } | null>(null);

  const loadProject = useCallback(async () => {
    try {
      const result = await window.api.workspaceGetProject(projectId);
      if (result.success && result.project) {
        setProject(result.project);
      }
    } catch (err) {
      console.error('Failed to load project:', err);
    }
  }, [projectId]);

  useEffect(() => { loadProject(); }, [loadProject]);

  if (!project) return null;

  const emoji = STATUS_EMOJI[project.status] || '📁';
  const taskCount = project.tasks?.length || 0;

  return (
    <div className="task-view-header project-header">
      <div className="task-view-left">
        <span className="project-header-badge">{emoji} Project</span>
        <span className="task-view-separator">›</span>
        <span className="task-view-title">{project.title}</span>
        <span className="project-header-meta">{taskCount} task{taskCount !== 1 ? 's' : ''}</span>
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
          title="Detach from project (back to plain chat)"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
