import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { exec } from 'child_process';
import { promisify } from 'util';
import { BrowserWindow, ipcMain } from 'electron';
import { McpTool } from '../../shared/tool-types';

const execAsync = promisify(exec);

/** Expand leading ~ to the user's home directory */
function expandTilde(filePath: string): string {
  if (filePath.startsWith('~/') || filePath === '~') {
    return path.join(os.homedir(), filePath.slice(1));
  }
  return filePath;
}

/**
 * Local tool executor for filesystem and CLI operations.
 * These tools run directly in the Electron main process without MCP.
 */
export class LocalToolExecutor {
  private static mainWindow: BrowserWindow | null = null;

  /**
   * Set the main window reference for editor operations
   */
  static setMainWindow(window: BrowserWindow) {
    this.mainWindow = window;
  }
  /**
   * Get available local tools
   */
  static getLocalTools(): McpTool[] {
    return [
      {
        name: 'read_file',
        description: 'Read contents of a local file. Returns the file content as text.',
        input_schema: {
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
        input_schema: {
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
        input_schema: {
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
        input_schema: {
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
        input_schema: {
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
        input_schema: {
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
            tabIndex: {
              type: 'number',
              description: 'Target a specific tab by index (0-based). If provided, updates that tab instead of creating a new one. Use get_editor_content to see available tabs and their indices.',
            },
            filePath: {
              type: 'string',
              description: 'File path for file-backed tabs (PDFs, images, code files). The editor auto-detects the type and renders accordingly.',
            },
          },
          required: ['content'],
        },
      },
      {
        name: 'get_editor_content',
        description: 'Get the current content and title from the artifact editor. Returns active tab content plus a list of all tabs with their indices.',
        input_schema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        name: 'append_editor_content',
        description: 'Append content to the existing editor content.',
        input_schema: {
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
        input_schema: {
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
      {
        name: 'open_file_in_editor',
        description: 'Open a file in the editor panel. Supports PDF, images (PNG, JPG, GIF, SVG, WebP), HTML files, and text/code files. PDFs and images are displayed as previews; text files are editable.',
        input_schema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Absolute path to the file to open',
            },
            title: {
              type: 'string',
              description: 'Optional title for the editor tab (defaults to filename)',
            },
          },
          required: ['path'],
        },
      },
    ];
  }

  /**
   * Execute a local tool
   */
  static async executeTool(toolName: string, args: Record<string, unknown>): Promise<any> {
    console.log(`Executing local tool: ${toolName}`, args);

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
        return this.setEditorContent(args.content as string, args.title as string | undefined, args.tabIndex as number | undefined, undefined, args.filePath as string | undefined);

      case 'get_editor_content':
        return this.getEditorContent();

      case 'append_editor_content':
        return this.appendEditorContent(args.content as string);

      case 'save_editor_to_file':
        return this.saveEditorToFile(args.path as string);

      case 'open_file_in_editor':
        return this.openFileInEditor(args.path as string, args.title as string | undefined);

      default:
        throw new Error(`Unknown local tool: ${toolName}`);
    }
  }

  /**
   * Read file contents
   */
  private static async readFile(filePath: string): Promise<string> {
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      return content;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to read file: ${message}`);
    }
  }

  /**
   * Write file contents
   */
  private static async writeFile(filePath: string, content: string): Promise<string> {
    try {
      // Ensure directory exists
      const dir = path.dirname(filePath);
      await fs.mkdir(dir, { recursive: true });

      await fs.writeFile(filePath, content, 'utf-8');
      return `Successfully wrote ${content.length} characters to ${filePath}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to write file: ${message}`);
    }
  }

  /**
   * List directory contents
   */
  private static async listDirectory(dirPath: string = '.'): Promise<any> {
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

  /**
   * Execute shell command
   */
  private static async executeCommand(command: string, cwd?: string): Promise<any> {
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

  /**
   * Get file/directory metadata
   */
  private static async getFileInfo(filePath: string): Promise<any> {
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

  /**
   * Set editor content and title.
   * When filePath is provided and content is empty/trivial, reads the file from disk
   * so file-backed tabs (e.g. notebooks) always have the real content.
   */
  private static async setEditorContent(content: string, title?: string, tabIndex?: number, type?: string, filePath?: string): Promise<string> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }

    // Resolve filePath: expand ~ and make absolute
    let resolvedFilePath = filePath;
    if (filePath) {
      resolvedFilePath = path.resolve(expandTilde(filePath));
    }

    // If filePath is provided but content is empty/trivial, read from disk.
    // This handles the case where the LLM calls set_editor_content with filePath
    // but passes placeholder content (e.g. "{}" for notebooks).
    let resolvedContent = content;
    if (resolvedFilePath) {
      const isTrivial = !content || content.trim().length <= 2;
      if (isTrivial) {
        try {
          await fs.access(resolvedFilePath);
          resolvedContent = await fs.readFile(resolvedFilePath, 'utf-8');
          console.log(`[setEditorContent] Read ${resolvedContent.length} chars from disk: ${resolvedFilePath}`);
        } catch {
          console.log(`[setEditorContent] File not readable, using provided content: ${resolvedFilePath}`);
        }
      }
    }

    this.mainWindow.webContents.send('editor-set-content', {
      content: resolvedContent,
      title: title || 'Untitled',
      ...(tabIndex !== undefined ? { tabIndex } : {}),
      ...(type ? { type } : {}),
      ...(resolvedFilePath ? { filePath: resolvedFilePath } : {}),
    });

    const tabInfo = tabIndex !== undefined ? ` in tab ${tabIndex}` : '';
    return `Editor content set (${resolvedContent.length} characters)${title ? ` with title "${title}"` : ''}${tabInfo}`;
  }

  /**
   * Get current editor content
   */
  private static async getEditorContent(): Promise<any> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }

    const window = this.mainWindow;

    return new Promise((resolve, reject) => {
      // Set up one-time listener for response via ipcMain
      const timeout = setTimeout(() => {
        ipcMain.removeHandler('editor-content-response');
        reject(new Error('Timeout waiting for editor content'));
      }, 5000);

      // Use ipcMain.once to receive the response from renderer
      ipcMain.once('editor-content-response', (_event, data: { content: string; title: string; tabs?: { index: number; title: string; contentLength: number }[]; activeTabIndex?: number }) => {
        clearTimeout(timeout);

        // Truncate content if too long (max 3000 chars to avoid API issues)
        const maxContentLength = 3000;
        let content = data.content;
        const truncated = content.length > maxContentLength;

        if (truncated) {
          content = content.substring(0, maxContentLength);
        }

        // Return as object - will be JSON.stringified which handles escaping properly
        const response: any = {
          title: data.title,
          contentLength: data.content.length,
          content: content,
          truncated: truncated,
        };

        // Include tabs info if available
        if (data.tabs) {
          response.tabs = data.tabs;
          response.activeTabIndex = data.activeTabIndex ?? 0;
        }

        resolve(response);
      });

      // Request content from renderer
      window.webContents.send('editor-get-content');
    });
  }

  /**
   * Append content to editor
   */
  private static async appendEditorContent(content: string): Promise<string> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }

    this.mainWindow.webContents.send('editor-append-content', { content });

    return `Appended ${content.length} characters to editor`;
  }

  /**
   * Save editor content to file
   * Gets content directly from editor via IPC to avoid passing large content through tool arguments
   */
  /**
   * Open a file in the editor panel (PDF, image, HTML, or text)
   */
  private static async openFileInEditor(filePath: string, title?: string): Promise<string> {
    const resolved = path.resolve(expandTilde(filePath));
    
    // Check the file exists
    try {
      await fs.access(resolved);
    } catch {
      throw new Error(`File not found: ${resolved}`);
    }

    const ext = path.extname(resolved).toLowerCase();
    const basename = path.basename(resolved);
    const tabTitle = title || basename;

    // Determine type from extension
    const imageExts = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico'];
    let type: string | undefined;
    let content = '';

    if (ext === '.pdf') {
      type = 'pdf';
    } else if (imageExts.includes(ext)) {
      type = 'image';
    } else if (ext === '.html' || ext === '.htm') {
      type = 'html';
    } else {
      // Text / code file — leave type undefined so renderer's detectTabType infers from filePath
      try {
        content = await fs.readFile(resolved, 'utf-8');
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        throw new Error(`Failed to read file: ${message}`);
      }
    }

    return this.setEditorContent(content, tabTitle, undefined, type, resolved);
  }


  private static async saveEditorToFile(filePath: string): Promise<string> {
    if (!this.mainWindow) {
      throw new Error('Main window not available');
    }

    const window = this.mainWindow;

    return new Promise((resolve, reject) => {
      // Set up one-time listener for response via ipcMain
      const timeout = setTimeout(() => {
        ipcMain.removeHandler('editor-content-response');
        reject(new Error('Timeout waiting for editor content'));
      }, 5000);

      // Use ipcMain.once to receive the response from renderer
      ipcMain.once('editor-content-response', async (_event, data: { content: string; title: string }) => {
        clearTimeout(timeout);

        try {
          // Ensure directory exists
          const dir = path.dirname(filePath);
          await fs.mkdir(dir, { recursive: true });

          // Write the full content (not truncated)
          await fs.writeFile(filePath, data.content, 'utf-8');

          const resolvedPath = path.resolve(filePath);
          resolve(`Successfully saved editor content to ${resolvedPath}\nTitle: ${data.title}\nSize: ${data.content.length} characters`);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          reject(new Error(`Failed to save file: ${message}`));
        }
      });

      // Request content from renderer
      window.webContents.send('editor-get-content');
    });
  }

  /**
   * Check if a tool name is a local tool
   */
  static isLocalTool(toolName: string): boolean {
    const localToolNames = this.getLocalTools().map(t => t.name);
    return localToolNames.includes(toolName);
  }
}
