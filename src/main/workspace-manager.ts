/**
 * WorkspaceManager — CRUD for Tasks and Projects.
 *
 * Storage layout:
 *   ~/.az-avatar/tasks/_index.json                           — TasksIndex
 *   ~/.az-avatar/tasks/<id>.md                               — standalone task files
 *   ~/.az-avatar/projects/_index.json                        — ProjectsIndex
 *   ~/.az-avatar/projects/<proj-id>/project.md               — project file (in its own subfolder)
 *   ~/.az-avatar/projects/<proj-id>/<task-id>.md             — active tasks belonging to a project
 *   ~/.az-avatar/projects/<proj-id>/archived/<task-id>.md    — done tasks (archived)
 *
 * Each MD file uses YAML frontmatter for metadata and Markdown body for content.
 */

import fs from 'fs';
import path from 'path';
import { AZ_AVATAR_DIR } from './config';
import {
  Task, TaskMeta, TaskStatus, TasksIndex,
  Project, ProjectMeta, ProjectStatus, ProjectsIndex,
  CreateTaskParams, UpdateTaskParams,
  CreateProjectParams, UpdateProjectParams,
} from '../shared/workspace-types';

const TASKS_DIR = path.join(AZ_AVATAR_DIR, 'tasks');
const TASKS_INDEX = path.join(TASKS_DIR, '_index.json');
const PROJECTS_DIR = path.join(AZ_AVATAR_DIR, 'projects');
const PROJECTS_INDEX = path.join(PROJECTS_DIR, '_index.json');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Resolve the file path for a task — project tasks live inside the project folder.
 *  Archived (done) project tasks live in projects/<proj-id>/archived/<task-id>.md */
function taskFilePath(taskId: string, projectId?: string, archived = false): string {
  if (projectId) {
    if (archived) {
      return path.join(PROJECTS_DIR, projectId, 'archived', `${taskId}.md`);
    }
    return path.join(PROJECTS_DIR, projectId, `${taskId}.md`);
  }
  return path.join(TASKS_DIR, `${taskId}.md`);
}

/** Find a task file on disk — checks both active and archived locations */
function findTaskFile(taskId: string, projectId?: string): { filePath: string; archived: boolean } | null {
  if (projectId) {
    const activePath = taskFilePath(taskId, projectId, false);
    if (fs.existsSync(activePath)) return { filePath: activePath, archived: false };
    const archivedPath = taskFilePath(taskId, projectId, true);
    if (fs.existsSync(archivedPath)) return { filePath: archivedPath, archived: true };
    return null;
  }
  const standalonePath = taskFilePath(taskId);
  if (fs.existsSync(standalonePath)) return { filePath: standalonePath, archived: false };
  return null;
}

/** Resolve the file path for a project */
function projectFilePath(projectId: string): string {
  return path.join(PROJECTS_DIR, projectId, 'project.md');
}

/** Serialize YAML frontmatter + markdown body into a .md string */
function toMarkdown(frontmatter: Record<string, any>, body: string): string {
  const lines = ['---'];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const item of value) lines.push(`  - ${item}`);
    } else {
      lines.push(`${key}: ${JSON.stringify(value)}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n') + body;
}

/** Parse YAML frontmatter + body from a .md string (simple parser, no lib needed) */
function parseMarkdown(content: string): { frontmatter: Record<string, any>; body: string } {
  const fm: Record<string, any> = {};
  if (!content.startsWith('---')) return { frontmatter: fm, body: content };

  const endIdx = content.indexOf('\n---', 3);
  if (endIdx === -1) return { frontmatter: fm, body: content };

  const fmBlock = content.slice(4, endIdx).trim();
  let currentKey = '';

  for (const line of fmBlock.split('\n')) {
    const arrayItem = line.match(/^\s+-\s+(.+)/);
    if (arrayItem && currentKey) {
      if (!Array.isArray(fm[currentKey])) fm[currentKey] = [];
      fm[currentKey].push(arrayItem[1].trim());
      continue;
    }
    const kv = line.match(/^(\w[\w-]*)\s*:\s*(.*)/);
    if (kv) {
      currentKey = kv[1];
      let val = kv[2].trim();
      if (val) {
        try { val = JSON.parse(val); } catch { /* keep as string */ }
      }
      fm[currentKey] = val || '';
    }
  }

  const body = content.slice(endIdx + 4).replace(/^\n/, '');
  return { frontmatter: fm, body };
}

// ---------------------------------------------------------------------------
// Migration — move files from old flat layout to new project-subfolder layout
// ---------------------------------------------------------------------------

export function migrateWorkspaceLayout(): void {
  ensureDir(TASKS_DIR);
  ensureDir(PROJECTS_DIR);

  // 1. Migrate project files: projects/<id>.md → projects/<id>/project.md
  const projectsIndex = loadProjectsIndex();
  for (const proj of projectsIndex.projects) {
    const oldPath = path.join(PROJECTS_DIR, `${proj.id}.md`);
    const newDir = path.join(PROJECTS_DIR, proj.id);
    const newPath = path.join(newDir, 'project.md');

    if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
      ensureDir(newDir);
      fs.renameSync(oldPath, newPath);
      console.log(`[workspace] Migrated project: ${oldPath} → ${newPath}`);
    }
  }

  // 2. Migrate project tasks: tasks/<task-id>.md → projects/<proj-id>/<task-id>.md
  const tasksIndex = loadTasksIndex();
  for (const task of tasksIndex.tasks) {
    if (!task.projectId) continue;

    const oldPath = path.join(TASKS_DIR, `${task.id}.md`);
    const newDir = path.join(PROJECTS_DIR, task.projectId);
    const isArchived = task.status === 'done';
    const newPath = isArchived
      ? path.join(newDir, 'archived', `${task.id}.md`)
      : path.join(newDir, `${task.id}.md`);

    if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
      ensureDir(path.dirname(newPath));
      fs.renameSync(oldPath, newPath);
      console.log(`[workspace] Migrated task: ${oldPath} → ${newPath}`);
    }
  }

  // 3. Move existing done project tasks from active to archived subfolder
  for (const task of tasksIndex.tasks) {
    if (!task.projectId || task.status !== 'done') continue;
    const activePath = path.join(PROJECTS_DIR, task.projectId, `${task.id}.md`);
    const archivedPath = path.join(PROJECTS_DIR, task.projectId, 'archived', `${task.id}.md`);
    if (fs.existsSync(activePath) && !fs.existsSync(archivedPath)) {
      ensureDir(path.dirname(archivedPath));
      fs.renameSync(activePath, archivedPath);
      console.log(`[workspace] Archived done task: ${activePath} → ${archivedPath}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Tasks Index
// ---------------------------------------------------------------------------

function loadTasksIndex(): TasksIndex {
  ensureDir(TASKS_DIR);
  if (fs.existsSync(TASKS_INDEX)) {
    try { return JSON.parse(fs.readFileSync(TASKS_INDEX, 'utf-8')); } catch { /* reset */ }
  }
  return { tasks: [] };
}

function saveTasksIndex(index: TasksIndex): void {
  ensureDir(TASKS_DIR);
  fs.writeFileSync(TASKS_INDEX, JSON.stringify(index, null, 2), 'utf-8');
}

// ---------------------------------------------------------------------------
// Projects Index
// ---------------------------------------------------------------------------

function loadProjectsIndex(): ProjectsIndex {
  ensureDir(PROJECTS_DIR);
  if (fs.existsSync(PROJECTS_INDEX)) {
    try { return JSON.parse(fs.readFileSync(PROJECTS_INDEX, 'utf-8')); } catch { /* reset */ }
  }
  return { projects: [] };
}

function saveProjectsIndex(index: ProjectsIndex): void {
  ensureDir(PROJECTS_DIR);
  fs.writeFileSync(PROJECTS_INDEX, JSON.stringify(index, null, 2), 'utf-8');
}

// ---------------------------------------------------------------------------
// Task CRUD
// ---------------------------------------------------------------------------

export function createTask(params: CreateTaskParams, conversationId: string): Task {
  const now = new Date().toISOString();
  const id = generateId('task');

  const meta: TaskMeta = {
    id,
    title: params.title,
    status: 'todo',
    conversationId,
    projectId: params.projectId,
    createdAt: now,
    updatedAt: now,
  };

  const body = params.body || defaultTaskBody(params.title);
  const md = toMarkdown(taskMetaToFrontmatter(meta), body);
  const filePath = taskFilePath(id, params.projectId);
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, md, 'utf-8');

  // Update index
  const index = loadTasksIndex();
  index.tasks.push(meta);
  saveTasksIndex(index);

  // If part of a project, add to project's taskIds
  if (params.projectId) {
    addTaskToProject(params.projectId, id);
  }

  return { ...meta, body };
}

export function getTask(id: string): Task | null {
  // Look up projectId from index to find the right file
  const index = loadTasksIndex();
  const meta = index.tasks.find(t => t.id === id);
  const found = findTaskFile(id, meta?.projectId);

  if (!found) return null;

  const { frontmatter, body } = parseMarkdown(fs.readFileSync(found.filePath, 'utf-8'));
  return {
    id: frontmatter.id || id,
    title: frontmatter.title || 'Untitled',
    status: (frontmatter.status as TaskStatus) || 'todo',
    conversationId: frontmatter.conversationId || '',
    projectId: frontmatter.projectId || undefined,
    createdAt: frontmatter.createdAt || '',
    updatedAt: frontmatter.updatedAt || '',
    body,
  };
}

export function updateTask(params: UpdateTaskParams): Task | null {
  const task = getTask(params.id);
  if (!task) return null;

  const oldProjectId = task.projectId;
  const oldStatus = task.status;
  if (params.title !== undefined) task.title = params.title;
  if (params.status !== undefined) task.status = params.status;
  if (params.body !== undefined) task.body = params.body;
  if (params.projectId !== undefined) task.projectId = params.projectId;
  task.updatedAt = new Date().toISOString();

  const newProjectId = task.projectId;
  const wasArchived = oldStatus === 'done' && !!oldProjectId;
  const shouldArchive = task.status === 'done' && !!newProjectId;

  // Determine old file location
  const oldFound = findTaskFile(task.id, oldProjectId);
  const oldPath = oldFound?.filePath || taskFilePath(task.id, oldProjectId, wasArchived);

  // Determine new file location
  const newPath = taskFilePath(task.id, newProjectId, shouldArchive);

  // Remove old file if path changed
  if (oldPath !== newPath && fs.existsSync(oldPath)) {
    fs.unlinkSync(oldPath);
  }

  const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
  ensureDir(path.dirname(newPath));
  fs.writeFileSync(newPath, md, 'utf-8');

  // Update index
  const index = loadTasksIndex();
  const idx = index.tasks.findIndex(t => t.id === task.id);
  if (idx >= 0) {
    index.tasks[idx] = taskToMeta(task);
    saveTasksIndex(index);
  }

  return task;
}

export function deleteTask(id: string): boolean {
  const task = getTask(id);
  if (!task) return false;

  // Remove file (may be in active or archived location)
  const found = findTaskFile(id, task.projectId);
  if (found && fs.existsSync(found.filePath)) fs.unlinkSync(found.filePath);

  // Remove from index
  const index = loadTasksIndex();
  index.tasks = index.tasks.filter(t => t.id !== id);
  saveTasksIndex(index);

  // Remove from project if applicable
  if (task.projectId) {
    removeTaskFromProject(task.projectId, id);
  }

  return true;
}

export function listTasks(): TaskMeta[] {
  return loadTasksIndex().tasks;
}

/**
 * Look up a task by its linked conversation ID.
 * Returns the full Task (with body) or null if no task is linked.
 */
export function getTaskByConversationId(conversationId: string): Task | null {
  const meta = loadTasksIndex().tasks.find(t => t.conversationId === conversationId);
  if (!meta) return null;
  return getTask(meta.id);
}



// ---------------------------------------------------------------------------
// Project CRUD
// ---------------------------------------------------------------------------

export function createProject(params: CreateProjectParams, conversationId: string): Project {
  const now = new Date().toISOString();
  const id = generateId('proj');

  const meta: ProjectMeta = {
    id,
    title: params.title,
    status: 'planning',
    conversationId,
    createdAt: now,
    updatedAt: now,
  };

  const body = params.body || defaultProjectBody(params.title);
  const taskIds: string[] = [];
  const fm = { ...projectMetaToFrontmatter(meta), taskIds };
  const md = toMarkdown(fm, body);
  const projDir = path.join(PROJECTS_DIR, id);
  ensureDir(projDir);
  fs.writeFileSync(path.join(projDir, 'project.md'), md, 'utf-8');

  // Update index
  const index = loadProjectsIndex();
  index.projects.push(meta);
  saveProjectsIndex(index);

  return { ...meta, body, taskIds };
}

export function getProject(id: string): Project | null {
  const filePath = projectFilePath(id);
  if (!fs.existsSync(filePath)) return null;

  const { frontmatter, body } = parseMarkdown(fs.readFileSync(filePath, 'utf-8'));
  const taskIds = Array.isArray(frontmatter.taskIds) ? frontmatter.taskIds : [];

  return {
    id: frontmatter.id || id,
    title: frontmatter.title || 'Untitled',
    status: (frontmatter.status as ProjectStatus) || 'planning',
    conversationId: frontmatter.conversationId || '',
    createdAt: frontmatter.createdAt || '',
    updatedAt: frontmatter.updatedAt || '',
    body,
    taskIds,
  };
}

export function updateProject(params: UpdateProjectParams): Project | null {
  const project = getProject(params.id);
  if (!project) return null;

  if (params.title !== undefined) project.title = params.title;
  if (params.status !== undefined) project.status = params.status;
  if (params.body !== undefined) project.body = params.body;
  if (params.taskIds !== undefined) project.taskIds = params.taskIds;
  project.updatedAt = new Date().toISOString();

  const fm = { ...projectMetaToFrontmatter(project), taskIds: project.taskIds };
  const md = toMarkdown(fm, project.body);
  fs.writeFileSync(projectFilePath(project.id), md, 'utf-8');

  // Update index
  const index = loadProjectsIndex();
  const idx = index.projects.findIndex(p => p.id === project.id);
  if (idx >= 0) {
    index.projects[idx] = projectToMeta(project);
    saveProjectsIndex(index);
  }

  return project;
}

export function deleteProject(id: string): boolean {
  const project = getProject(id);
  if (!project) return false;

  // Remove the entire project directory (project.md + task files + archived/)
  const projDir = path.join(PROJECTS_DIR, id);

  // But first, move task files back to standalone tasks dir
  for (const taskId of project.taskIds) {
    // Find task file in either active or archived location
    const found = findTaskFile(taskId, id);
    if (found && fs.existsSync(found.filePath)) {
      const standalonePath = path.join(TASKS_DIR, `${taskId}.md`);
      fs.renameSync(found.filePath, standalonePath);
    }
    // Clear projectId in index
    const tIndex = loadTasksIndex();
    const tIdx = tIndex.tasks.findIndex(t => t.id === taskId);
    if (tIdx >= 0) {
      tIndex.tasks[tIdx].projectId = undefined;
      tIndex.tasks[tIdx].updatedAt = new Date().toISOString();
      saveTasksIndex(tIndex);
    }
    // Update task frontmatter
    const task = getTask(taskId);
    if (task) {
      task.projectId = undefined;
      task.updatedAt = new Date().toISOString();
      const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
      fs.writeFileSync(path.join(TASKS_DIR, `${taskId}.md`), md, 'utf-8');
    }
  }

  // Remove project directory (should only contain project.md now)
  if (fs.existsSync(projDir)) {
    fs.rmSync(projDir, { recursive: true, force: true });
  }

  // Remove from index
  const index = loadProjectsIndex();
  index.projects = index.projects.filter(p => p.id !== id);
  saveProjectsIndex(index);

  return true;
}

export function listProjects(): ProjectMeta[] {
  return loadProjectsIndex().projects;
}

/** Get project with fully resolved tasks (not just IDs) */
export function getProjectWithTasks(id: string): (Project & { tasks: TaskMeta[] }) | null {
  const project = getProject(id);
  if (!project) return null;

  const tasksIndex = loadTasksIndex();
  const tasks = project.taskIds
    .map(tid => tasksIndex.tasks.find(t => t.id === tid))
    .filter(Boolean) as TaskMeta[];

  return { ...project, tasks };
}

// ---------------------------------------------------------------------------
// Project ↔ Task linking helpers
// ---------------------------------------------------------------------------

function addTaskToProject(projectId: string, taskId: string): void {
  const project = getProject(projectId);
  if (!project) return;
  if (!project.taskIds.includes(taskId)) {
    project.taskIds.push(taskId);
    project.updatedAt = new Date().toISOString();
    const fm = { ...projectMetaToFrontmatter(project), taskIds: project.taskIds };
    const md = toMarkdown(fm, project.body);
    fs.writeFileSync(projectFilePath(projectId), md, 'utf-8');
  }
}

function removeTaskFromProject(projectId: string, taskId: string): void {
  const project = getProject(projectId);
  if (!project) return;
  project.taskIds = project.taskIds.filter(id => id !== taskId);
  project.updatedAt = new Date().toISOString();
  const fm = { ...projectMetaToFrontmatter(project), taskIds: project.taskIds };
  const md = toMarkdown(fm, project.body);
  fs.writeFileSync(projectFilePath(projectId), md, 'utf-8');
}

/** Move a standalone task into a project (or between projects) */
export function addExistingTaskToProject(projectId: string, taskId: string): boolean {
  const task = getTask(taskId);
  if (!task) return false;

  const oldProjectId = task.projectId;

  // Remove from old project if applicable
  if (oldProjectId) {
    removeTaskFromProject(oldProjectId, taskId);
  }

  // Find old file (may be in archived subfolder)
  const oldFound = findTaskFile(taskId, oldProjectId);
  const oldPath = oldFound?.filePath || taskFilePath(taskId, oldProjectId);

  // Determine new path — keep done tasks in archived subfolder
  const shouldArchive = task.status === 'done';
  const newPath = taskFilePath(taskId, projectId, shouldArchive);
  ensureDir(path.dirname(newPath));

  if (fs.existsSync(oldPath)) {
    fs.renameSync(oldPath, newPath);
  }

  // Update task frontmatter with new projectId
  task.projectId = projectId;
  task.updatedAt = new Date().toISOString();
  const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
  fs.writeFileSync(newPath, md, 'utf-8');

  // Update tasks index
  const index = loadTasksIndex();
  const idx = index.tasks.findIndex(t => t.id === taskId);
  if (idx >= 0) {
    index.tasks[idx].projectId = projectId;
    index.tasks[idx].updatedAt = task.updatedAt;
    saveTasksIndex(index);
  }

  // Add to new project
  addTaskToProject(projectId, taskId);

  return true;
}

/** Detach a task from its project and make it standalone */
export function detachTaskFromProject(taskId: string): boolean {
  const task = getTask(taskId);
  if (!task || !task.projectId) return false;

  const oldProjectId = task.projectId;

  // Find old file (may be in archived subfolder)
  const oldFound = findTaskFile(taskId, oldProjectId);
  const oldPath = oldFound?.filePath || taskFilePath(taskId, oldProjectId);

  // Move file to standalone tasks dir
  const newPath = taskFilePath(taskId, undefined);
  ensureDir(path.dirname(newPath));
  if (fs.existsSync(oldPath)) {
    fs.renameSync(oldPath, newPath);
  }

  // Update task frontmatter
  task.projectId = undefined;
  task.updatedAt = new Date().toISOString();
  const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
  fs.writeFileSync(newPath, md, 'utf-8');

  // Update tasks index
  const index = loadTasksIndex();
  const idx = index.tasks.findIndex(t => t.id === taskId);
  if (idx >= 0) {
    index.tasks[idx].projectId = undefined;
    index.tasks[idx].updatedAt = task.updatedAt;
    saveTasksIndex(index);
  }

  // Remove from project's taskIds
  removeTaskFromProject(oldProjectId, taskId);

  return true;
}



// ---------------------------------------------------------------------------
// Conversion helpers
// ---------------------------------------------------------------------------

function taskMetaToFrontmatter(meta: TaskMeta): Record<string, any> {
  return {
    id: meta.id,
    title: meta.title,
    status: meta.status,
    conversationId: meta.conversationId,
    projectId: meta.projectId,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

function taskToMeta(task: Task): TaskMeta {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    conversationId: task.conversationId,
    projectId: task.projectId,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function projectMetaToFrontmatter(meta: ProjectMeta): Record<string, any> {
  return {
    id: meta.id,
    title: meta.title,
    status: meta.status,
    conversationId: meta.conversationId,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

function projectToMeta(project: Project): ProjectMeta {
  return {
    id: project.id,
    title: project.title,
    status: project.status,
    conversationId: project.conversationId,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Default body templates
// ---------------------------------------------------------------------------

function defaultTaskBody(title: string): string {
  return `# ${title}

## Goal


## Steps
- [ ] 

## Resources

## Notes
`;
}

function defaultProjectBody(title: string): string {
  return `# ${title}

## Description


## Plan


## Resources
`;
}
