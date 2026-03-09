import * as fs from 'fs/promises';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';
import { McpTool } from '../../shared/tool-types';

const execAsync = promisify(exec);

/**
 * Local tool executor for filesystem and CLI operations.
 * These tools run directly in the Electron main process without MCP.
 */
export class LocalToolExecutor {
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
   * Check if a tool name is a local tool
   */
  static isLocalTool(toolName: string): boolean {
    const localToolNames = this.getLocalTools().map(t => t.name);
    return localToolNames.includes(toolName);
  }
}
