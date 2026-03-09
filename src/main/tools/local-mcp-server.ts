import { BrowserWindow, ipcMain } from 'electron';
import * as fs from 'fs/promises';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Local MCP Server
 *
 * Provides filesystem, CLI, and editor tools through the MCP protocol.
 * Runs in-process within the Electron main process.
 */
export class LocalMcpServer {
  private sessionId: string;
  private mainWindow: BrowserWindow | null = null;

  constructor() {
    this.sessionId = `local-${Date.now()}`;
  }

  setMainWindow(window: BrowserWindow) {
    this.mainWindow = window;
  }

  /**
   * Initialize session (MCP protocol requirement)
   */
  async initialize(): Promise<{ sessionId: string }> {
    return { sessionId: this.sessionId };
  }

  /**
   * List available tools (MCP protocol: tools/list)
   */
  async listTools(): Promise<any[]> {
    return [
      {
        name: 'read_file',
        description: 'Read contents of a local file. Returns the file content as text.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Absolute or relative file path to read',
            },
          },
          required: ['path'],
        },
      },
      {
        name: 'write_file',
        description: 'Write content to a local file. Creates the file if it doesn\'t exist.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Absolute or relative file path to write',
            },
            content: {
              type: 'string',
              description: 'Content to write to the file',
            },
          },
          required: ['path', 'content'],
        },
      },
      {
        name: 'list_directory',
        description: 'List files and directories in a given path',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Directory path to list (defaults to current directory)',
            },
          },
          required: [],
        },
      },
      {
        name: 'execute_command',
        description: 'Execute a shell command and return the output. Use with caution.',
        inputSchema: {
          type: 'object',
          properties: {
            command: {
              type: 'string',
              description: 'Shell command to execute',
            },
            cwd: {
              type: 'string',
              description: 'Working directory for command execution (optional)',
            },
          },
          required: ['command'],
        },
      },
      {
        name: 'get_file_info',
        description: 'Get metadata about a file or directory (size, modified date, etc.)',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'File or directory path',
            },
          },
          required: ['path'],
        },
      },
      {
        name: 'set_editor_content',
        description: 'Set the content and title of the artifact editor. Opens the editor if not already visible.',
        inputSchema: {
          type: 'object',
          properties: {
            content: {
              type: 'string',
              description: 'Content to display in the editor',
            },
            title: {
              type: 'string',
              description: 'Title for the editor document (optional)',
            },
          },
          required: ['content'],
        },
      },
      {
        name: 'get_editor_content',
        description: 'Get the current content and title from the artifact editor.',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        name: 'append_editor_content',
        description: 'Append content to the existing editor content.',
        inputSchema: {
          type: 'object',
          properties: {
            content: {
              type: 'string',
              description: 'Content to append to the editor',
            },
          },
          required: ['content'],
        },
      },
      {
        name: 'save_editor_to_file',
        description: 'Save the current editor content to a file. Takes the content directly from the editor without passing it as an argument. Creates directories as needed.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'File path where to save the editor content',
            },
          },
          required: ['path'],
        },
      },
      // Git operations
      {
        name: 'git_status',
        description: 'Get the current git repository status, including staged, unstaged, and untracked files.',
        inputSchema: {
          type: 'object',
          properties: {
            cwd: {
              type: 'string',
              description: 'Working directory (defaults to current directory)',
            },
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
            path: {
              type: 'string',
              description: 'Specific file or directory to diff (optional)',
            },
            staged: {
              type: 'boolean',
              description: 'Show staged changes (--cached)',
            },
            cwd: {
              type: 'string',
              description: 'Working directory (defaults to current directory)',
            },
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
            paths: {
              type: 'array',
              items: { type: 'string' },
              description: 'File paths or patterns to add',
            },
            cwd: {
              type: 'string',
              description: 'Working directory (defaults to current directory)',
            },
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
            message: {
              type: 'string',
              description: 'Commit message',
            },
            cwd: {
              type: 'string',
              description: 'Working directory (defaults to current directory)',
            },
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
            maxCount: {
              type: 'number',
              description: 'Maximum number of commits to show (default: 10)',
            },
            oneline: {
              type: 'boolean',
              description: 'Show compact one-line format',
            },
            cwd: {
              type: 'string',
              description: 'Working directory (defaults to current directory)',
            },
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
            action: {
              type: 'string',
              enum: ['list', 'create', 'delete'],
              description: 'Action to perform (default: list)',
            },
            name: {
              type: 'string',
              description: 'Branch name (required for create/delete)',
            },
            cwd: {
              type: 'string',
              description: 'Working directory (defaults to current directory)',
            },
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
            target: {
              type: 'string',
              description: 'Branch name or file path to checkout',
            },
            createBranch: {
              type: 'boolean',
              description: 'Create new branch (-b flag)',
            },
            cwd: {
              type: 'string',
              description: 'Working directory (defaults to current directory)',
            },
          },
          required: ['target'],
        },
      },
      // Code editing operations
      {
        name: 'search_in_file',
        description: 'Search for a pattern in a file and return matching lines with line numbers.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'File path to search in',
            },
            pattern: {
              type: 'string',
              description: 'Search pattern (regex supported)',
            },
            caseSensitive: {
              type: 'boolean',
              description: 'Case sensitive search (default: false)',
            },
          },
          required: ['path', 'pattern'],
        },
      },
      {
        name: 'replace_in_file',
        description: 'Find and replace text in a file. Supports regex patterns.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'File path to modify',
            },
            search: {
              type: 'string',
              description: 'Text or pattern to search for',
            },
            replace: {
              type: 'string',
              description: 'Replacement text',
            },
            regex: {
              type: 'boolean',
              description: 'Treat search as regex (default: false)',
            },
            all: {
              type: 'boolean',
              description: 'Replace all occurrences (default: true)',
            },
          },
          required: ['path', 'search', 'replace'],
        },
      },
      {
        name: 'insert_at_line',
        description: 'Insert content at a specific line number in a file.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'File path to modify',
            },
            line: {
              type: 'number',
              description: 'Line number to insert at (1-based)',
            },
            content: {
              type: 'string',
              description: 'Content to insert',
            },
          },
          required: ['path', 'line', 'content'],
        },
      },
      {
        name: 'delete_lines',
        description: 'Delete lines from a file by line number range.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'File path to modify',
            },
            startLine: {
              type: 'number',
              description: 'Starting line number (1-based, inclusive)',
            },
            endLine: {
              type: 'number',
              description: 'Ending line number (1-based, inclusive)',
            },
          },
          required: ['path', 'startLine', 'endLine'],
        },
      },
    ];
  }

  /**
   * Call a tool (MCP protocol: tools/call)
   */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<any> {
    console.log(`[LocalMCP] Calling tool: ${toolName}`, args);

    switch (toolName) {
      case 'read_file':
        return this.readFile(args.path as string);
      case 'write_file':
        return this.writeFile(args.path as string, args.content as string);
      case 'list_directory':
        return this.listDirectory(args.path as string);
      case 'execute_command':
        return this.executeCommand(args.command as string, args.cwd as string | undefined);
      case 'get_file_info':
        return this.getFileInfo(args.path as string);
      case 'set_editor_content':
        return this.setEditorContent(args.content as string, args.title as string | undefined);
      case 'get_editor_content':
        return this.getEditorContent();
      case 'append_editor_content':
        return this.appendEditorContent(args.content as string);
      case 'save_editor_to_file':
        return this.saveEditorToFile(args.path as string);
      // Git operations
      case 'git_status':
        return this.gitStatus(args.cwd as string | undefined);
      case 'git_diff':
        return this.gitDiff(args.path as string | undefined, args.staged as boolean | undefined, args.cwd as string | undefined);
      case 'git_add':
        return this.gitAdd(args.paths as string[], args.cwd as string | undefined);
      case 'git_commit':
        return this.gitCommit(args.message as string, args.cwd as string | undefined);
      case 'git_log':
        return this.gitLog(args.maxCount as number | undefined, args.oneline as boolean | undefined, args.cwd as string | undefined);
      case 'git_branch':
        return this.gitBranch(args.action as string | undefined, args.name as string | undefined, args.cwd as string | undefined);
      case 'git_checkout':
        return this.gitCheckout(args.target as string, args.createBranch as boolean | undefined, args.cwd as string | undefined);
      // Code editing operations
      case 'search_in_file':
        return this.searchInFile(args.path as string, args.pattern as string, args.caseSensitive as boolean | undefined);
      case 'replace_in_file':
        return this.replaceInFile(args.path as string, args.search as string, args.replace as string, args.regex as boolean | undefined, args.all as boolean | undefined);
      case 'insert_at_line':
        return this.insertAtLine(args.path as string, args.line as number, args.content as string);
      case 'delete_lines':
        return this.deleteLines(args.path as string, args.startLine as number, args.endLine as number);
      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }

  // Tool implementations
  private async readFile(filePath: string): Promise<string> {
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      return content;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to read file: ${message}`);
    }
  }

  private async writeFile(filePath: string, content: string): Promise<string> {
    try {
      const dir = path.dirname(filePath);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(filePath, content, 'utf-8');
      return `Successfully wrote ${content.length} characters to ${filePath}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to write file: ${message}`);
    }
  }

  private async listDirectory(dirPath: string = '.'): Promise<any> {
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      const items = entries.map(entry => ({
        name: entry.name,
        type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
        path: path.join(dirPath, entry.name),
      }));
      return {
        path: path.resolve(dirPath),
        items,
        count: items.length,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to list directory: ${message}`);
    }
  }

  private async executeCommand(command: string, cwd?: string): Promise<any> {
    try {
      const options = cwd ? { cwd } : {};
      const { stdout, stderr } = await execAsync(command, options);
      return {
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        command,
        success: true,
      };
    } catch (error: any) {
      return {
        stdout: error.stdout?.trim() || '',
        stderr: error.stderr?.trim() || error.message,
        command,
        success: false,
        exitCode: error.code,
      };
    }
  }

  private async getFileInfo(filePath: string): Promise<any> {
    try {
      const stats = await fs.stat(filePath);
      return {
        path: path.resolve(filePath),
        size: stats.size,
        type: stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : 'other',
        created: stats.birthtime.toISOString(),
        modified: stats.mtime.toISOString(),
        accessed: stats.atime.toISOString(),
        permissions: stats.mode.toString(8).slice(-3),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to get file info: ${message}`);
    }
  }

  private async setEditorContent(content: string, title?: string): Promise<string> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }
    this.mainWindow.webContents.send('editor-set-content', {
      content,
      title: title || 'Untitled',
    });
    return `Editor content set (${content.length} characters)${title ? ` with title "${title}"` : ''}`;
  }

  private async getEditorContent(): Promise<any> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }

    const window = this.mainWindow;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ipcMain.removeHandler('editor-content-response');
        reject(new Error('Timeout waiting for editor content'));
      }, 5000);

      ipcMain.once('editor-content-response', (_event, data: { content: string; title: string }) => {
        clearTimeout(timeout);
        const maxContentLength = 3000;
        let content = data.content;
        const truncated = content.length > maxContentLength;
        if (truncated) {
          content = content.substring(0, maxContentLength);
        }
        const response = {
          title: data.title,
          contentLength: data.content.length,
          content: content,
          truncated: truncated
        };
        resolve(response);
      });

      window.webContents.send('editor-get-content');
    });
  }

  private async appendEditorContent(content: string): Promise<string> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }
    this.mainWindow.webContents.send('editor-append-content', { content });
    return `Appended ${content.length} characters to editor`;
  }

  private async saveEditorToFile(filePath: string): Promise<string> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }

    const window = this.mainWindow;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ipcMain.removeHandler('editor-content-response');
        reject(new Error('Timeout waiting for editor content'));
      }, 5000);

      ipcMain.once('editor-content-response', async (_event, data: { content: string; title: string }) => {
        clearTimeout(timeout);
        try {
          const dir = path.dirname(filePath);
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(filePath, data.content, 'utf-8');
          const resolvedPath = path.resolve(filePath);
          resolve(`Successfully saved editor content to ${resolvedPath}\nTitle: ${data.title}\nSize: ${data.content.length} characters`);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          reject(new Error(`Failed to save file: ${message}`));
        }
      });

      window.webContents.send('editor-get-content');
    });
  }

  // Git operations
  private async gitStatus(cwd?: string): Promise<any> {
    try {
      const options = cwd ? { cwd } : {};
      const { stdout, stderr } = await execAsync('git status --porcelain', options);

      // Parse porcelain output
      const lines = stdout.trim().split('\n').filter(line => line);
      const files = lines.map(line => {
        const status = line.substring(0, 2);
        const filePath = line.substring(3);
        return { status, path: filePath };
      });

      return {
        files,
        summary: stdout.trim() || 'Working tree clean',
        clean: files.length === 0,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Git status failed: ${message}`);
    }
  }

  private async gitDiff(filePath?: string, staged?: boolean, cwd?: string): Promise<string> {
    try {
      const options = cwd ? { cwd } : {};
      let command = 'git diff';

      if (staged) {
        command += ' --cached';
      }

      if (filePath) {
        command += ` -- ${filePath}`;
      }

      const { stdout } = await execAsync(command, options);
      return stdout || 'No changes';
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Git diff failed: ${message}`);
    }
  }

  private async gitAdd(paths: string[], cwd?: string): Promise<string> {
    try {
      const options = cwd ? { cwd } : {};
      const pathsStr = paths.map(p => `"${p}"`).join(' ');
      const { stdout, stderr } = await execAsync(`git add ${pathsStr}`, options);

      return `Successfully staged ${paths.length} file(s):\n${paths.join('\n')}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Git add failed: ${message}`);
    }
  }

  private async gitCommit(message: string, cwd?: string): Promise<string> {
    try {
      const options = cwd ? { cwd } : {};
      // Escape message for shell
      const escapedMessage = message.replace(/"/g, '\\"');
      const { stdout, stderr } = await execAsync(`git commit -m "${escapedMessage}"`, options);

      return stdout + (stderr ? `\n${stderr}` : '');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Git commit failed: ${message}`);
    }
  }

  private async gitLog(maxCount?: number, oneline?: boolean, cwd?: string): Promise<string> {
    try {
      const options = cwd ? { cwd } : {};
      const limit = maxCount || 10;
      let command = `git log -n ${limit}`;

      if (oneline) {
        command += ' --oneline';
      }

      const { stdout } = await execAsync(command, options);
      return stdout;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Git log failed: ${message}`);
    }
  }

  private async gitBranch(action?: string, name?: string, cwd?: string): Promise<any> {
    try {
      const options = cwd ? { cwd } : {};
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
          if (!name) {
            throw new Error('Branch name required for create action');
          }
          const { stdout, stderr } = await execAsync(`git branch ${name}`, options);
          return { message: `Branch '${name}' created`, output: stdout + stderr };
        }

        case 'delete': {
          if (!name) {
            throw new Error('Branch name required for delete action');
          }
          const { stdout, stderr } = await execAsync(`git branch -d ${name}`, options);
          return { message: `Branch '${name}' deleted`, output: stdout + stderr };
        }

        default:
          throw new Error(`Unknown action: ${act}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Git branch failed: ${message}`);
    }
  }

  private async gitCheckout(target: string, createBranch?: boolean, cwd?: string): Promise<string> {
    try {
      const options = cwd ? { cwd } : {};
      let command = 'git checkout';

      if (createBranch) {
        command += ' -b';
      }

      command += ` ${target}`;

      const { stdout, stderr } = await execAsync(command, options);
      return stdout + (stderr ? `\n${stderr}` : '');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Git checkout failed: ${message}`);
    }
  }

  // Code editing operations
  private async searchInFile(filePath: string, pattern: string, caseSensitive?: boolean): Promise<any> {
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const lines = content.split('\n');

      const flags = caseSensitive ? 'g' : 'gi';
      const regex = new RegExp(pattern, flags);

      const matches: Array<{ line: number; content: string; matches: string[] }> = [];

      lines.forEach((line, index) => {
        const lineMatches = line.match(regex);
        if (lineMatches) {
          matches.push({
            line: index + 1,
            content: line,
            matches: lineMatches,
          });
        }
      });

      return {
        path: path.resolve(filePath),
        pattern,
        totalMatches: matches.length,
        matches,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Search in file failed: ${message}`);
    }
  }

  private async replaceInFile(
    filePath: string,
    search: string,
    replace: string,
    regex?: boolean,
    all?: boolean
  ): Promise<any> {
    try {
      const content = await fs.readFile(filePath, 'utf-8');

      let newContent: string;
      let count = 0;

      if (regex) {
        const flags = (all === false) ? '' : 'g';
        const re = new RegExp(search, flags);
        const matches = content.match(re);
        count = matches ? matches.length : 0;
        newContent = content.replace(re, replace);
      } else {
        if (all === false) {
          // Replace only first occurrence
          const index = content.indexOf(search);
          if (index !== -1) {
            newContent = content.substring(0, index) + replace + content.substring(index + search.length);
            count = 1;
          } else {
            newContent = content;
          }
        } else {
          // Replace all occurrences
          const parts = content.split(search);
          count = parts.length - 1;
          newContent = parts.join(replace);
        }
      }

      await fs.writeFile(filePath, newContent, 'utf-8');

      return {
        path: path.resolve(filePath),
        replacements: count,
        message: `Replaced ${count} occurrence(s)`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Replace in file failed: ${message}`);
    }
  }

  private async insertAtLine(filePath: string, lineNumber: number, content: string): Promise<string> {
    try {
      const fileContent = await fs.readFile(filePath, 'utf-8');
      const lines = fileContent.split('\n');

      if (lineNumber < 1 || lineNumber > lines.length + 1) {
        throw new Error(`Line number ${lineNumber} is out of range (1-${lines.length + 1})`);
      }

      // Insert at line (1-based index)
      lines.splice(lineNumber - 1, 0, content);

      const newContent = lines.join('\n');
      await fs.writeFile(filePath, newContent, 'utf-8');

      return `Successfully inserted content at line ${lineNumber} in ${path.resolve(filePath)}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Insert at line failed: ${message}`);
    }
  }

  private async deleteLines(filePath: string, startLine: number, endLine: number): Promise<string> {
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const lines = content.split('\n');

      if (startLine < 1 || endLine > lines.length || startLine > endLine) {
        throw new Error(`Invalid line range: ${startLine}-${endLine} (file has ${lines.length} lines)`);
      }

      // Delete lines (1-based, inclusive)
      const deleteCount = endLine - startLine + 1;
      lines.splice(startLine - 1, deleteCount);

      const newContent = lines.join('\n');
      await fs.writeFile(filePath, newContent, 'utf-8');

      return `Successfully deleted lines ${startLine}-${endLine} (${deleteCount} lines) from ${path.resolve(filePath)}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Delete lines failed: ${message}`);
    }
  }
}
