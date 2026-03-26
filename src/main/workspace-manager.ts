/**
 * WorkspaceManager — CRUD for Tasks and Projects.
 *
 * Storage layout (folder-based tasks):
 *   ~/.az-avatar/tasks/_index.json                                    — TasksIndex
 *   ~/.az-avatar/tasks/<task-id>/task.md                              — standalone task folder
 *   ~/.az-avatar/projects/_index.json                                 — ProjectsIndex
 *   ~/.az-avatar/projects/<proj-id>/project.md                        — project file
 *   ~/.az-avatar/projects/<proj-id>/<task-id>/task.md                 — active project task folder
 *   ~/.az-avatar/projects/<proj-id>/archived/<task-id>/task.md        — archived (done) task folder
 *
 * Each task is a folder that contains task.md plus any artifacts (editor tabs, attachments).
 * Each MD file uses YAML frontmatter for metadata and Markdown body for content.
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { AZ_AVATAR_DIR } from './config';
import {
  Task, TaskMeta, TaskStatus, TasksIndex,
  Project, ProjectMeta, ProjectStatus, ProjectsIndex,
  CreateTaskParams, UpdateTaskParams,
  CreateProjectParams, UpdateProjectParams,
} from '../shared/workspace-types';
import { repairMojibake } from '../shared/text-repair';

const TASKS_DIR = path.join(AZ_AVATAR_DIR, 'tasks');
const TASKS_INDEX = path.join(TASKS_DIR, '_index.json');
const PROJECTS_DIR = path.join(AZ_AVATAR_DIR, 'projects');
const PROJECTS_INDEX = path.join(PROJECTS_DIR, '_index.json');

// Exported for file watcher in main process
export { TASKS_INDEX, PROJECTS_INDEX };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Resolve the directory for a task folder */
function taskDirPath(taskId: string, projectId?: string, archived = false): string {
  if (projectId) {
    if (archived) {
      return path.join(PROJECTS_DIR, projectId, 'archived', taskId);
    }
    return path.join(PROJECTS_DIR, projectId, taskId);
  }
  return path.join(TASKS_DIR, taskId);
}

/** Resolve the file path for a task's task.md inside its folder.
 *  Archived (done) project tasks live in projects/<proj-id>/archived/<task-id>/task.md */
function taskFilePath(taskId: string, projectId?: string, archived = false): string {
  return path.join(taskDirPath(taskId, projectId, archived), 'task.md');
}

/** Find a task file on disk — checks folder-based (new) and flat (legacy) locations */
function findTaskFile(taskId: string, projectId?: string): { filePath: string; archived: boolean } | null {
  if (projectId) {
    // New folder-based: projects/<proj-id>/<task-id>/task.md
    const activePath = taskFilePath(taskId, projectId, false);
    if (fs.existsSync(activePath)) return { filePath: activePath, archived: false };
    const archivedPath = taskFilePath(taskId, projectId, true);
    if (fs.existsSync(archivedPath)) return { filePath: archivedPath, archived: true };
    // Legacy flat: projects/<proj-id>/<task-id>.md
    const legacyActive = path.join(PROJECTS_DIR, projectId, `${taskId}.md`);
    if (fs.existsSync(legacyActive)) return { filePath: legacyActive, archived: false };
    const legacyArchived = path.join(PROJECTS_DIR, projectId, 'archived', `${taskId}.md`);
    if (fs.existsSync(legacyArchived)) return { filePath: legacyArchived, archived: true };
    return null;
  }
  // New folder-based: tasks/<task-id>/task.md
  const standalonePath = taskFilePath(taskId);
  if (fs.existsSync(standalonePath)) return { filePath: standalonePath, archived: false };
  // Legacy flat: tasks/<task-id>.md
  const legacyPath = path.join(TASKS_DIR, `${taskId}.md`);
  if (fs.existsSync(legacyPath)) return { filePath: legacyPath, archived: false };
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
  // Repair any mojibake (UTF-8 decoded as cp1252/Latin-1) before parsing
  const safeContent = repairMojibake(content);

  const fm: Record<string, any> = {};
  if (!safeContent.startsWith('---')) return { frontmatter: fm, body: safeContent };

  const endIdx = safeContent.indexOf('\n---', 3);
  if (endIdx === -1) return { frontmatter: fm, body: safeContent };

  const fmBlock = safeContent.slice(4, endIdx).trim();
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

  const body = safeContent.slice(endIdx + 4).replace(/^\n/, '');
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

  // 2. Migrate project tasks: flat file → folder-based
  //    tasks/<task-id>.md → projects/<proj-id>/<task-id>/task.md  (old layout → new)
  //    projects/<proj-id>/<task-id>.md → projects/<proj-id>/<task-id>/task.md  (previous layout → new)
  const tasksIndex = loadTasksIndex();
  for (const task of tasksIndex.tasks) {
    if (!task.projectId) continue;

    const isArchived = task.status === 'done';

    // Check all possible old locations
    const oldPaths = [
      path.join(TASKS_DIR, `${task.id}.md`),                                    // very old: tasks/<id>.md
      path.join(PROJECTS_DIR, task.projectId, `${task.id}.md`),                  // previous: projects/<proj>/<id>.md
      path.join(PROJECTS_DIR, task.projectId, 'archived', `${task.id}.md`),      // previous archived
    ];

    const newPath = taskFilePath(task.id, task.projectId, isArchived);
    if (fs.existsSync(newPath)) continue; // already migrated

    for (const oldPath of oldPaths) {
      if (fs.existsSync(oldPath)) {
        ensureDir(path.dirname(newPath));
        fs.renameSync(oldPath, newPath);
        console.log(`[workspace] Migrated task to folder: ${oldPath} → ${newPath}`);
        break;
      }
    }
  }

  // 3. Migrate standalone tasks: tasks/<task-id>.md → tasks/<task-id>/task.md
  for (const task of tasksIndex.tasks) {
    if (task.projectId) continue;

    const oldPath = path.join(TASKS_DIR, `${task.id}.md`);
    const newPath = taskFilePath(task.id);
    if (fs.existsSync(newPath)) continue; // already migrated

    if (fs.existsSync(oldPath)) {
      ensureDir(path.dirname(newPath));
      fs.renameSync(oldPath, newPath);
      console.log(`[workspace] Migrated standalone task to folder: ${oldPath} → ${newPath}`);
    }
  }

  // 4. Move active done project tasks to archived subfolder (folder-based)
  for (const task of tasksIndex.tasks) {
    if (!task.projectId || task.status !== 'done') continue;
    const activePath = taskFilePath(task.id, task.projectId, false);
    const archivedPath = taskFilePath(task.id, task.projectId, true);
    const activeDir = taskDirPath(task.id, task.projectId, false);
    if (fs.existsSync(activeDir) && !fs.existsSync(archivedPath)) {
      ensureDir(path.dirname(archivedPath));
      // Move entire folder
      fs.renameSync(activeDir, taskDirPath(task.id, task.projectId, true));
      console.log(`[workspace] Archived done task folder: ${activeDir}`);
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
// Git Worktree Lifecycle — auto-create/cleanup worktrees for tasks
// ---------------------------------------------------------------------------

/**
 * Derive a sanitised branch name from a task title.
 * E.g. "Fix Unicode in task cards" → "task/fix-unicode-in-task-cards"
 */
function taskBranchName(taskId: string, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
  return `task/${slug || taskId}`;
}

/**
 * Derive the worktree directory path from the repo path and branch name.
 * Convention: <repo-parent>/<repo-name>--<branch-slug>
 */
function worktreeDirPath(repoPath: string, branch: string): string {
  const repoName = path.basename(repoPath);
  const branchSlug = branch.replace(/\//g, '-');
  return path.join(path.dirname(repoPath), `${repoName}--${branchSlug}`);
}

/**
 * Ensure a git worktree exists for a task.
 * Creates one if the task's project has a gitRepo and the task has no worktree yet.
 * Returns the updated task (with worktreePath/worktreeBranch set) or the original task.
 * Non-fatal: if worktree creation fails, task proceeds without one.
 */
export function ensureTaskWorktree(task: Task): Task {
  // Already has a worktree — verify it still exists on disk
  if (task.worktreePath) {
    if (fs.existsSync(task.worktreePath)) return task;
    // Worktree was removed externally — clear fields and re-create below
    console.log(`[workspace] Worktree path gone: ${task.worktreePath}, will re-create`);
    task.worktreePath = undefined;
    task.worktreeBranch = undefined;
  }

  // Only for tasks in a project with a gitRepo
  if (!task.projectId) return task;
  const project = getProject(task.projectId);
  if (!project?.gitRepo) return task;

  // Verify the repo exists and is a git repo
  const repoPath = project.gitRepo;
  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    console.log(`[workspace] gitRepo not a valid git repo: ${repoPath}`);
    return task;
  }

  const branch = taskBranchName(task.id, task.title);
  const wtPath = worktreeDirPath(repoPath, branch);

  try {
    // Create worktree + branch
    execSync(`git worktree add "${wtPath}" -b "${branch}"`, {
      cwd: repoPath,
      stdio: 'pipe',
      timeout: 30000,
    });
    console.log(`[workspace] Created worktree: ${wtPath} (branch: ${branch})`);

    // Auto-symlink node_modules if the project has them
    const primaryNodeModules = path.join(repoPath, 'node_modules');
    if (fs.existsSync(primaryNodeModules) && fs.existsSync(path.join(repoPath, 'package.json'))) {
      try {
        const relPath = path.relative(wtPath, primaryNodeModules);
        fs.symlinkSync(relPath, path.join(wtPath, 'node_modules'));
        console.log(`[workspace] Symlinked node_modules in worktree`);
      } catch (e: any) {
        console.warn(`[workspace] node_modules symlink failed (non-fatal): ${e.message}`);
      }
    }

    // Persist worktree info on task
    task.worktreePath = wtPath;
    task.worktreeBranch = branch;
    task.updatedAt = new Date().toISOString();

    // Save to disk and index
    const found = findTaskFile(task.id, task.projectId);
    if (found) {
      const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
      fs.writeFileSync(found.filePath, md, 'utf-8');
    }
    const index = loadTasksIndex();
    const idx = index.tasks.findIndex(t => t.id === task.id);
    if (idx >= 0) {
      index.tasks[idx] = taskToMeta(task);
      saveTasksIndex(index);
    }
  } catch (e: any) {
    console.error(`[workspace] Failed to create worktree (non-fatal): ${e.message}`);
  }

  return task;
}

/**
 * Remove the git worktree for a task.
 * Called when task is completed or deleted. Non-fatal on failure.
 */
export function cleanupTaskWorktree(task: Task): void {
  if (!task.worktreePath) return;

  // Find the repo to run git worktree remove
  let repoPath: string | null = null;
  if (task.projectId) {
    const project = getProject(task.projectId);
    if (project?.gitRepo) repoPath = project.gitRepo;
  }

  try {
    if (repoPath) {
      execSync(`git worktree remove "${task.worktreePath}" --force`, {
        cwd: repoPath,
        stdio: 'pipe',
        timeout: 30000,
      });
      console.log(`[workspace] Removed worktree: ${task.worktreePath}`);
    } else if (fs.existsSync(task.worktreePath)) {
      // Fallback: just delete the directory
      fs.rmSync(task.worktreePath, { recursive: true, force: true });
      console.log(`[workspace] Deleted worktree dir (no repo ref): ${task.worktreePath}`);
    }
  } catch (e: any) {
    console.warn(`[workspace] Failed to remove worktree (non-fatal): ${e.message}`);
    // Try harder — delete directory if it exists
    try {
      if (fs.existsSync(task.worktreePath)) {
        fs.rmSync(task.worktreePath, { recursive: true, force: true });
      }
    } catch { /* give up */ }
  }

  // Optionally delete the branch too (only if it was merged or force-cleanup)
  if (repoPath && task.worktreeBranch) {
    try {
      execSync(`git branch -d "${task.worktreeBranch}"`, {
        cwd: repoPath,
        stdio: 'pipe',
        timeout: 10000,
      });
      console.log(`[workspace] Deleted branch: ${task.worktreeBranch}`);
    } catch {
      // Branch not fully merged — keep it (user can force-delete manually)
      console.log(`[workspace] Branch ${task.worktreeBranch} not deleted (not fully merged)`);
    }
  }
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
  const taskDir = taskDirPath(id, params.projectId);
  ensureDir(taskDir);
  fs.writeFileSync(path.join(taskDir, 'task.md'), md, 'utf-8');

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
    worktreePath: frontmatter.worktreePath || undefined,
    worktreeBranch: frontmatter.worktreeBranch || undefined,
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

  // Cleanup worktree when task is completed
  if (params.status === 'done' && oldStatus !== 'done' && task.worktreePath) {
    cleanupTaskWorktree(task);
    task.worktreePath = undefined;
    task.worktreeBranch = undefined;
  }

  const newProjectId = task.projectId;
  const wasArchived = oldStatus === 'done' && !!oldProjectId;
  const shouldArchive = task.status === 'done' && !!newProjectId;

  // Determine old and new folder locations
  const oldFound = findTaskFile(task.id, oldProjectId);
  const oldDir = oldFound ? path.dirname(oldFound.filePath) : taskDirPath(task.id, oldProjectId, wasArchived);
  const newDir = taskDirPath(task.id, newProjectId, shouldArchive);

  // Move entire task folder if location changed
  if (oldDir !== newDir && fs.existsSync(oldDir)) {
    ensureDir(path.dirname(newDir));
    fs.renameSync(oldDir, newDir);
  }

  // Write updated task.md
  const newPath = path.join(newDir, 'task.md');
  const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
  ensureDir(newDir);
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

  // Cleanup worktree if one exists
  if (task.worktreePath) {
    cleanupTaskWorktree(task);
  }

  // Remove entire task folder (includes task.md + any artifacts)
  const found = findTaskFile(id, task.projectId);
  if (found) {
    const taskDir = path.dirname(found.filePath);
    if (fs.existsSync(taskDir)) {
      fs.rmSync(taskDir, { recursive: true, force: true });
    }
  }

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
 * Lazily creates a git worktree if the task's project has a gitRepo.
 */
export function getTaskByConversationId(conversationId: string): Task | null {
  const meta = loadTasksIndex().tasks.find(t => t.conversationId === conversationId);
  if (!meta) return null;
  let task = getTask(meta.id);
  if (!task) return null;

  // Lazy worktree creation: if task is active and has a project with a gitRepo
  if (task.status !== 'done' && task.projectId) {
    task = ensureTaskWorktree(task);
  }

  return task;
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
    gitRepo: params.gitRepo,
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
    gitRepo: frontmatter.gitRepo || undefined,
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
  if (params.gitRepo !== undefined) project.gitRepo = params.gitRepo;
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

  // Move task folders back to standalone tasks dir
  for (const taskId of project.taskIds) {
    const found = findTaskFile(taskId, id);
    if (found) {
      const oldTaskDir = path.dirname(found.filePath);
      const newTaskDir = taskDirPath(taskId);
      if (fs.existsSync(oldTaskDir) && !fs.existsSync(newTaskDir)) {
        ensureDir(path.dirname(newTaskDir));
        fs.renameSync(oldTaskDir, newTaskDir);
      }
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
      const newTaskFile = taskFilePath(taskId);
      ensureDir(path.dirname(newTaskFile));
      fs.writeFileSync(newTaskFile, md, 'utf-8');
    }
  }

  // Remove project directory (should only contain project.md now)
  const projDir = path.join(PROJECTS_DIR, id);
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

  // Find old folder
  const oldFound = findTaskFile(taskId, oldProjectId);
  const oldDir = oldFound ? path.dirname(oldFound.filePath) : taskDirPath(taskId, oldProjectId);

  // Determine new folder — keep done tasks in archived subfolder
  const shouldArchive = task.status === 'done';
  const newDir = taskDirPath(taskId, projectId, shouldArchive);

  // Move entire task folder
  if (fs.existsSync(oldDir)) {
    ensureDir(path.dirname(newDir));
    fs.renameSync(oldDir, newDir);
  } else {
    ensureDir(newDir);
  }

  // Update task frontmatter with new projectId
  task.projectId = projectId;
  task.updatedAt = new Date().toISOString();
  const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
  fs.writeFileSync(path.join(newDir, 'task.md'), md, 'utf-8');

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

  // Find old folder
  const oldFound = findTaskFile(taskId, oldProjectId);
  const oldDir = oldFound ? path.dirname(oldFound.filePath) : taskDirPath(taskId, oldProjectId);

  // Move entire task folder to standalone tasks dir
  const newDir = taskDirPath(taskId);
  if (fs.existsSync(oldDir)) {
    ensureDir(path.dirname(newDir));
    fs.renameSync(oldDir, newDir);
  } else {
    ensureDir(newDir);
  }

  // Update task frontmatter
  task.projectId = undefined;
  task.updatedAt = new Date().toISOString();
  const md = toMarkdown(taskMetaToFrontmatter(task), task.body);
  fs.writeFileSync(path.join(newDir, 'task.md'), md, 'utf-8');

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
// Task Tab Persistence — save/load editor tabs as files in the task folder
// ---------------------------------------------------------------------------

/** Metadata stored in tabs.json inside the task folder */
interface TabManifestEntry {
  id: string;
  title: string;
  type: string;        // 'text' | 'html' | 'code' | 'pdf' | 'image' | 'notebook'
  viewMode?: string;
  fileName: string;    // relative filename within task folder (e.g. 'analysis.html')
  filePath?: string;   // original absolute filePath for binary refs (PDF, images)
  ownerTaskId?: string; // the task that owns this tab
}

interface TabManifest {
  activeTabId: string;
  tabs: TabManifestEntry[];
}

/** Sanitise a tab title into a safe filename */
function tabTitleToFileName(title: string, type: string, existingNames: Set<string>): string {
  // Map type to extension
  const extMap: Record<string, string> = {
    text: '.md', html: '.html', code: '.txt', notebook: '.ipynb',
    pdf: '.pdf', image: '.png',
  };
  const ext = extMap[type] || '.md';

  // Sanitise: lowercase, replace non-alphanum with hyphens, collapse
  let base = (title || 'untitled')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'untitled';

  let candidate = base + ext;
  let counter = 2;
  while (existingNames.has(candidate) || candidate === 'task.md' || candidate === 'tabs.json') {
    candidate = `${base}-${counter}${ext}`;
    counter++;
  }
  return candidate;
}

/**
 * Save editor tabs to the task folder on disk.
 * - Writes tabs.json manifest
 * - Writes each tab's content as a separate file
 * - Skips binary tabs (PDF, image) — only stores their filePath reference
 */
export function saveTaskTabs(
  taskId: string,
  tabs: { id: string; title: string; content: string; type: string; viewMode?: string; filePath?: string; ownerTaskId?: string }[],
  activeTabId: string,
): boolean {
  const index = loadTasksIndex();
  const meta = index.tasks.find(t => t.id === taskId);
  const found = findTaskFile(taskId, meta?.projectId);
  if (!found) return false;

  const dir = path.dirname(found.filePath);
  const manifest: TabManifest = { activeTabId, tabs: [] };
  const usedNames = new Set<string>();

  for (const tab of tabs) {
    const isBinary = tab.type === 'pdf' || tab.type === 'image';
    const fileName = tabTitleToFileName(tab.title, tab.type, usedNames);
    usedNames.add(fileName);

    manifest.tabs.push({
      id: tab.id,
      title: tab.title,
      type: tab.type,
      viewMode: tab.viewMode,
      fileName: isBinary ? '' : fileName,
      filePath: tab.filePath,  // Always preserve original filePath (needed for notebooks, etc.)
      ownerTaskId: tab.ownerTaskId || taskId,
    });

    // Write content file for non-binary tabs
    if (!isBinary && tab.content) {
      fs.writeFileSync(path.join(dir, fileName), tab.content, 'utf-8');
    }
  }

  fs.writeFileSync(path.join(dir, 'tabs.json'), JSON.stringify(manifest, null, 2), 'utf-8');
  return true;
}

/**
 * Load editor tabs from the task folder on disk.
 * Returns null if no tabs.json exists (task has no saved tabs).
 */
export function loadTaskTabs(taskId: string): {
  tabs: { id: string; title: string; content: string; type: string; viewMode?: string; filePath?: string; ownerTaskId?: string }[];
  activeTabId: string;
} | null {
  const index = loadTasksIndex();
  const meta = index.tasks.find(t => t.id === taskId);
  const found = findTaskFile(taskId, meta?.projectId);
  if (!found) return null;

  const dir = path.dirname(found.filePath);
  const manifestPath = path.join(dir, 'tabs.json');
  if (!fs.existsSync(manifestPath)) return null;

  let manifest: TabManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    return null;
  }

  const tabs: { id: string; title: string; content: string; type: string; viewMode?: string; filePath?: string; ownerTaskId?: string }[] = [];

  for (const entry of manifest.tabs) {
    const isBinary = entry.type === 'pdf' || entry.type === 'image';
    let content = '';

    if (!isBinary && entry.fileName) {
      const filePath = path.join(dir, entry.fileName);
      if (fs.existsSync(filePath)) {
        content = fs.readFileSync(filePath, 'utf-8');
      }
    }

    tabs.push({
      id: entry.id,
      title: entry.title,
      content,
      type: entry.type,
      viewMode: entry.viewMode,
      filePath: entry.filePath,  // Always restore original filePath (needed for notebooks, etc.)
      ownerTaskId: entry.ownerTaskId || taskId,
    });
  }

  return { tabs, activeTabId: manifest.activeTabId };
}




// ---------------------------------------------------------------------------
// Conversion helpers
// ---------------------------------------------------------------------------

function taskMetaToFrontmatter(meta: TaskMeta): Record<string, any> {
  const fm: Record<string, any> = {
    id: meta.id,
    title: meta.title,
    status: meta.status,
    conversationId: meta.conversationId,
    projectId: meta.projectId,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
  if (meta.worktreePath) fm.worktreePath = meta.worktreePath;
  if (meta.worktreeBranch) fm.worktreeBranch = meta.worktreeBranch;
  return fm;
}

function taskToMeta(task: Task): TaskMeta {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    conversationId: task.conversationId,
    projectId: task.projectId,
    worktreePath: task.worktreePath,
    worktreeBranch: task.worktreeBranch,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function projectMetaToFrontmatter(meta: ProjectMeta): Record<string, any> {
  const fm: Record<string, any> = {
    id: meta.id,
    title: meta.title,
    status: meta.status,
    conversationId: meta.conversationId,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
  if (meta.gitRepo) fm.gitRepo = meta.gitRepo;
  return fm;
}

function projectToMeta(project: Project): ProjectMeta {
  return {
    id: project.id,
    title: project.title,
    status: project.status,
    conversationId: project.conversationId,
    gitRepo: project.gitRepo,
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
