/**
 * WorkspaceManager — CRUD for Tasks and Projects.
 *
 * Storage layout:
 *   ~/.az-avatar/tasks/_index.json   — TasksIndex
 *   ~/.az-avatar/tasks/<id>.md       — individual task files
 *   ~/.az-avatar/projects/_index.json — ProjectsIndex
 *   ~/.az-avatar/projects/<id>.md     — individual project files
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
      // Try JSON parse for quoted strings, booleans, numbers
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
  ensureDir(TASKS_DIR);
  fs.writeFileSync(path.join(TASKS_DIR, `${id}.md`), md, 'utf-8');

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
  const filePath = path.join(TASKS_DIR, `${id}.md`);
  if (!fs.existsSync(filePath)) return null;

  const { frontmatter, body } = parseMarkdown(fs.readFileSync(filePath, 'utf-8'));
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

  if (params.title !== undefined) task.title = params.title;
  if (params.status !== undefined) task.status = params.status;
  if (params.body !== undefined) task.body = params.body;
  if (params.projectId !== undefined) task.projectId = params.projectId;
  task.updatedAt = new Date().toISOString();

  const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
  fs.writeFileSync(path.join(TASKS_DIR, `${task.id}.md`), md, 'utf-8');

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

  // Remove file
  const filePath = path.join(TASKS_DIR, `${id}.md`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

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
  ensureDir(PROJECTS_DIR);
  fs.writeFileSync(path.join(PROJECTS_DIR, `${id}.md`), md, 'utf-8');

  // Update index
  const index = loadProjectsIndex();
  index.projects.push(meta);
  saveProjectsIndex(index);

  return { ...meta, body, taskIds };
}

export function getProject(id: string): Project | null {
  const filePath = path.join(PROJECTS_DIR, `${id}.md`);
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
  fs.writeFileSync(path.join(PROJECTS_DIR, `${project.id}.md`), md, 'utf-8');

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

  // Remove file
  const filePath = path.join(PROJECTS_DIR, `${id}.md`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

  // Remove from index
  const index = loadProjectsIndex();
  index.projects = index.projects.filter(p => p.id !== id);
  saveProjectsIndex(index);

  // Note: we do NOT delete the project's tasks here — they become standalone.
  // Unlink them from the project instead.
  for (const taskId of project.taskIds) {
    const task = getTask(taskId);
    if (task) {
      updateTask({ id: taskId, ...({} as any) });
      // Clear projectId by rewriting
      task.projectId = undefined;
      task.updatedAt = new Date().toISOString();
      const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
      fs.writeFileSync(path.join(TASKS_DIR, `${taskId}.md`), md, 'utf-8');
      const tIndex = loadTasksIndex();
      const tIdx = tIndex.tasks.findIndex(t => t.id === taskId);
      if (tIdx >= 0) {
        tIndex.tasks[tIdx].projectId = undefined;
        tIndex.tasks[tIdx].updatedAt = task.updatedAt;
        saveTasksIndex(tIndex);
      }
    }
  }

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
    fs.writeFileSync(path.join(PROJECTS_DIR, `${projectId}.md`), md, 'utf-8');
  }
}

function removeTaskFromProject(projectId: string, taskId: string): void {
  const project = getProject(projectId);
  if (!project) return;
  project.taskIds = project.taskIds.filter(id => id !== taskId);
  project.updatedAt = new Date().toISOString();
  const fm = { ...projectMetaToFrontmatter(project), taskIds: project.taskIds };
  const md = toMarkdown(fm, project.body);
  fs.writeFileSync(path.join(PROJECTS_DIR, `${projectId}.md`), md, 'utf-8');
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
