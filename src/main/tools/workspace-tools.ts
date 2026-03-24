/**
 * AI-callable tools for managing Tasks and Projects.
 * Follows the same pattern as OutlookTools — provides getToolDefinitions() and callTool().
 */

import * as workspace from '../workspace-manager';
import type { TaskStatus, ProjectStatus } from '../../shared/workspace-types';

/** Callback to create a conversation in the main conversation store */
type CreateConversationFn = (title: string) => string; // returns conversationId

/** Optional callback to notify renderer when a task/project is updated */
type NotifyUpdateFn = (type: 'task' | 'project', data: any) => void;

export class WorkspaceTools {
  private createConversation: CreateConversationFn;
  private notifyUpdate: NotifyUpdateFn | null;

  constructor(createConversation: CreateConversationFn, notifyUpdate?: NotifyUpdateFn) {
    this.createConversation = createConversation;
    this.notifyUpdate = notifyUpdate || null;
  }

  getToolDefinitions() {
    return [
      {
        name: 'workspace_list_tasks',
        description: 'List all tasks. Returns id, title, status, projectId for each task.',
        inputSchema: {
          type: 'object' as const,
          properties: {},
        },
      },
      {
        name: 'workspace_get_task',
        description: 'Get a task by ID. Returns full task including markdown body (goal, steps, resources).',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Task ID' },
          },
          required: ['id'],
        },
      },
      {
        name: 'workspace_create_task',
        description:
          'Create a new task. A task has a title and optional markdown body (goal, steps, resources). ' +
          'Can optionally belong to a project. Returns the created task with its ID and conversationId.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            title: { type: 'string', description: 'Task title' },
            body: {
              type: 'string',
              description:
                'Markdown body for the task. Use sections: ## Goal, ## Steps (with - [ ] checkboxes), ## Resources (file paths), ## Notes',
            },
            projectId: {
              type: 'string',
              description: 'Project ID to add this task to (optional — omit for standalone task)',
            },
          },
          required: ['title'],
        },
      },
      {
        name: 'workspace_update_task',
        description: 'Update an existing task. Can change title, status, and/or markdown body.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Task ID to update' },
            title: { type: 'string', description: 'New title (optional)' },
            status: {
              type: 'string',
              enum: ['todo', 'in-progress', 'done', 'blocked'],
              description: 'New status (optional)',
            },
            body: { type: 'string', description: 'New markdown body (optional — replaces entire body)' },
          },
          required: ['id'],
        },
      },
      {
        name: 'workspace_delete_task',
        description: 'Delete a task by ID. If the task belongs to a project, it is removed from the project.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Task ID to delete' },
          },
          required: ['id'],
        },
      },
      {
        name: 'workspace_list_projects',
        description: 'List all projects. Returns id, title, status for each project.',
        inputSchema: {
          type: 'object' as const,
          properties: {},
        },
      },
      {
        name: 'workspace_get_project',
        description:
          'Get a project by ID. Returns full project including markdown body, task IDs, and summary of each task.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Project ID' },
          },
          required: ['id'],
        },
      },
      {
        name: 'workspace_create_project',
        description:
          'Create a new project. A project has a title and optional markdown body (description, plan, resources). ' +
          'Can optionally link to a git repository for automatic worktree isolation per task. ' +
          'Returns the created project with its ID and conversationId.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            title: { type: 'string', description: 'Project title' },
            body: {
              type: 'string',
              description:
                'Markdown body for the project. Use sections: ## Description, ## Plan, ## Resources',
            },
            gitRepo: {
              type: 'string',
              description: 'Absolute path to a git repository. When set, tasks in this project automatically get their own git worktree for branch isolation.',
            },
          },
          required: ['title'],
        },
      },
      {
        name: 'workspace_update_project',
        description: 'Update an existing project. Can change title, status, body, and/or git repository link.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Project ID to update' },
            title: { type: 'string', description: 'New title (optional)' },
            status: {
              type: 'string',
              enum: ['planning', 'active', 'completed', 'archived'],
              description: 'New status (optional)',
            },
            body: { type: 'string', description: 'New markdown body (optional — replaces entire body)' },
            gitRepo: {
              type: 'string',
              description: 'Absolute path to a git repository. When set, tasks get automatic git worktree isolation.',
            },
          },
          required: ['id'],
        },
      },
      {
        name: 'workspace_delete_project',
        description:
          'Delete a project by ID. Tasks belonging to the project become standalone (they are NOT deleted).',
        inputSchema: {
          type: 'object' as const,
          properties: {
            id: { type: 'string', description: 'Project ID to delete' },
          },
          required: ['id'],
        },
      },
      {
        name: 'workspace_add_task_to_project',
        description: 'Add an existing standalone task to a project.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            taskId: { type: 'string', description: 'Task ID' },
            projectId: { type: 'string', description: 'Project ID' },
          },
          required: ['taskId', 'projectId'],
        },
      },
    ];
  }

  async callTool(name: string, args: any): Promise<{ content: { type: string; text: string }[] }> {
    switch (name) {
      case 'workspace_list_tasks':
        return this.listTasks();
      case 'workspace_get_task':
        return this.getTask(args.id);
      case 'workspace_create_task':
        return this.createTask(args.title, args.body, args.projectId);
      case 'workspace_update_task':
        return this.updateTask(args.id, args.title, args.status, args.body);
      case 'workspace_delete_task':
        return this.deleteTask(args.id);
      case 'workspace_list_projects':
        return this.listProjects();
      case 'workspace_get_project':
        return this.getProject(args.id);
      case 'workspace_create_project':
        return this.createProject(args.title, args.body, args.gitRepo);
      case 'workspace_update_project':
        return this.updateProject(args.id, args.title, args.status, args.body, args.gitRepo);
      case 'workspace_delete_project':
        return this.deleteProject(args.id);
      case 'workspace_add_task_to_project':
        return this.addTaskToProject(args.taskId, args.projectId);
      default:
        throw new Error(`Unknown workspace tool: ${name}`);
    }
  }

  // --- Implementations ---

  private wrap(data: any): { content: { type: string; text: string }[] } {
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }

  private listTasks() {
    const tasks = workspace.listTasks();
    return this.wrap({ tasks });
  }

  private getTask(id: string) {
    const task = workspace.getTask(id);
    if (!task) throw new Error(`Task ${id} not found`);
    return this.wrap(task);
  }

  private createTask(title: string, body?: string, projectId?: string) {
    const convId = this.createConversation(`Task: ${title}`);
    const task = workspace.createTask({ title, body, projectId }, convId);
    return this.wrap({ message: `Task "${title}" created`, task });
  }

  private updateTask(id: string, title?: string, status?: TaskStatus, body?: string) {
    const params: any = { id };
    if (title !== undefined) params.title = title;
    if (status !== undefined) params.status = status;
    if (body !== undefined) params.body = body;
    const task = workspace.updateTask(params);
    if (!task) throw new Error(`Task ${id} not found`);
    this.notifyUpdate?.('task', task);
    return this.wrap({ message: `Task "${task.title}" updated`, task });
  }

  private deleteTask(id: string) {
    const task = workspace.getTask(id);
    if (!task) throw new Error(`Task ${id} not found`);
    const success = workspace.deleteTask(id);
    if (!success) throw new Error(`Failed to delete task ${id}`);
    return this.wrap({ message: `Task "${task.title}" deleted` });
  }

  private listProjects() {
    const projects = workspace.listProjects();
    return this.wrap({ projects });
  }

  private getProject(id: string) {
    const result = workspace.getProjectWithTasks(id);
    if (!result) throw new Error(`Project ${id} not found`);
    return this.wrap(result);
  }

  private createProject(title: string, body?: string, gitRepo?: string) {
    const convId = this.createConversation(`Project: ${title}`);
    const project = workspace.createProject({ title, body, gitRepo }, convId);
    return this.wrap({ message: `Project "${title}" created`, project });
  }

  private updateProject(id: string, title?: string, status?: ProjectStatus, body?: string, gitRepo?: string) {
    const params: any = { id };
    if (title !== undefined) params.title = title;
    if (status !== undefined) params.status = status;
    if (body !== undefined) params.body = body;
    if (gitRepo !== undefined) params.gitRepo = gitRepo;
    const project = workspace.updateProject(params);
    if (!project) throw new Error(`Project ${id} not found`);
    this.notifyUpdate?.('project', project);
    return this.wrap({ message: `Project "${project.title}" updated`, project });
  }

  private deleteProject(id: string) {
    const project = workspace.getProject(id);
    if (!project) throw new Error(`Project ${id} not found`);
    const success = workspace.deleteProject(id);
    if (!success) throw new Error(`Failed to delete project ${id}`);
    return this.wrap({ message: `Project "${project.title}" deleted. Its tasks are now standalone.` });
  }

  private addTaskToProject(taskId: string, projectId: string) {
    const task = workspace.getTask(taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);

    const project = workspace.getProject(projectId);
    if (!project) throw new Error(`Project ${projectId} not found`);

    const success = workspace.addExistingTaskToProject(projectId, taskId);
    if (!success) throw new Error(`Failed to add task ${taskId} to project ${projectId}`);

    return this.wrap({
      message: `Task "${task.title}" added to project "${project.title}"`,
    });
  }
}
