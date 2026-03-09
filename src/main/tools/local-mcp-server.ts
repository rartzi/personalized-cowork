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
}
