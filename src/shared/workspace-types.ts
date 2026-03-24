/**
 * Shared types for the workspace system: Tasks and Projects.
 *
 * Tasks and Projects are stored as Markdown files with YAML frontmatter.
 * Each task/project has an associated conversation for AI interaction.
 */

// --- Task ---

export type TaskStatus = 'todo' | 'in-progress' | 'done' | 'blocked';

/** Metadata stored in task YAML frontmatter */
export interface TaskMeta {
  id: string;
  title: string;
  status: TaskStatus;
  conversationId: string;
  projectId?: string;        // undefined = standalone task
  worktreePath?: string;     // Absolute path to git worktree for this task
  worktreeBranch?: string;   // Branch checked out in the worktree
  createdAt: string;
  updatedAt: string;
}

/** Full task including the markdown body */
export interface Task extends TaskMeta {
  body: string;              // Markdown content (goal, steps, resources, notes)
}

// --- Project ---

export type ProjectStatus = 'planning' | 'active' | 'completed' | 'archived';

/** Metadata stored in project YAML frontmatter */
export interface ProjectMeta {
  id: string;
  title: string;
  status: ProjectStatus;
  conversationId: string;
  gitRepo?: string;          // Absolute path to the project's git repository
  createdAt: string;
  updatedAt: string;
}

/** Full project including the markdown body */
export interface Project extends ProjectMeta {
  body: string;              // Markdown content (description, plan, resources)
  taskIds: string[];         // Ordered list of task IDs in this project
}

// --- Index files ---

export interface TasksIndex {
  tasks: TaskMeta[];
}

export interface ProjectsIndex {
  projects: ProjectMeta[];
}

// --- IPC payloads ---

export interface CreateTaskParams {
  title: string;
  body?: string;
  projectId?: string;
}

export interface UpdateTaskParams {
  id: string;
  title?: string;
  status?: TaskStatus;
  body?: string;
  projectId?: string;        // Set or change project association
}

export interface CreateProjectParams {
  title: string;
  body?: string;
  gitRepo?: string;          // Link project to a git repository
}

export interface UpdateProjectParams {
  id: string;
  title?: string;
  status?: ProjectStatus;
  body?: string;
  taskIds?: string[];        // Reorder or update task list
  gitRepo?: string;          // Set or change git repository link
}
