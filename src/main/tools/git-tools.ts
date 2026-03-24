/**
 * Git Tools — extracted from local-mcp-server.ts
 *
 * Provides git operations: status, diff, add, commit, log, branch, checkout, worktree.
 * All functions are standalone (not class methods) for easy import.
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs';

const execRaw = promisify(exec);

/** Shell candidates — fallback order when default shell is unavailable */
const SHELL_CANDIDATES = ['/bin/zsh', '/bin/bash', '/bin/sh'];

/** Full PATH for macOS Electron (Finder launches with minimal PATH) */
const FULL_PATH = [
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  process.env.PATH || '',
].join(':');

/**
 * Resilient exec wrapper — retries with fallback shells on ENOENT.
 */
async function execAsync(
  command: string,
  options: Record<string, unknown> = {}
): Promise<{ stdout: string; stderr: string }> {
  const opts = { ...options, env: { ...process.env, ...(options.env as Record<string, string> || {}), PATH: FULL_PATH } };

  try {
    return await execRaw(command, { ...opts, shell: '/bin/sh' });
  } catch (err: any) {
    if (err?.code !== 'ENOENT' && err?.message?.includes?.('ENOENT') !== true) {
      throw err;
    }
  }

  for (const shell of SHELL_CANDIDATES) {
    try {
      return await execRaw(command, { ...opts, shell });
    } catch (err: any) {
      if (err?.code !== 'ENOENT' && err?.message?.includes?.('ENOENT') !== true) {
        throw err;
      }
    }
  }

  throw new Error(
    `Shell not available (tried ${SHELL_CANDIDATES.join(', ')}). ` +
    `This usually happens after macOS sleep. Try restarting the app.`
  );
}

/** Expand ~ to home directory and resolve relative paths */
function resolvePath(filePath: string): string {
  if (filePath.startsWith('~')) {
    return path.resolve(filePath.replace(/^~/, process.env.HOME || ''));
  }
  return path.resolve(filePath);
}

/** Build exec options with resolved cwd */
function shellOptions(cwd?: string): Record<string, unknown> {
  const opts: Record<string, unknown> = {};
  if (cwd) opts.cwd = resolvePath(cwd);
  return opts;
}

// ── Tool Definitions (MCP schemas) ──────────────────────────────────────

export const GIT_TOOL_DEFINITIONS = [
  {
    name: 'git_status',
    description: 'Get the current git repository status, including staged, unstaged, and untracked files.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Working directory (defaults to current directory)' },
      },
      required: [],
    },
  },
  {
    name: 'git_diff',
    description: 'Show changes between commits, commit and working tree, etc. Returns the diff output.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Specific file or directory to diff (optional)' },
        staged: { type: 'boolean', description: 'Show staged changes (--cached)' },
        cwd: { type: 'string', description: 'Working directory (defaults to current directory)' },
      },
      required: [],
    },
  },
  {
    name: 'git_add',
    description: 'Stage files for commit. Can add specific files or patterns.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'File paths or patterns to add' },
        cwd: { type: 'string', description: 'Working directory (defaults to current directory)' },
      },
      required: ['paths'],
    },
  },
  {
    name: 'git_commit',
    description: 'Create a git commit with a message. Files must be staged first.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Commit message' },
        cwd: { type: 'string', description: 'Working directory (defaults to current directory)' },
      },
      required: ['message'],
    },
  },
  {
    name: 'git_log',
    description: 'Show commit logs. Returns recent commit history.',
    inputSchema: {
      type: 'object',
      properties: {
        maxCount: { type: 'number', description: 'Maximum number of commits to show (default: 10)' },
        oneline: { type: 'boolean', description: 'Show compact one-line format' },
        cwd: { type: 'string', description: 'Working directory (defaults to current directory)' },
      },
      required: [],
    },
  },
  {
    name: 'git_branch',
    description: 'List, create, or delete branches.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'delete'], description: 'Action to perform (default: list)' },
        name: { type: 'string', description: 'Branch name (required for create/delete)' },
        cwd: { type: 'string', description: 'Working directory (defaults to current directory)' },
      },
      required: [],
    },
  },
  {
    name: 'git_checkout',
    description: 'Switch branches or restore files.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Branch name or file path to checkout' },
        createBranch: { type: 'boolean', description: 'Create new branch (-b flag)' },
        cwd: { type: 'string', description: 'Working directory (defaults to current directory)' },
      },
      required: ['target'],
    },
  },
  {
    name: 'git_worktree',
    description: 'Manage git worktrees for parallel branch development. Worktrees allow multiple branches checked out simultaneously in separate directories, sharing the same repo. Essential for multi-agent concurrent work.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'list', 'remove'],
          description: 'Action: add (create worktree), list (show all), remove (delete worktree)',
        },
        path: {
          type: 'string',
          description: 'Directory path for the new worktree (required for add/remove). Convention: <repo>--<branch-name> as sibling directory.',
        },
        branch: {
          type: 'string',
          description: 'Branch to checkout in the worktree (for add). Creates branch if it does not exist.',
        },
        force: {
          type: 'boolean',
          description: 'Force removal even if worktree has modifications (for remove)',
        },
        setupNodeModules: {
          type: 'boolean',
          description: 'For add: symlink node_modules from primary worktree into the new one (default: true). Saves ~1GB disk and avoids npm install.',
        },
        cwd: {
          type: 'string',
          description: 'Working directory — must be inside an existing git repo',
        },
      },
      required: ['action'],
    },
  },
];

// ── Tool Implementations ────────────────────────────────────────────────

export async function gitStatus(cwd?: string): Promise<any> {
  try {
    const options = shellOptions(cwd);
    const { stdout } = await execAsync('git status --porcelain', options);

    const lines = stdout.trim().split('\n').filter(line => line);
    const files = lines.map(line => ({
      status: line.substring(0, 2),
      path: line.substring(3),
    }));

    return {
      files,
      summary: stdout.trim() || 'Working tree clean',
      clean: files.length === 0,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git status failed: ${msg}`);
  }
}

export async function gitDiff(filePath?: string, staged?: boolean, cwd?: string): Promise<string> {
  try {
    const options = shellOptions(cwd);
    let command = 'git diff';
    if (staged) command += ' --cached';
    if (filePath) command += ` -- ${filePath}`;

    const { stdout } = await execAsync(command, options);
    return stdout || 'No changes';
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git diff failed: ${msg}`);
  }
}

export async function gitAdd(paths: string[], cwd?: string): Promise<string> {
  try {
    const options = shellOptions(cwd);
    const pathsStr = paths.map(p => `"${p}"`).join(' ');
    await execAsync(`git add ${pathsStr}`, options);
    return `Successfully staged ${paths.length} file(s):\n${paths.join('\n')}`;
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git add failed: ${msg}`);
  }
}

export async function gitCommit(message: string, cwd?: string): Promise<string> {
  try {
    const options = shellOptions(cwd);
    const escapedMessage = message.replace(/"/g, '\\"');
    const { stdout, stderr } = await execAsync(`git commit -m "${escapedMessage}"`, options);
    return stdout + (stderr ? `\n${stderr}` : '');
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git commit failed: ${msg}`);
  }
}

export async function gitLog(maxCount?: number, oneline?: boolean, cwd?: string): Promise<string> {
  try {
    const options = shellOptions(cwd);
    const limit = maxCount || 10;
    let command = `git log -n ${limit}`;
    if (oneline) command += ' --oneline';

    const { stdout } = await execAsync(command, options);
    return stdout;
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git log failed: ${msg}`);
  }
}

export async function gitBranch(action?: string, name?: string, cwd?: string): Promise<any> {
  try {
    const options = shellOptions(cwd);
    const act = action || 'list';

    switch (act) {
      case 'list': {
        const { stdout } = await execAsync('git branch -a', options);
        const branches = stdout.split('\n')
          .filter(line => line.trim())
          .map(line => ({
            name: line.replace(/^\*?\s+/, ''),
            current: line.startsWith('*'),
          }));
        return { branches };
      }
      case 'create': {
        if (!name) throw new Error('Branch name required for create action');
        const { stdout, stderr } = await execAsync(`git branch ${name}`, options);
        return { message: `Branch '${name}' created`, output: stdout + stderr };
      }
      case 'delete': {
        if (!name) throw new Error('Branch name required for delete action');
        const { stdout, stderr } = await execAsync(`git branch -d ${name}`, options);
        return { message: `Branch '${name}' deleted`, output: stdout + stderr };
      }
      default:
        throw new Error(`Unknown action: ${act}`);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git branch failed: ${msg}`);
  }
}

export async function gitCheckout(target: string, createBranch?: boolean, cwd?: string): Promise<string> {
  try {
    const options = shellOptions(cwd);
    let command = 'git checkout';
    if (createBranch) command += ' -b';
    command += ` ${target}`;

    const { stdout, stderr } = await execAsync(command, options);
    return stdout + (stderr ? `\n${stderr}` : '');
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git checkout failed: ${msg}`);
  }
}

export async function gitWorktree(
  action: string,
  worktreePath?: string,
  branch?: string,
  force?: boolean,
  setupNodeModules?: boolean,
  cwd?: string
): Promise<any> {
  try {
    const options = shellOptions(cwd);

    switch (action) {
      case 'list': {
        const { stdout } = await execAsync('git worktree list --porcelain', options);
        const worktrees = parseWorktreeList(stdout);
        return { worktrees };
      }

      case 'add': {
        if (!worktreePath) throw new Error('Path is required for worktree add');
        const resolvedPath = resolvePath(worktreePath);
        let command = `git worktree add "${resolvedPath}"`;

        if (branch) {
          // Check if branch exists
          const { stdout: branchList } = await execAsync('git branch --list', options);
          const branchExists = branchList.split('\n')
            .map(b => b.replace(/^\*?\s+/, '').trim())
            .includes(branch);

          if (branchExists) {
            command += ` ${branch}`;
          } else {
            command += ` -b ${branch}`;
          }
        }

        const { stdout, stderr } = await execAsync(command, options);

        // Auto-symlink node_modules from the primary worktree (opt-out with setupNodeModules: false)
        const symlinked = await symlinkNodeModules(resolvedPath, options, setupNodeModules);

        return {
          message: `Worktree created at ${resolvedPath}` + (branch ? ` on branch '${branch}'` : ''),
          path: resolvedPath,
          branch: branch || undefined,
          nodeModulesSymlinked: symlinked,
          output: (stdout + stderr).trim(),
        };
      }

      case 'remove': {
        if (!worktreePath) throw new Error('Path is required for worktree remove');
        const resolvedPath = resolvePath(worktreePath);
        let command = `git worktree remove "${resolvedPath}"`;
        if (force) command += ' --force';

        const { stdout, stderr } = await execAsync(command, options);
        return {
          message: `Worktree removed: ${resolvedPath}`,
          output: (stdout + stderr).trim(),
        };
      }

      default:
        throw new Error(`Unknown worktree action: ${action}. Use 'add', 'list', or 'remove'.`);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Git worktree failed: ${msg}`);
  }
}

// ── Dispatch Handler ────────────────────────────────────────────────────

/**
 * Handle a git tool call by name. Returns the tool result.
 * Throws if tool name is not a git tool.
 */
export async function handleGitTool(name: string, args: Record<string, any>): Promise<any> {
  switch (name) {
    case 'git_status':
      return gitStatus(args.cwd);
    case 'git_diff':
      return gitDiff(args.path, args.staged, args.cwd);
    case 'git_add':
      return gitAdd(args.paths, args.cwd);
    case 'git_commit':
      return gitCommit(args.message, args.cwd);
    case 'git_log':
      return gitLog(args.maxCount, args.oneline, args.cwd);
    case 'git_branch':
      return gitBranch(args.action, args.name, args.cwd);
    case 'git_checkout':
      return gitCheckout(args.target, args.createBranch, args.cwd);
    case 'git_worktree':
      return gitWorktree(args.action, args.path, args.branch, args.force, args.setupNodeModules, args.cwd);
    default:
      throw new Error(`Unknown git tool: ${name}`);
  }
}

/**
 * Check if a tool name is a git tool.
 */
export function isGitTool(name: string): boolean {
  return name.startsWith('git_');
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * After creating a worktree, symlink node_modules from the primary worktree.
 * This avoids a 1GB+ `npm install` per worktree while keeping builds functional.
 *
 * Strategy:
 * 1. Find the primary worktree (the one that owns .git as a directory, not a file)
 * 2. Check if it has node_modules/
 * 3. Symlink it into the new worktree (only if the new worktree has package.json)
 *
 * Returns true if symlink was created, false otherwise.
 */
async function symlinkNodeModules(
  worktreePath: string,
  execOptions: Record<string, unknown>,
  enabled?: boolean
): Promise<boolean> {
  // Opt-out: explicitly disabled
  if (enabled === false) return false;

  try {
    // Only symlink if the new worktree has a package.json (it's a Node project)
    const worktreePackageJson = path.join(worktreePath, 'package.json');
    if (!fs.existsSync(worktreePackageJson)) return false;

    // Find primary worktree path (first worktree where .git is a directory)
    const { stdout } = await execAsync('git worktree list --porcelain', execOptions);
    const primaryPath = findPrimaryWorktree(stdout);
    if (!primaryPath) return false;

    const sourceNodeModules = path.join(primaryPath, 'node_modules');
    const targetNodeModules = path.join(worktreePath, 'node_modules');

    // Source must exist and target must not
    if (!fs.existsSync(sourceNodeModules)) return false;
    if (fs.existsSync(targetNodeModules)) return false;

    // Create symlink (relative path for portability)
    const relativePath = path.relative(worktreePath, sourceNodeModules);
    fs.symlinkSync(relativePath, targetNodeModules);
    return true;
  } catch {
    // Non-fatal — worktree was created successfully, just no symlink
    return false;
  }
}

/**
 * Find the primary worktree path from `git worktree list --porcelain` output.
 * The primary worktree is the first one listed (it has the real .git directory).
 */
function findPrimaryWorktree(porcelainOutput: string): string | null {
  const firstBlock = porcelainOutput.trim().split('\n\n')[0];
  if (!firstBlock) return null;

  for (const line of firstBlock.split('\n')) {
    if (line.startsWith('worktree ')) {
      return line.substring('worktree '.length);
    }
  }
  return null;
}

interface WorktreeInfo {
  path: string;
  head: string;
  branch: string;
  bare: boolean;
}

/**
 * Parse `git worktree list --porcelain` output into structured data.
 */
function parseWorktreeList(output: string): WorktreeInfo[] {
  const worktrees: WorktreeInfo[] = [];
  const blocks = output.trim().split('\n\n');

  for (const block of blocks) {
    if (!block.trim()) continue;

    const lines = block.trim().split('\n');
    const info: WorktreeInfo = { path: '', head: '', branch: '', bare: false };

    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        info.path = line.substring('worktree '.length);
      } else if (line.startsWith('HEAD ')) {
        info.head = line.substring('HEAD '.length);
      } else if (line.startsWith('branch ')) {
        info.branch = line.substring('branch '.length).replace('refs/heads/', '');
      } else if (line === 'bare') {
        info.bare = true;
      }
    }

    if (info.path) worktrees.push(info);
  }

  return worktrees;
}
