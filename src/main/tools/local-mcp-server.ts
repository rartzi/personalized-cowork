import { OutlookTools } from './outlook-tools';
import { SharePointTools } from './sharepoint-tools';
import { WorkspaceTools } from './workspace-tools';
import { SkillsManager } from './skills-manager';
import { PluginManager } from './plugin-manager';
import { McpClientManager } from './mcp-client-manager';
import { HooksManager, HookContext } from './hooks-manager';
import { A2AClient, DiscoveredAgent } from './a2a-client';
import { RAG_TOOL_DEFINITIONS, handleRagIndex, handleRagSearch, handleRagStatus } from './rag-tools';
import { GIT_TOOL_DEFINITIONS, handleGitTool, isGitTool } from './git-tools';
import { AZ_AVATAR_DIR } from '../config';

import { BrowserWindow, ipcMain } from 'electron';
import * as fs from 'fs/promises';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel,
  Table, TableRow, TableCell, WidthType, BorderStyle,
  AlignmentType, PageBreak, Header, Footer,
  ImageRun, ExternalHyperlink, TableOfContents,
} from 'docx';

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
 * Prevents infinite retry loops when macOS loses /bin/sh after sleep.
 */
async function execAsync(
  command: string,
  options: Record<string, unknown> = {}
): Promise<{ stdout: string; stderr: string }> {
  const opts = { ...options, env: { ...process.env, ...(options.env as Record<string, string> || {}), PATH: FULL_PATH } };

  // First attempt: use shell:true (default /bin/sh)
  try {
    return await execRaw(command, { ...opts, shell: '/bin/sh' });
  } catch (err: any) {
    if (err?.code !== 'ENOENT' && err?.message?.includes?.('ENOENT') !== true) {
      throw err; // Not a shell-not-found error — rethrow as-is
    }
  }

  // Fallback: try explicit shell paths
  for (const shell of SHELL_CANDIDATES) {
    try {
      return await execRaw(command, { ...opts, shell });
    } catch (err: any) {
      if (err?.code !== 'ENOENT' && err?.message?.includes?.('ENOENT') !== true) {
        throw err; // Command failed for a real reason — rethrow
      }
      // This shell candidate doesn't exist, try next
    }
  }

  // All shells exhausted — throw a clear, non-retryable error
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

/**
 * Local MCP Server
 *
 * Provides filesystem, CLI, and editor tools through the MCP protocol.
 * Runs in-process within the Electron main process.
 */
export class LocalMcpServer {
  private sessionId: string;
  private mainWindow: BrowserWindow | null = null;
  private editorWindow: BrowserWindow | null = null;
  private outlookTools: OutlookTools;
  private sharepointTools: SharePointTools;
  private workspaceTools: WorkspaceTools | null = null;
  private skillsManager: SkillsManager;
  private pluginManager: PluginManager;
  private mcpClientManager: McpClientManager;
  private hooksManager: HooksManager;
  private _voiceMode: boolean = false;
  private a2aClient: A2AClient;

  constructor() {
    this.sessionId = `local-${Date.now()}`;
    this.outlookTools = new OutlookTools();
    // SharePoint shares the same auth instance as Outlook (same MSAL token, extended scopes)
    this.sharepointTools = new SharePointTools(this.outlookTools.getAuth());
    this.skillsManager = new SkillsManager();
    this.pluginManager = new PluginManager();
    this.mcpClientManager = new McpClientManager();
    this.hooksManager = new HooksManager();
    this.a2aClient = new A2AClient();

    // Register hooks from already-installed plugins
    this.loadInstalledPluginHooks();
  }

  /** Load hooks from all already-installed plugins on startup */
  private loadInstalledPluginHooks(): void {
    const installed = this.pluginManager.getInstalledPlugins();
    for (const plugin of installed) {
      if (plugin.hooks && plugin.hooks.length > 0) {
        this.hooksManager.registerPluginHooks(plugin.name, plugin.hooks);
      }
    }
  }

  /** Set the agent name (used as sender identity in A2A messages) */
  setAgentName(name: string): void {
    this.a2aClient.setSenderName(name);
  }

  /** Set the conversation creator and update-notifier callbacks for workspace tools */
  setCreateConversation(fn: (title: string) => string, notifyUpdate?: (type: 'task' | 'project', data: any) => void): void {
    this.workspaceTools = new WorkspaceTools(fn, notifyUpdate);
  }

  setVoiceMode(enabled: boolean) {
    this._voiceMode = enabled;
  }

  getSkillsManager(): SkillsManager {
    return this.skillsManager;
  }

  setMainWindow(window: BrowserWindow) {
    this.mainWindow = window;

    // Pass the main window to Outlook tools for SSO auth popup
    this.outlookTools.setMainWindow(window);
  }

  setEditorWindow(window: BrowserWindow | null) {
    this.editorWindow = window;
  }

  /**
   * Get the window that currently holds the editor.
   * If a pop-out editor window exists and is not destroyed, use it.
   * Otherwise, fall back to the main window.
   */
  private getEditorTarget(): BrowserWindow | null {
    if (this.editorWindow && !this.editorWindow.isDestroyed()) {
      return this.editorWindow;
    }
    return this.mainWindow;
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
    let allTools: any[] = [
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
        description: 'Get the current content and title from the artifact editor. Returns the active tab content by default, or a specific tab if tabIndex is provided. Also returns a list of all tabs with their indices.',
        inputSchema: {
          type: 'object',
          properties: {
            tabIndex: {
              type: 'number',
              description: 'Read a specific tab by index (0-based). If omitted, reads the active tab.',
            },
          },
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
      // Git operations (defined in git-tools.ts)
      ...GIT_TOOL_DEFINITIONS,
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
      // Word document operations
      {
        name: 'docx_create',
        description: 'Create a Word (.docx) document from a structured JSON definition. Supports headings, paragraphs, bold/italic/underline text, bullet lists, numbered lists, tables, page breaks, headers, and footers. The document is saved to disk as a .docx file.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Output file path for the .docx file',
            },
            content: {
              type: 'array',
              description: 'Array of content blocks. Each block has a "type" and type-specific properties. Types: "heading" (text, level 1-6), "paragraph" (text or runs array with bold/italic/underline/color), "bullet" (text or items array), "numbered" (text or items array), "table" (headers array, rows array of arrays), "pageBreak", "image" (path, width, height in pixels)',
              items: {
                type: 'object',
              },
            },
            title: {
              type: 'string',
              description: 'Document title (metadata)',
            },
            author: {
              type: 'string',
              description: 'Document author (metadata)',
            },
            header: {
              type: 'string',
              description: 'Header text for all pages (optional)',
            },
            footer: {
              type: 'string',
              description: 'Footer text for all pages (optional)',
            },
          },
          required: ['path', 'content'],
        },
      },
      {
        name: 'docx_read',
        description: 'Read and extract text content from a Word (.docx) document. Returns the text of each paragraph with its style information.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Path to the .docx file to read',
            },
          },
          required: ['path'],
        },
      },
      {
        name: 'docx_add_comments',
        description: 'Add review comments to an existing Word (.docx) document. Each comment is anchored to a specific text phrase found in the document. The author appears as the comment author in Word. Opens the document in Word after adding comments.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Path to the .docx file to add comments to',
            },
            comments: {
              type: 'array',
              description: 'Array of comments to add. Each comment has: anchor_text (text in the document to attach the comment to), comment (the comment text)',
              items: {
                type: 'object',
                properties: {
                  anchor_text: {
                    type: 'string',
                    description: 'Text phrase in the document to anchor the comment to. Must match text exactly as it appears.',
                  },
                  comment: {
                    type: 'string',
                    description: 'The comment text to add',
                  },
                },
                required: ['anchor_text', 'comment'],
              },
            },
            author: {
              type: 'string',
              description: 'Author name for the comments (defaults to value from ~/.az-avatar/settings.json)',
            },
          },
          required: ['path', 'comments'],
        },
      },
      // Excel operations
      {
        name: 'xlsx_create',
        description: 'Create an Excel (.xlsx) spreadsheet from structured data. Supports multiple sheets, cell formatting (bold, italic, colors, number formats), column widths, formulas, and auto-filters. Opens the file in Excel after creation.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Output file path for the .xlsx file',
            },
            sheets: {
              type: 'array',
              description: 'Array of sheet definitions. Each sheet has: name (string), columns (array of {header, key, width?}), rows (array of objects keyed by column key), formatting (optional object with headerStyle, columnFormats)',
              items: {
                type: 'object',
                properties: {
                  name: {
                    type: 'string',
                    description: 'Sheet name',
                  },
                  columns: {
                    type: 'array',
                    description: 'Column definitions: [{header: "Name", key: "name", width: 20}]',
                    items: { type: 'object' },
                  },
                  rows: {
                    type: 'array',
                    description: 'Row data as array of objects: [{name: "Alice", age: 30}]',
                    items: { type: 'object' },
                  },
                  autoFilter: {
                    type: 'boolean',
                    description: 'Enable auto-filter on headers (default: false)',
                  },
                  freezeHeader: {
                    type: 'boolean',
                    description: 'Freeze the header row (default: true)',
                  },
                },
                required: ['name', 'columns', 'rows'],
              },
            },
            title: {
              type: 'string',
              description: 'Workbook title (metadata)',
            },
            author: {
              type: 'string',
              description: 'Workbook author (metadata, defaults to value from ~/.az-avatar/settings.json)',
            },
          },
          required: ['path', 'sheets'],
        },
      },
      {
        name: 'xlsx_read',
        description: 'Read content from an Excel (.xlsx) spreadsheet. Returns all sheets with their data as arrays of row objects. Includes cell values, formulas, and basic metadata.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Path to the .xlsx file to read',
            },
            sheet: {
              type: 'string',
              description: 'Specific sheet name to read (optional, reads all sheets by default)',
            },
          },
          required: ['path'],
        },
      },
      {
        name: 'xlsx_add_comments',
        description: 'Add comments (notes) to specific cells in an existing Excel (.xlsx) spreadsheet. Opens the file in Excel after adding comments.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Path to the .xlsx file to add comments to',
            },
            comments: {
              type: 'array',
              description: 'Array of comments. Each has: cell (e.g. "A1", "B5"), text (comment text), sheet (optional sheet name, defaults to first sheet)',
              items: {
                type: 'object',
                properties: {
                  cell: {
                    type: 'string',
                    description: 'Cell reference (e.g. "A1", "C5")',
                  },
                  text: {
                    type: 'string',
                    description: 'Comment text',
                  },
                  sheet: {
                    type: 'string',
                    description: 'Sheet name (defaults to first sheet)',
                  },
                },
                required: ['cell', 'text'],
              },
            },
            author: {
              type: 'string',
              description: 'Author name for comments (defaults to value from ~/.az-avatar/settings.json)',
            },
          },
          required: ['path', 'comments'],
        },
      },

      // Skills tools
      {
        name: 'skill_list',
        description: 'List all available skills with full descriptions, source (local/enterprise), and tags. Use this to see what skills are available and what they do before activating one.',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        name: 'skill_activate',
        description: 'Activate a skill by name. Returns the full instructions (body) and list of available resources. Once activated, follow the instructions in the skill to guide your behavior. Use skill_list first to see available skills.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Name of the skill to activate (exact match)',
            },
          },
          required: ['name'],
        },
      },
      {
        name: 'skill_read_resource',
        description: 'Read a resource file from an activated skill\'s directory. Resources are referenced in the skill\'s frontmatter. Use this to load templates, examples, or reference files that a skill provides.',
        inputSchema: {
          type: 'object',
          properties: {
            skill_name: {
              type: 'string',
              description: 'Name of the skill that owns the resource',
            },
            resource_path: {
              type: 'string',
              description: 'Relative path to the resource file within the skill directory',
            },
          },
          required: ['skill_name', 'resource_path'],
        },
      },
      {
        name: 'skill_create',
        description: 'Create a new personal skill. Workflow: (1) interview user about what the skill does, triggers, output, and constraints; (2) draft a SKILL.md with YAML frontmatter (name, description, version, author, tags) and Markdown body (Instructions, Examples, Guidelines); (3) show draft in editor with set_editor_content for user review; (4) read final version with get_editor_content and save with this tool; (5) confirm skill is live. The frontmatter contains metadata and the body contains instructions in Markdown.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Skill name (used as identifier)',
            },
            description: {
              type: 'string',
              description: 'Short description of what the skill does',
            },
            body: {
              type: 'string',
              description: 'Markdown instructions for the skill (the main content after the YAML frontmatter)',
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Tags for categorization',
            },
            tools: {
              type: 'array',
              items: { type: 'string' },
              description: 'Tool names this skill uses',
            },
            resources: {
              type: 'array',
              items: { type: 'string' },
              description: 'Resource file paths relative to the skill directory',
            },
            version: {
              type: 'string',
              description: 'Skill version (default: 1.0.0)',
            },
            author: {
              type: 'string',
              description: 'Skill author',
            },
          },
          required: ['name', 'description', 'body'],
        },
      },
      {
        name: 'skill_update',
        description: 'Update an existing personal skill. Can update the frontmatter fields and/or the body (instructions). Cannot modify built-in or enterprise skills.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Name of the skill to update (exact match)',
            },
            description: {
              type: 'string',
              description: 'Updated description',
            },
            body: {
              type: 'string',
              description: 'Updated Markdown instructions',
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Updated tags',
            },
            tools: {
              type: 'array',
              items: { type: 'string' },
              description: 'Updated tool names',
            },
            resources: {
              type: 'array',
              items: { type: 'string' },
              description: 'Updated resource file paths',
            },
            version: {
              type: 'string',
              description: 'Updated version',
            },
          },
          required: ['name'],
        },
      },
      {
        name: 'skill_delete',
        description: 'Delete a personal skill by name. Removes the skill directory and all its contents. Cannot delete built-in or enterprise skills.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Name of the skill to delete (exact match)',
            },
          },
          required: ['name'],
        },
      },

      // Plugin marketplace tools
      {
        name: 'plugin_browse',
        description: 'Browse available plugins from the Pluginfish marketplace. Returns plugin names, descriptions, components (skills, commands, MCP servers), and governance tier. Use to explore what plugins are available.',
        inputSchema: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              description: 'Filter by category (e.g. "productivity", "code-quality")',
            },
            group: {
              type: 'string',
              description: 'Filter by governance group (e.g. "foundation", "community")',
            },
            limit: {
              type: 'number',
              description: 'Max plugins to return (default: 20)',
            },
          },
          required: [],
        },
      },
      {
        name: 'plugin_search',
        description: 'Search the Pluginfish marketplace for plugins by keyword. Searches name, description, keywords, category, and component names.',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Search query (keyword, plugin name, or topic)',
            },
            limit: {
              type: 'number',
              description: 'Max results to return (default: 10)',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'plugin_install',
        description: 'Install a plugin from the Pluginfish marketplace. Downloads its skills and commands to ~/.az-avatar/plugins/<name>/ and makes them available via skill_list/skill_activate.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Plugin name to install (exact match from marketplace)',
            },
          },
          required: ['name'],
        },
      },
      {
        name: 'plugin_uninstall',
        description: 'Uninstall a marketplace plugin. Removes its skills, commands, and local files.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Plugin name to uninstall',
            },
          },
          required: ['name'],
        },
      },

      // Plugin hooks tools
      {
        name: 'plugin_hooks_list',
        description: 'List all registered plugin hooks with their trigger events, matchers, and enabled status. Hooks intercept tool calls for validation, logging, or custom actions.',
        inputSchema: {
          type: 'object',
          properties: {
            plugin: {
              type: 'string',
              description: 'Filter by plugin name (optional, shows all if omitted)',
            },
          },
          required: [],
        },
      },
      {
        name: 'plugin_hooks_enable',
        description: 'Enable a previously disabled plugin hook by its ID.',
        inputSchema: {
          type: 'object',
          properties: {
            hookId: {
              type: 'string',
              description: 'Hook ID (format: pluginName::trigger::index). Use plugin_hooks_list to see IDs.',
            },
          },
          required: ['hookId'],
        },
      },
      {
        name: 'plugin_hooks_disable',
        description: 'Disable a plugin hook without uninstalling the plugin. Disabled hooks will not run.',
        inputSchema: {
          type: 'object',
          properties: {
            hookId: {
              type: 'string',
              description: 'Hook ID (format: pluginName::trigger::index). Use plugin_hooks_list to see IDs.',
            },
          },
          required: ['hookId'],
        },
      },

      // A2A Agent-to-Agent tools
      {
        name: 'a2a_discover_agents',
        description: 'Scan localhost ports to discover other AZ-Avatar agents running on this machine (or LAN). Returns a list of discovered agents with their capabilities and skills.',
        inputSchema: {
          type: 'object',
          properties: {
            startPort: {
              type: 'number',
              description: 'Starting port to scan (default: 7860)',
            },
            count: {
              type: 'number',
              description: 'Number of ports to scan (default: 10)',
            },
          },
          required: [],
        },
      },
      {
        name: 'a2a_get_agent_card',
        description: 'Fetch the Agent Card from a specific A2A agent URL. Returns the agent\'s name, description, capabilities, and skills.',
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'Agent URL (e.g., http://localhost:7860)',
            },
          },
          required: ['url'],
        },
      },
      {
        name: 'a2a_send_message',
        description: 'Send a message to another AZ-Avatar agent via the A2A protocol. The remote agent will process the message and return a response.',
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'Agent URL to send the message to (e.g., http://localhost:7861)',
            },
            message: {
              type: 'string',
              description: 'Text message to send to the remote agent',
            },
          },
          required: ['url', 'message'],
        },
      },
      {
        name: 'a2a_get_task',
        description: 'Get the status and result of a task from a remote A2A agent.',
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'Agent URL (e.g., http://localhost:7861)',
            },
            taskId: {
              type: 'string',
              description: 'Task ID returned from a previous a2a_send_message call',
            },
          },
          required: ['url', 'taskId'],
        },
      },

      // Outlook tools (delegated)
      // Screenshot tool
      {
        name: 'take_screenshot',
        description: 'Take a screenshot of all displays. Returns JPEG images. To reduce context bloat, use the crop parameter to capture only a specific region. Workflow: (1) first call without crop to see the full screen, (2) identify the region of interest, (3) call again with crop coordinates to get just that region.',
        inputSchema: {
          type: 'object',
          properties: {
            crop: {
              type: 'object',
              description: 'Crop to a specific region (in pixels, relative to the 1200px-wide resized image). Omit to capture full screen.',
              properties: {
                x: { type: 'number', description: 'Left offset in pixels' },
                y: { type: 'number', description: 'Top offset in pixels' },
                width: { type: 'number', description: 'Width in pixels' },
                height: { type: 'number', description: 'Height in pixels' },
              },
              required: ['x', 'y', 'width', 'height'],
            },
            displayIndex: {
              type: 'number',
              description: 'Capture only this display (0-based). Omit to capture all displays.',
            },
          },
          required: [],
        },
      },

      // speak tool removed — TTS is now handled automatically in the agentic loop
      // when voice mode is on, instead of relying on the LLM to call it

      ...this.outlookTools.getToolDefinitions(),
      // SharePoint tools (delegated, shares auth with Outlook)
      ...this.sharepointTools.getToolDefinitions(),

      // Workspace tools (tasks & projects)
      ...(this.workspaceTools ? this.workspaceTools.getToolDefinitions() : []),

      // RAG pipeline tools (codebase indexing & semantic search)
      ...RAG_TOOL_DEFINITIONS,

      // MCP server management tools (Phase 2)
      {
        name: 'plugin_mcp_start',
        description: 'Start an MCP server from an installed plugin. Spawns the server process, discovers its tools, and makes them available for use. Required env vars can be passed as key-value pairs.',
        inputSchema: {
          type: 'object',
          properties: {
            plugin: {
              type: 'string',
              description: 'Plugin name that provides the MCP server',
            },
            server: {
              type: 'string',
              description: 'MCP server name within the plugin (optional if plugin has only one)',
            },
            env: {
              type: 'object',
              description: 'Environment variable overrides (key-value pairs) for required/optional env vars',
            },
          },
          required: ['plugin'],
        },
      },
      {
        name: 'plugin_mcp_stop',
        description: 'Stop a running MCP server from an installed plugin.',
        inputSchema: {
          type: 'object',
          properties: {
            plugin: {
              type: 'string',
              description: 'Plugin name',
            },
            server: {
              type: 'string',
              description: 'MCP server name to stop',
            },
          },
          required: ['plugin', 'server'],
        },
      },
      {
        name: 'plugin_mcp_status',
        description: 'Show status of all running MCP servers from installed plugins, including their discovered tools.',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
    ];

    // Merge dynamically discovered tools from running MCP servers
    const dynamicTools = this.mcpClientManager.getDynamicToolDefinitions();
    if (dynamicTools.length > 0) {
      allTools.push(...dynamicTools);
    }

    return allTools;
  }
  /**
   * Shutdown all managed MCP server child processes and run Stop hooks.
   * Call this on app quit to prevent orphaned processes.
   */
  async shutdown(): Promise<void> {
    // Run Stop hooks (best effort, don't let failures block shutdown)
    console.log('[LocalMCP] Running Stop hooks...');
    await this.hooksManager.runStop().catch(e =>
      console.warn('[Hooks] Stop hooks error (ignored):', e.message)
    );

    console.log('[LocalMCP] Shutting down MCP client manager...');
    await this.mcpClientManager.stopAll();
  }

  /**
   * Call a tool (MCP protocol: tools/call)
   * Wraps the actual dispatch with pre/post hook execution.
   */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<any> {
    console.log(`[LocalMCP] Calling tool: ${toolName}`, args);

    // ── PreToolUse hooks ──────────────────────────────────────────────
    const hookContext: HookContext = { toolName, toolArgs: args };
    const preResult = await this.hooksManager.runPreToolUse(hookContext);

    if (preResult.blocked) {
      console.log(`[LocalMCP] Tool "${toolName}" blocked by hook: ${preResult.blockReason}`);
      throw new Error(
        `Tool "${toolName}" was blocked by a plugin hook.\n` +
        `Reason: ${preResult.blockReason}`
      );
    }

    // ── Execute tool ──────────────────────────────────────────────────
    let result: any;
    let toolError: string | undefined;
    try {
      result = await this.dispatchTool(toolName, args);
    } catch (err: any) {
      toolError = err.message;
      // Run PostToolUse hooks even on error (for logging/observability)
      const postContext: HookContext = { toolName, toolArgs: args, toolError };
      await this.hooksManager.runPostToolUse(postContext).catch(e =>
        console.warn(`[Hooks] PostToolUse error (ignored):`, e.message)
      );
      throw err;
    }

    // ── PostToolUse hooks ─────────────────────────────────────────────
    const postContext: HookContext = { toolName, toolArgs: args, toolResult: result };
    await this.hooksManager.runPostToolUse(postContext).catch(e =>
      console.warn(`[Hooks] PostToolUse error (ignored):`, e.message)
    );

    return result;
  }

  /**
   * Internal tool dispatch — routes to the correct handler.
   */
  private async dispatchTool(toolName: string, args: Record<string, unknown>): Promise<any> {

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
        return this.setEditorContent(args.content as string, args.title as string | undefined, args.tabIndex as number | undefined, args.filePath as string | undefined);
      case 'get_editor_content':
        return this.getEditorContent(args.tabIndex as number | undefined);
      case 'append_editor_content':
        return this.appendEditorContent(args.content as string);
      case 'save_editor_to_file':
        return this.saveEditorToFile(args.path as string);
      // Git operations (delegated to git-tools.ts)
      case 'git_status':
      case 'git_diff':
      case 'git_add':
      case 'git_commit':
      case 'git_log':
      case 'git_branch':
      case 'git_checkout':
      case 'git_worktree':
        return handleGitTool(toolName, args);
      // Code editing operations
      case 'search_in_file':
        return this.searchInFile(args.path as string, args.pattern as string, args.caseSensitive as boolean | undefined);
      case 'replace_in_file':
        return this.replaceInFile(args.path as string, args.search as string, args.replace as string, args.regex as boolean | undefined, args.all as boolean | undefined);
      case 'insert_at_line':
        return this.insertAtLine(args.path as string, args.line as number, args.content as string);
      case 'delete_lines':
        return this.deleteLines(args.path as string, args.startLine as number, args.endLine as number);
      // Word document operations
      case 'docx_create':
        return this.docxCreate(args.path as string, args.content as any[], args.title as string | undefined, args.author as string | undefined, args.header as string | undefined, args.footer as string | undefined);
      case 'docx_read':
        return this.docxRead(args.path as string);
      case 'docx_add_comments':
        return this.docxAddComments(args.path as string, args.comments as any[], args.author as string | undefined);
      // Excel operations
      case 'xlsx_create':
        return this.xlsxCreate(args.path as string, args.sheets as any[], args.title as string | undefined, args.author as string | undefined);
      case 'xlsx_read':
        return this.xlsxRead(args.path as string, args.sheet as string | undefined);
      case 'xlsx_add_comments':
        return this.xlsxAddComments(args.path as string, args.comments as any[], args.author as string | undefined);
      // Screenshot
      case 'take_screenshot':
        return this.takeScreenshot(args.crop as any, args.displayIndex as number | undefined);
      // speak tool removed — TTS is now auto-triggered in the agentic loop

      // Skills operations
      case 'skill_list':
        return this.skillList();
      case 'skill_activate':
        return this.skillActivate(args.name as string);
      case 'skill_read_resource':
        return this.skillReadResource(args.skill_name as string, args.resource_path as string);
      case 'skill_create':
        return this.skillCreate(args as any);
      case 'skill_update':
        return this.skillUpdate(args as any);
      case 'skill_delete':
        return this.skillDelete(args.name as string);

      // Plugin marketplace operations
      case 'plugin_browse':
        return this.pluginBrowse(args as any);
      case 'plugin_search':
        return this.pluginSearch(args.query as string, args.limit as number | undefined);
      case 'plugin_install':
        return this.pluginInstall(args.name as string);
      case 'plugin_uninstall':
        return this.pluginUninstall(args.name as string);
      case 'plugin_mcp_start':
        return this.pluginMcpStart(args.plugin as string, args.server as string | undefined, args.env as Record<string, string> | undefined);
      case 'plugin_mcp_stop':
        return this.pluginMcpStop(args.plugin as string, args.server as string);
      case 'plugin_mcp_status':
        return this.pluginMcpStatus();

      // Plugin hooks operations
      case 'plugin_hooks_list':
        return this.pluginHooksList(args.plugin as string | undefined);
      case 'plugin_hooks_enable':
        return this.pluginHooksEnable(args.hookId as string);
      case 'plugin_hooks_disable':
        return this.pluginHooksDisable(args.hookId as string);

      // A2A Agent-to-Agent operations
      case 'a2a_discover_agents':
        return this.a2aDiscoverAgents(args.startPort as number | undefined, args.count as number | undefined);
      case 'a2a_get_agent_card':
        return this.a2aGetAgentCard(args.url as string);
      case 'a2a_send_message':
        return this.a2aSendMessage(args.url as string, args.message as string);
      case 'a2a_get_task':
        return this.a2aGetTask(args.url as string, args.taskId as string);

      // Outlook operations (delegated)
      case 'outlook_read_inbox':
      case 'outlook_search_emails':
      case 'outlook_create_draft':
      case 'outlook_send_email':
      case 'outlook_create_event':
        return this.outlookTools.callTool(toolName, args);

      // SharePoint operations (delegated, shares auth with Outlook)
      case 'sharepoint_list_sites':
      case 'sharepoint_list_files':
      case 'sharepoint_list_drives':
      case 'sharepoint_download_file':
      case 'sharepoint_upload_file':
      case 'sharepoint_search':
        return this.sharepointTools.callTool(toolName, args);

      // Workspace operations (delegated)
      case 'workspace_list_tasks':
      case 'workspace_get_task':
      case 'workspace_create_task':
      case 'workspace_update_task':
      case 'workspace_delete_task':
      case 'workspace_list_projects':
      case 'workspace_get_project':
      case 'workspace_create_project':
      case 'workspace_update_project':
      case 'workspace_delete_project':
      case 'workspace_add_task_to_project':
        if (!this.workspaceTools) throw new Error('Workspace tools not initialized');
        return this.workspaceTools.callTool(toolName, args);

      // RAG pipeline operations
      case 'rag_index':
        return handleRagIndex(args as any);
      case 'rag_search':
        return handleRagSearch(args as any);
      case 'rag_status':
        return handleRagStatus();

      default:
        // Check if it's a dynamic MCP server tool (namespaced as mcp_*)
        if (this.mcpClientManager.isDynamicTool(toolName)) {
          return this.mcpClientManager.callDynamicTool(toolName, args);
        }
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }

  // Tool implementations
  private async readFile(filePath: string): Promise<string> {
    try {
      const resolved = resolvePath(filePath);
      const content = await fs.readFile(resolved, 'utf-8');
      return content;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to read file: ${message}`);
    }
  }

  private async writeFile(filePath: string, content: string): Promise<string> {
    try {
      const resolved = resolvePath(filePath);
      const dir = path.dirname(resolved);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(resolved, content, 'utf-8');
      return `Successfully wrote ${content.length} characters to ${resolved}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to write file: ${message}`);
    }
  }

  private async listDirectory(dirPath: string = '.'): Promise<any> {
    try {
      const resolved = resolvePath(dirPath);
      const entries = await fs.readdir(resolved, { withFileTypes: true });
      const items = entries.map(entry => ({
        name: entry.name,
        type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
        path: path.join(resolved, entry.name),
      }));
      return {
        path: resolved,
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
      const options = shellOptions(cwd);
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
      const resolved = resolvePath(filePath);
      const stats = await fs.stat(resolved);
      return {
        path: resolved,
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

  private async setEditorContent(content: string, title?: string, tabIndex?: number, filePath?: string): Promise<string> {
    const target = this.getEditorTarget();
    if (!target) {
      throw new Error('No editor window available');
    }

    // For file-backed tabs, resolve absolute path
    let resolvedPath = filePath ? resolvePath(filePath) : undefined;

    // Determine the actual content to send to the editor
    let resolvedContent = content;
    let fileDataUrl: string | undefined;

    if (resolvedPath) {
      const ext = path.extname(resolvedPath).toLowerCase().slice(1);

      // For binary files (PDFs, images), read as base64 data URL
      if (ext === 'pdf') {
        const fileBuffer = await fs.readFile(resolvedPath);
        fileDataUrl = `data:application/pdf;base64,${fileBuffer.toString('base64')}`;
      } else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) {
        const mimeMap: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
        const fileBuffer = await fs.readFile(resolvedPath);
        fileDataUrl = `data:${mimeMap[ext]};base64,${fileBuffer.toString('base64')}`;
      } else if (['html', 'htm'].includes(ext)) {
        const fileBuffer = await fs.readFile(resolvedPath);
        fileDataUrl = `data:text/html;base64,${fileBuffer.toString('base64')}`;
      }

      // For text-based file tabs: always prefer reading from disk when filePath is provided.
      // The LLM often passes trivial placeholders like "{}" for notebooks.
      if (!fileDataUrl && resolvedPath) {
        try {
          resolvedContent = await fs.readFile(resolvedPath, 'utf-8');
          console.log(`[setEditorContent] Read ${resolvedContent.length} chars from disk: ${resolvedPath}`);
        } catch {
          console.log(`[setEditorContent] File not readable, using provided content: ${resolvedPath}`);
        }
      }
    }

    const payload = {
      content: resolvedContent,
      title: title || (resolvedPath ? path.basename(resolvedPath) : 'Untitled'),
      tabIndex: tabIndex !== undefined ? tabIndex : undefined,
      filePath: resolvedPath,
      fileDataUrl,
    };
    target.webContents.send('editor-set-content', payload);
    // Also notify main window to update its state if editor is popped out
    if (this.editorWindow && !this.editorWindow.isDestroyed() && this.mainWindow) {
      this.mainWindow.webContents.send('editor-external-content-updated', { content: resolvedContent, title: title || 'Untitled' });
    }
    const tabInfo = tabIndex !== undefined ? ` in tab ${tabIndex}` : '';
    return `Editor content set (${resolvedContent.length} characters)${title ? ` with title "${title}"` : ''}${tabInfo}`;
  }

  private async getEditorContent(tabIndex?: number): Promise<any> {
    const target = this.getEditorTarget();
    if (!target) {
      throw new Error('No editor window available');
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ipcMain.removeHandler('editor-content-response');
        reject(new Error('Timeout waiting for editor content'));
      }, 5000);

      ipcMain.once('editor-content-response', (_event, data: { content: string; title: string; tabs?: { index: number; title: string; contentLength: number }[]; activeTabIndex?: number }) => {
        clearTimeout(timeout);
        const maxContentLength = 3000;
        let content = data.content;
        const truncated = content.length > maxContentLength;
        if (truncated) {
          content = content.substring(0, maxContentLength);
        }
        const response: any = {
          title: data.title,
          contentLength: data.content.length,
          content: content,
          truncated: truncated,
        };
        if (data.tabs) {
          response.tabs = data.tabs;
          response.activeTabIndex = data.activeTabIndex;
        }
        resolve(response);
      });

      target.webContents.send('editor-get-content', { tabIndex });
    });
  }

  private async appendEditorContent(content: string): Promise<string> {
    const target = this.getEditorTarget();
    if (!target) {
      throw new Error('No editor window available');
    }
    target.webContents.send('editor-append-content', { content });
    return `Appended ${content.length} characters to editor`;
  }

  private async saveEditorToFile(filePath: string): Promise<string> {
    const target = this.getEditorTarget();
    if (!target) {
      throw new Error('No editor window available');
    }
    const resolved = resolvePath(filePath);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ipcMain.removeHandler('editor-content-response');
        reject(new Error('Timeout waiting for editor content'));
      }, 5000);

      ipcMain.once('editor-content-response', async (_event, data: { content: string; title: string }) => {
        clearTimeout(timeout);
        try {
          const dir = path.dirname(resolved);
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(resolved, data.content, 'utf-8');
          resolve(`Successfully saved editor content to ${resolved}\nTitle: ${data.title}\nSize: ${data.content.length} characters`);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          reject(new Error(`Failed to save file: ${message}`));
        }
      });

      target.webContents.send('editor-get-content');
    });
  }

  // Code editing operations
  private async searchInFile(filePath: string, pattern: string, caseSensitive?: boolean): Promise<any> {
    try {
      const resolved = resolvePath(filePath);
      const content = await fs.readFile(resolved, 'utf-8');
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
        path: resolved,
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
      const resolved = resolvePath(filePath);
      const content = await fs.readFile(resolved, 'utf-8');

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

      await fs.writeFile(resolved, newContent, 'utf-8');

      return {
        path: resolved,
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
      const resolved = resolvePath(filePath);
      const fileContent = await fs.readFile(resolved, 'utf-8');
      const lines = fileContent.split('\n');

      if (lineNumber < 1 || lineNumber > lines.length + 1) {
        throw new Error(`Line number ${lineNumber} is out of range (1-${lines.length + 1})`);
      }

      // Insert at line (1-based index)
      lines.splice(lineNumber - 1, 0, content);

      const newContent = lines.join('\n');
      await fs.writeFile(resolved, newContent, 'utf-8');

      return `Successfully inserted content at line ${lineNumber} in ${resolved}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Insert at line failed: ${message}`);
    }
  }

  private async deleteLines(filePath: string, startLine: number, endLine: number): Promise<string> {
    try {
      const resolved = resolvePath(filePath);
      const content = await fs.readFile(resolved, 'utf-8');
      const lines = content.split('\n');

      if (startLine < 1 || endLine > lines.length || startLine > endLine) {
        throw new Error(`Invalid line range: ${startLine}-${endLine} (file has ${lines.length} lines)`);
      }

      // Delete lines (1-based, inclusive)
      const deleteCount = endLine - startLine + 1;
      lines.splice(startLine - 1, deleteCount);

      const newContent = lines.join('\n');
      await fs.writeFile(resolved, newContent, 'utf-8');

      return `Successfully deleted lines ${startLine}-${endLine} (${deleteCount} lines) from ${resolved}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Delete lines failed: ${message}`);
    }
  }

  // Word document operations

  /**
   * Convert a heading level number to the docx HeadingLevel enum
   */
  private getHeadingLevel(level: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
    const map: Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
      1: HeadingLevel.HEADING_1,
      2: HeadingLevel.HEADING_2,
      3: HeadingLevel.HEADING_3,
      4: HeadingLevel.HEADING_4,
      5: HeadingLevel.HEADING_5,
      6: HeadingLevel.HEADING_6,
    };
    return map[level] || HeadingLevel.HEADING_1;
  }

  /**
   * Build TextRun objects from a runs array or plain text
   */
  private buildTextRuns(block: any): TextRun[] {
    if (block.runs && Array.isArray(block.runs)) {
      return block.runs.map((run: any) => new TextRun({
        text: run.text || '',
        bold: run.bold || false,
        italics: run.italic || run.italics || false,
        underline: run.underline ? {} : undefined,
        color: run.color || undefined,
        size: run.size ? run.size * 2 : undefined, // size is in half-points
        font: run.font || undefined,
        break: run.break ? 1 : undefined,
      }));
    }
    return [new TextRun({ text: block.text || '' })];
  }

  /**
   * Build paragraph children from content blocks
   */
  private buildDocxChildren(contentBlocks: any[]): (Paragraph | Table)[] {
    const children: (Paragraph | Table)[] = [];

    for (const block of contentBlocks) {
      switch (block.type) {
        case 'heading':
          children.push(new Paragraph({
            children: [new TextRun({
              text: block.text || '',
              bold: block.bold !== false, // headings are bold by default
            })],
            heading: this.getHeadingLevel(block.level || 1),
            alignment: block.alignment === 'center' ? AlignmentType.CENTER :
                       block.alignment === 'right' ? AlignmentType.RIGHT : undefined,
          }));
          break;

        case 'paragraph':
          children.push(new Paragraph({
            children: this.buildTextRuns(block),
            alignment: block.alignment === 'center' ? AlignmentType.CENTER :
                       block.alignment === 'right' ? AlignmentType.RIGHT :
                       block.alignment === 'justify' ? AlignmentType.JUSTIFIED : undefined,
            spacing: block.spacing ? {
              before: block.spacing.before ? block.spacing.before * 20 : undefined,
              after: block.spacing.after ? block.spacing.after * 20 : undefined,
            } : undefined,
          }));
          break;

        case 'bullet': {
          const items = block.items || [block.text];
          for (const item of items) {
            const text = typeof item === 'string' ? item : item.text || '';
            children.push(new Paragraph({
              children: [new TextRun({ text })],
              bullet: { level: block.level || 0 },
            }));
          }
          break;
        }

        case 'numbered': {
          const items = block.items || [block.text];
          for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const text = typeof item === 'string' ? item : item.text || '';
            children.push(new Paragraph({
              children: [new TextRun({ text })],
              numbering: { reference: 'default-numbering', level: block.level || 0 },
            }));
          }
          break;
        }

        case 'table': {
          const headers = block.headers || [];
          const rows = block.rows || [];
          const tableRows: TableRow[] = [];

          // Header row
          if (headers.length > 0) {
            tableRows.push(new TableRow({
              children: headers.map((header: string) => new TableCell({
                children: [new Paragraph({
                  children: [new TextRun({ text: header, bold: true })],
                })],
                width: { size: Math.floor(100 / headers.length), type: WidthType.PERCENTAGE },
              })),
            }));
          }

          // Data rows
          for (const row of rows) {
            const cells = Array.isArray(row) ? row : [];
            tableRows.push(new TableRow({
              children: cells.map((cell: string) => new TableCell({
                children: [new Paragraph({
                  children: [new TextRun({ text: String(cell) })],
                })],
                width: { size: Math.floor(100 / (headers.length || cells.length || 1)), type: WidthType.PERCENTAGE },
              })),
            }));
          }

          if (tableRows.length > 0) {
            children.push(new Table({
              rows: tableRows,
              width: { size: 100, type: WidthType.PERCENTAGE },
            }));
          }
          break;
        }

        case 'pageBreak':
          children.push(new Paragraph({
            children: [new PageBreak()],
          }));
          break;

        case 'image': {
          try {
            // Read image from local file
            const imgPath = block.path || block.src;
            if (imgPath) {
              // We need sync read for the constructor - use readFileSync via require
              const fsSync = require('fs');
              const imgData = fsSync.readFileSync(imgPath);
              children.push(new Paragraph({
                children: [new ImageRun({
                  data: imgData,
                  transformation: {
                    width: block.width || 400,
                    height: block.height || 300,
                  },
                  type: 'png',
                })],
                alignment: block.alignment === 'center' ? AlignmentType.CENTER : undefined,
              }));
            }
          } catch (imgError) {
            // If image fails, add a placeholder paragraph
            children.push(new Paragraph({
              children: [new TextRun({
                text: `[Image: ${block.path || 'unknown'} - failed to load]`,
                italics: true,
                color: 'FF0000',
              })],
            }));
          }
          break;
        }

        default:
          // Treat unknown types as plain paragraphs
          if (block.text) {
            children.push(new Paragraph({
              children: [new TextRun({ text: block.text })],
            }));
          }
      }
    }

    return children;
  }

  /**
   * Create a Word document from structured content blocks
   */
  private async docxCreate(
    filePath: string,
    contentBlocks: any[],
    title?: string,
    author?: string,
    headerText?: string,
    footerText?: string,
  ): Promise<string> {
    try {
      const children = this.buildDocxChildren(contentBlocks);

      // Build section properties
      const sectionProps: any = {
        children,
      };

      // Add header if specified
      if (headerText) {
        sectionProps.headers = {
          default: new Header({
            children: [new Paragraph({
              children: [new TextRun({ text: headerText, color: '888888', size: 18 })],
              alignment: AlignmentType.CENTER,
            })],
          }),
        };
      }

      // Add footer if specified
      if (footerText) {
        sectionProps.footers = {
          default: new Footer({
            children: [new Paragraph({
              children: [new TextRun({ text: footerText, color: '888888', size: 18 })],
              alignment: AlignmentType.CENTER,
            })],
          }),
        };
      }

      const doc = new Document({
        title: title || undefined,
        creator: author || 'AZ Avatar',
        numbering: {
          config: [{
            reference: 'default-numbering',
            levels: [{
              level: 0,
              format: 'decimal' as any,
              text: '%1.',
              alignment: AlignmentType.START,
            }],
          }],
        },
        sections: [sectionProps],
      });

      // Generate buffer and save
      const buffer = await Packer.toBuffer(doc);
      const dir = path.dirname(filePath);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(filePath, buffer);

      const resolvedPath = path.resolve(filePath);
      const stats = await fs.stat(resolvedPath);

      return `Successfully created Word document: ${resolvedPath}\nSize: ${(stats.size / 1024).toFixed(1)} KB\nContent blocks: ${contentBlocks.length}\nTitle: ${title || '(none)'}\nAuthor: ${author || 'AZ Avatar'}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to create Word document: ${message}`);
    }
  }

  /**
   * Read text content from a Word document by parsing the underlying XML
   */
  private async docxRead(filePath: string): Promise<any> {
    try {
      const JSZip = require('jszip');
      const buffer = await fs.readFile(filePath);
      const zip = await JSZip.loadAsync(buffer);

      // .docx files are ZIP archives containing XML
      const docXml = await zip.file('word/document.xml')?.async('text');
      if (!docXml) {
        throw new Error('Not a valid .docx file (missing word/document.xml)');
      }

      // Simple XML text extraction
      const paragraphs: Array<{ text: string; style?: string }> = [];

      // Extract text from <w:t> tags within <w:p> paragraphs
      const pRegex = /<w:p[ >][\s\S]*?<\/w:p>/g;
      const tRegex = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
      const styleRegex = /<w:pStyle w:val="([^"]+)"/;

      let pMatch;
      while ((pMatch = pRegex.exec(docXml)) !== null) {
        const pXml = pMatch[0];

        // Get paragraph style
        const styleMatch = styleRegex.exec(pXml);
        const style = styleMatch ? styleMatch[1] : undefined;

        // Get all text in this paragraph
        let text = '';
        let tMatch;
        const localTRegex = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
        while ((tMatch = localTRegex.exec(pXml)) !== null) {
          text += tMatch[1];
        }

        if (text || style) {
          paragraphs.push({ text, style });
        }
      }

      return {
        path: path.resolve(filePath),
        paragraphCount: paragraphs.length,
        paragraphs,
        textContent: paragraphs.map(p => p.text).join('\n'),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to read Word document: ${message}`);
    }
  }

  /**
   * Add review comments to an existing Word document.
   * Works by manipulating the raw XML inside the .docx ZIP archive.
   * Each comment is anchored to a specific text phrase in the document.
   */
  private async docxAddComments(
    filePath: string,
    comments: Array<{ anchor_text: string; comment: string }>,
    author?: string,
  ): Promise<string> {
    try {
      const JSZip = require('jszip');
      const buffer = await fs.readFile(filePath);

      // SAFETY: Always create a backup before modifying
      const backupPath = filePath + '.bak';
      await fs.writeFile(backupPath, buffer);
      console.log(`[LocalMCP] Created backup: ${backupPath}`);

      const zip = await JSZip.loadAsync(buffer);

      // Read default author from settings
      let defaultAuthor = 'Aleix Puig';
      try {
        const os = require('os');
        const settingsPath = path.join(AZ_AVATAR_DIR, 'settings.json');
        const settingsContent = await fs.readFile(settingsPath, 'utf-8');
        const settings = JSON.parse(settingsContent);
        if (settings.defaults?.comment_author) {
          defaultAuthor = settings.defaults.comment_author;
        }
      } catch {
        // Settings file not found, use hardcoded default
      }
      const authorName = author || defaultAuthor;
      const dateStr = new Date().toISOString();

      // Read document.xml
      let docXml = await zip.file('word/document.xml')?.async('text');
      if (!docXml) {
        throw new Error('Not a valid .docx file (missing word/document.xml)');
      }

      // Read existing comments.xml or create new one
      let commentsXml = await zip.file('word/comments.xml')?.async('text');
      let existingCommentIds: number[] = [];
      let commentsBody = '';

      if (commentsXml) {
        // Extract existing comment IDs
        const idRegex = /w:id="(\d+)"/g;
        let idMatch;
        while ((idMatch = idRegex.exec(commentsXml)) !== null) {
          existingCommentIds.push(parseInt(idMatch[1]));
        }
        // Extract existing comment bodies (between <w:comments ...> and </w:comments>)
        const bodyMatch = commentsXml.match(/<w:comments[^>]*>([\s\S]*)<\/w:comments>/);
        if (bodyMatch) {
          commentsBody = bodyMatch[1];
        }
      }

      // Start comment IDs after any existing ones
      let nextId = existingCommentIds.length > 0 ? Math.max(...existingCommentIds) + 1 : 1;
      const results: Array<{ anchor_text: string; status: string; commentId?: number }> = [];

      for (const c of comments) {
        const commentId = nextId++;
        const anchorText = c.anchor_text;

        // Find the anchor text within <w:t> tags in document.xml
        // Word splits text across multiple <w:r><w:t> runs, so we need to find
        // the text within a single <w:t> tag that contains our anchor text
        const escapedAnchor = anchorText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        
        // Strategy: find a <w:r> run whose <w:t> contains the anchor text
        // and wrap it with comment range markers
        const runRegex = new RegExp(
          `(<w:r(?:\\s[^>]*)?>\\s*(?:<w:rPr>[\\s\\S]*?<\\/w:rPr>\\s*)?<w:t[^>]*>)([^<]*${escapedAnchor}[^<]*?)(<\\/w:t>\\s*<\\/w:r>)`,
        );
        
        const runMatch = runRegex.exec(docXml);
        
        if (runMatch) {
          const fullMatch = runMatch[0];
          const beforeT = runMatch[1];
          const tContent = runMatch[2];
          const afterT = runMatch[3];

          // Split the text content around the anchor
          const anchorIdx = tContent.indexOf(anchorText);
          const textBefore = tContent.substring(0, anchorIdx);
          const textAnchor = anchorText;
          const textAfter = tContent.substring(anchorIdx + anchorText.length);

          // Build replacement with comment markers
          let replacement = '';

          // Text before anchor (if any) in its own run
          if (textBefore) {
            replacement += `${beforeT}${textBefore}${afterT}`;
          }

          // Comment range start
          replacement += `<w:commentRangeStart w:id="${commentId}"/>`;

          // The anchor text in its own run
          replacement += `${beforeT}${textAnchor}${afterT}`;

          // Comment range end + reference
          replacement += `<w:commentRangeEnd w:id="${commentId}"/>`;
          replacement += `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${commentId}"/></w:r>`;

          // Text after anchor (if any) in its own run
          if (textAfter) {
            replacement += `${beforeT}${textAfter}${afterT}`;
          }

          docXml = docXml.replace(fullMatch, replacement);

          // Add comment entry
          commentsBody += `<w:comment w:id="${commentId}" w:author="${authorName}" w:date="${dateStr}" w:initials="AZ">` +
            `<w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>` +
            `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>` +
            `<w:r><w:t>${c.comment}</w:t></w:r></w:p></w:comment>`;

          results.push({ anchor_text: anchorText, status: 'attached', commentId });
        } else {
          // Try a simpler match — just look for the text anywhere in a <w:t> tag
          // This handles cases where the text might have xml:space="preserve"
          const simpleRegex = new RegExp(
            `(<w:t[^>]*>)([^<]*?)(${escapedAnchor})([^<]*?)(<\\/w:t>)`,
          );
          const simpleMatch = simpleRegex.exec(docXml);

          if (simpleMatch) {
            const tOpen = simpleMatch[1];
            const textBefore = simpleMatch[2];
            const matched = simpleMatch[3];
            const textAfter = simpleMatch[4];
            const tClose = simpleMatch[5];

            // We need to find the enclosing <w:r> to properly split
            // For simplicity, inject markers around the <w:t> content
            let replacement = '';
            
            if (textBefore) {
              replacement += `${tOpen}${textBefore}${tClose}</w:r>`;
              replacement += `<w:commentRangeStart w:id="${commentId}"/>`;
              replacement += `<w:r>${tOpen}${matched}${tClose}</w:r>`;
            } else {
              replacement += `<w:commentRangeStart w:id="${commentId}"/>`;
              replacement += `${tOpen}${matched}${tClose}</w:r>`;
            }

            replacement += `<w:commentRangeEnd w:id="${commentId}"/>`;
            replacement += `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${commentId}"/></w:r>`;

            if (textAfter) {
              replacement += `<w:r>${tOpen}${textAfter}${tClose}`;
            } else {
              replacement += `<w:r>`;  // Reopen the run that we closed
            }

            // Replace only the <w:t>...</w:t> portion
            const fullSimpleMatch = simpleMatch[0];
            docXml = docXml.replace(fullSimpleMatch, replacement);

            commentsBody += `<w:comment w:id="${commentId}" w:author="${authorName}" w:date="${dateStr}" w:initials="AZ">` +
              `<w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>` +
              `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>` +
              `<w:r><w:t>${c.comment}</w:t></w:r></w:p></w:comment>`;

            results.push({ anchor_text: anchorText, status: 'attached', commentId });
          } else {
            results.push({ anchor_text: anchorText, status: 'not_found' });
          }
        }
      }

      // Only write if we have comments to add
      const attachedCount = results.filter(r => r.status === 'attached').length;
      if (attachedCount === 0) {
        return `No comments could be attached. None of the anchor texts were found in the document.\n` +
          `Tried: ${results.map(r => `"${r.anchor_text}"`).join(', ')}\n` +
          `Tip: Use docx_read first to see the exact text in the document.`;
      }

      // Build final comments.xml
      const finalCommentsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:comments xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" ` +
        `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ` +
        `xmlns:o="urn:schemas-microsoft-com:office:office" ` +
        `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
        `xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ` +
        `xmlns:v="urn:schemas-microsoft-com:vml" ` +
        `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
        `xmlns:w10="urn:schemas-microsoft-com:office:word" ` +
        `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
        `xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ` +
        `xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" ` +
        `xmlns:wpi="http://schemas.microsoft.com/office/word/2010/wordprocessingInk" ` +
        `xmlns:wne="http://schemas.microsoft.com/office/word/2006/wordml" ` +
        `xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ` +
        `mc:Ignorable="w14 wp14">` +
        commentsBody +
        `</w:comments>`;

      // Update the ZIP
      zip.file('word/document.xml', docXml);
      zip.file('word/comments.xml', finalCommentsXml);

      // Ensure comments relationship exists in word/_rels/document.xml.rels
      let relsXml = await zip.file('word/_rels/document.xml.rels')?.async('text');
      if (relsXml && !relsXml.includes('comments.xml')) {
        // Find a unique rId
        const rIdMatch = relsXml.match(/rId(\d+)/g) || [];
        const maxRId = rIdMatch.reduce((max: number, id: string) => {
          const num = parseInt(id.replace('rId', ''));
          return num > max ? num : max;
        }, 0);
        const newRId = `rId${maxRId + 1}`;

        relsXml = relsXml.replace(
          '</Relationships>',
          `<Relationship Id="${newRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>`,
        );
        zip.file('word/_rels/document.xml.rels', relsXml);
      }

      // Ensure Content_Types includes comments
      let contentTypesXml = await zip.file('[Content_Types].xml')?.async('text');
      if (contentTypesXml && !contentTypesXml.includes('comments.xml')) {
        contentTypesXml = contentTypesXml.replace(
          '</Types>',
          `<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>`,
        );
        zip.file('[Content_Types].xml', contentTypesXml);
      }

      // Save the modified file with validation
      const newBuffer = await zip.generateAsync({ type: 'nodebuffer' });

      // Validate: ensure the new ZIP is valid and contains document.xml
      try {
        const validationZip = await JSZip.loadAsync(newBuffer);
        const validDocXml = await validationZip.file('word/document.xml')?.async('text');
        if (!validDocXml) {
          throw new Error('Generated file is missing word/document.xml');
        }
        // Check that the XML has basic structure
        if (!validDocXml.includes('<w:body>') || !validDocXml.includes('</w:body>')) {
          throw new Error('Generated document.xml has broken structure');
        }
      } catch (validationError) {
        // Restore from backup
        console.error(`[LocalMCP] Validation failed, restoring backup: ${validationError}`);
        await fs.copyFile(backupPath, filePath);
        throw new Error(`Comment insertion corrupted the document. Original file restored from backup. Error: ${validationError}`);
      }

      await fs.writeFile(filePath, newBuffer);

      // Open in Word
      try {
        await execAsync(`open "${filePath}"`, shellOptions());
      } catch {
        // Ignore if open fails (e.g., Word not installed)
      }

      const attached = results.filter(r => r.status === 'attached');
      const notFound = results.filter(r => r.status === 'not_found');

      let summary = `Successfully added ${attached.length} comment(s) to ${path.resolve(filePath)}\n`;
      summary += `Author: ${authorName}\n`;
      summary += `Backup saved: ${backupPath}\n\n`;
      summary += `Attached comments:\n`;
      for (const r of attached) {
        summary += `  ✅ "${r.anchor_text}" → Comment #${r.commentId}\n`;
      }
      if (notFound.length > 0) {
        summary += `\nNot found (text not matched):\n`;
        for (const r of notFound) {
          summary += `  ❌ "${r.anchor_text}"\n`;
        }
      }
      summary += `\nDocument opened in Word.`;

      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to add comments to Word document: ${message}`);
    }
  }

  // Excel operations

  /**
   * Read default author from settings
   */
  private async getDefaultAuthor(): Promise<string> {
    try {
      const os = require('os');
      const settingsPath = path.join(AZ_AVATAR_DIR, 'settings.json');
      const settingsContent = await fs.readFile(settingsPath, 'utf-8');
      const settings = JSON.parse(settingsContent);
      return settings.defaults?.author_name || settings.defaults?.comment_author || 'Aleix Puig';
    } catch {
      return 'Aleix Puig';
    }
  }

  /**
   * Create an Excel spreadsheet from structured data
   */
  private async xlsxCreate(
    filePath: string,
    sheets: Array<{
      name: string;
      columns: Array<{ header: string; key: string; width?: number }>;
      rows: any[];
      autoFilter?: boolean;
      freezeHeader?: boolean;
    }>,
    title?: string,
    author?: string,
  ): Promise<string> {
    try {
      const ExcelJS = require('exceljs');
      const authorName = author || await this.getDefaultAuthor();

      const workbook = new ExcelJS.Workbook();
      workbook.creator = authorName;
      workbook.created = new Date();
      if (title) {
        workbook.title = title;
      }

      for (const sheetDef of sheets) {
        const worksheet = workbook.addWorksheet(sheetDef.name);

        // Set columns
        worksheet.columns = sheetDef.columns.map((col: any) => ({
          header: col.header,
          key: col.key,
          width: col.width || 15,
        }));

        // Style the header row
        const headerRow = worksheet.getRow(1);
        headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headerRow.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF4472C4' }, // Blue header
        };
        headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
        headerRow.height = 25;

        // Add data rows
        for (const row of sheetDef.rows) {
          const addedRow = worksheet.addRow(row);

          // Apply number formats if values look like currency, percentages, dates
          addedRow.eachCell((cell: any, colNumber: number) => {
            // Add borders
            cell.border = {
              top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
              left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
              bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
              right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
            };
            cell.alignment = { vertical: 'middle' };
          });
        }

        // Alternate row colors for readability
        for (let i = 2; i <= worksheet.rowCount; i++) {
          if (i % 2 === 0) {
            const row = worksheet.getRow(i);
            row.eachCell((cell: any) => {
              cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FFF2F7FB' }, // Light blue alternate rows
              };
            });
          }
        }

        // Freeze header row (default: true)
        if (sheetDef.freezeHeader !== false) {
          worksheet.views = [{ state: 'frozen', ySplit: 1 }];
        }

        // Auto-filter
        if (sheetDef.autoFilter) {
          const lastCol = String.fromCharCode(64 + sheetDef.columns.length); // A, B, C...
          worksheet.autoFilter = `A1:${lastCol}${worksheet.rowCount}`;
        }
      }

      // Save file
      const dir = path.dirname(filePath);
      await fs.mkdir(dir, { recursive: true });
      await workbook.xlsx.writeFile(filePath);

      const resolvedPath = path.resolve(filePath);
      const stats = await fs.stat(resolvedPath);

      // Open in Excel
      try {
        await execAsync(`open "${resolvedPath}"`, shellOptions());
      } catch {
        // Ignore if Excel not installed
      }

      return `Successfully created Excel spreadsheet: ${resolvedPath}\n` +
        `Size: ${(stats.size / 1024).toFixed(1)} KB\n` +
        `Sheets: ${sheets.map(s => `"${s.name}" (${s.rows.length} rows)`).join(', ')}\n` +
        `Author: ${authorName}\n` +
        `Document opened in Excel.`;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to create Excel spreadsheet: ${message}`);
    }
  }

  /**
   * Read content from an Excel spreadsheet
   */
  private async xlsxRead(filePath: string, sheetName?: string): Promise<any> {
    try {
      const ExcelJS = require('exceljs');
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(filePath);

      const result: any = {
        path: path.resolve(filePath),
        sheetCount: workbook.worksheets.length,
        sheets: [] as any[],
      };

      for (const worksheet of workbook.worksheets) {
        // Skip sheets that don't match the filter
        if (sheetName && worksheet.name !== sheetName) continue;

        const sheetData: any = {
          name: worksheet.name,
          rowCount: worksheet.rowCount,
          columnCount: worksheet.columnCount,
          columns: [] as string[],
          rows: [] as any[],
        };

        // Get header row (first row)
        const headerRow = worksheet.getRow(1);
        const headers: string[] = [];
        headerRow.eachCell((cell: any, colNumber: number) => {
          headers[colNumber - 1] = cell.text || `Column${colNumber}`;
        });
        sheetData.columns = headers;

        // Get data rows
        for (let i = 2; i <= worksheet.rowCount; i++) {
          const row = worksheet.getRow(i);
          const rowData: Record<string, any> = {};
          let hasData = false;

          row.eachCell((cell: any, colNumber: number) => {
            const header = headers[colNumber - 1] || `Column${colNumber}`;
            // Include formula if present
            if (cell.formula) {
              rowData[header] = { value: cell.value?.result || cell.value, formula: cell.formula };
            } else {
              rowData[header] = cell.value;
            }
            if (cell.value !== null && cell.value !== undefined) {
              hasData = true;
            }
          });

          if (hasData) {
            sheetData.rows.push(rowData);
          }
        }

        result.sheets.push(sheetData);
      }

      // Also generate a text summary for easy reading
      let textContent = '';
      for (const sheet of result.sheets) {
        textContent += `\n=== Sheet: ${sheet.name} (${sheet.rows.length} rows) ===\n`;
        if (sheet.columns.length > 0) {
          textContent += sheet.columns.join(' | ') + '\n';
          textContent += sheet.columns.map(() => '---').join(' | ') + '\n';
        }
        for (const row of sheet.rows) {
          const values = sheet.columns.map((col: string) => {
            const val = row[col];
            if (val && typeof val === 'object' && val.formula) {
              return `${val.value} [=${val.formula}]`;
            }
            return val !== null && val !== undefined ? String(val) : '';
          });
          textContent += values.join(' | ') + '\n';
        }
      }

      result.textContent = textContent.trim();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to read Excel spreadsheet: ${message}`);
    }
  }

  /**
   * Add comments/notes to cells in an existing Excel spreadsheet
   */
  private async xlsxAddComments(
    filePath: string,
    comments: Array<{ cell: string; text: string; sheet?: string }>,
    author?: string,
  ): Promise<string> {
    try {
      const ExcelJS = require('exceljs');
      const authorName = author || await this.getDefaultAuthor();

      // SAFETY: Always create a backup before modifying
      const backupPath = filePath + '.bak';
      const originalBuffer = await fs.readFile(filePath);
      await fs.writeFile(backupPath, originalBuffer);
      console.log(`[LocalMCP] Created backup: ${backupPath}`);

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(filePath);

      const results: Array<{ cell: string; sheet: string; status: string }> = [];

      for (const comment of comments) {
        const targetSheetName = comment.sheet || workbook.worksheets[0]?.name;
        const worksheet = workbook.getWorksheet(targetSheetName);

        if (!worksheet) {
          results.push({ cell: comment.cell, sheet: targetSheetName || 'unknown', status: 'sheet_not_found' });
          continue;
        }

        try {
          const cell = worksheet.getCell(comment.cell);
          cell.note = {
            texts: [
              { font: { bold: true, size: 9, name: 'Calibri' }, text: `${authorName}:\n` },
              { font: { size: 9, name: 'Calibri' }, text: comment.text },
            ],
            margins: {
              insetmode: 'custom',
              inset: [0.25, 0.25, 0.35, 0.25],
            },
          };
          results.push({ cell: comment.cell, sheet: worksheet.name, status: 'added' });
        } catch (cellError) {
          results.push({ cell: comment.cell, sheet: worksheet.name, status: 'failed' });
        }
      }

      // Save the file
      await workbook.xlsx.writeFile(filePath);

      // Open in Excel
      try {
        await execAsync(`open "${filePath}"`, shellOptions());
      } catch {
        // Ignore if Excel not installed
      }

      const added = results.filter(r => r.status === 'added');
      const failed = results.filter(r => r.status !== 'added');

      let summary = `Successfully added ${added.length} comment(s) to ${path.resolve(filePath)}\n`;
      summary += `Author: ${authorName}\n\n`;

      if (added.length > 0) {
        summary += `Added comments:\n`;
        for (const r of added) {
          summary += `  ✅ Cell ${r.cell} (sheet: "${r.sheet}")\n`;
        }
      }

      if (failed.length > 0) {
        summary += `\nFailed:\n`;
        for (const r of failed) {
          summary += `  ❌ Cell ${r.cell} (sheet: "${r.sheet}") — ${r.status}\n`;
        }
      }

      summary += `\nDocument opened in Excel.`;
      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to add comments to Excel spreadsheet: ${message}`);
    }
  }
  /**
   * Take a screenshot of each display using Python + macOS Core Graphics.
   * Only captures visible (on-screen) windows — no hidden windows behind others.
   * Each display is captured at full Retina resolution, then resized to 1200px wide.
   * Saved as JPEG (quality 0.7) to keep base64 payload under ~500KB per display.
   * Supports optional cropping to reduce context bloat — crop coordinates are in
   * pixels relative to the 1200px-wide resized image.
   * Safety cap: images >800KB base64 are dropped to prevent oversized API requests.
   */
  // ─── Skills tool implementations ─────────────────────────────────────────

  private async skillList(): Promise<any> {
    const catalog = this.skillsManager.getCatalog();
    const activeSkills = this.skillsManager.getActiveSkills();
    return {
      skills: catalog.map(s => ({
        ...s,
        active: activeSkills.includes(s.name),
      })),
      count: catalog.length,
      active: activeSkills,
      skillsDir: this.skillsManager.getSkillsDir(),
    };
  }

  private async skillActivate(name: string): Promise<any> {
    const result = this.skillsManager.activateSkill(name);
    if (!result) {
      throw new Error(`Skill "${name}" not found. Use skill_list to see available skills.`);
    }
    return {
      name,
      instructions: result.instructions,
      resources: result.resources,
      message: `Skill "${name}" activated. Follow the instructions above.`,
    };
  }

  private async skillReadResource(skillName: string, resourcePath: string): Promise<string> {
    const content = this.skillsManager.readResource(skillName, resourcePath);
    if (content === null) {
      throw new Error(`Resource "${resourcePath}" not found in skill "${skillName}". Check the resource path and ensure the skill exists.`);
    }
    return content;
  }

  private async skillCreate(args: {
    name: string;
    description: string;
    body: string;
    tags?: string[];
    tools?: string[];
    resources?: string[];
    version?: string;
    author?: string;
  }): Promise<any> {
    const filePath = this.skillsManager.createSkill(args.name, {
      description: args.description,
      tags: args.tags,
      tools: args.tools,
      resources: args.resources,
      version: args.version,
      author: args.author,
    }, args.body);

    return {
      message: `Skill "${args.name}" created successfully.`,
      filePath,
      skillsDir: this.skillsManager.getSkillsDir(),
    };
  }

  private async skillUpdate(args: {
    name: string;
    description?: string;
    body?: string;
    tags?: string[];
    tools?: string[];
    resources?: string[];
    version?: string;
  }): Promise<any> {
    const skill = this.skillsManager.getSkill(args.name);
    if (!skill) {
      throw new Error(`Skill "${args.name}" not found.`);
    }

    const frontmatter: any = {};
    if (args.description !== undefined) frontmatter.description = args.description;
    if (args.tags !== undefined) frontmatter.tags = args.tags;
    if (args.tools !== undefined) frontmatter.tools = args.tools;
    if (args.resources !== undefined) frontmatter.resources = args.resources;
    if (args.version !== undefined) frontmatter.version = args.version;

    const body = args.body !== undefined ? args.body : skill.body;

    const filePath = this.skillsManager.updateSkill(args.name, frontmatter, body);

    return {
      message: `Skill "${args.name}" updated successfully.`,
      filePath,
    };
  }

  private async skillDelete(name: string): Promise<any> {
    const deleted = this.skillsManager.deleteSkill(name);
    if (!deleted) {
      throw new Error(`Skill "${name}" not found.`);
    }
    return {
      message: `Skill "${name}" deleted successfully.`,
    };
  }

  // ─── Plugin marketplace tool implementations ─────────────────────────────

  private async pluginBrowse(args: { category?: string; group?: string; limit?: number }): Promise<any> {
    const result = await this.pluginManager.browse({
      category: args.category,
      group: args.group,
      limit: args.limit,
    });

    return {
      stats: result.stats,
      count: result.plugins.length,
      plugins: result.plugins.map(p => ({
        name: p.name,
        displayName: p.displayName,
        description: p.description,
        version: p.version,
        governanceGroup: p.governanceGroup,
        category: p.category,
        author: p.author.name,
        stars: p.source.stars,
        repo: p.source.repo,
        installed: this.pluginManager.isInstalled(p.name),
        components: {
          skills: p.components.skills.length,
          commands: p.components.commands.length,
          mcpServers: p.components.mcpServers.length,
          hooks: p.components.hooks.length,
        },
      })),
    };
  }

  private async pluginSearch(query: string, limit?: number): Promise<any> {
    const plugins = await this.pluginManager.search(query, limit || 10);
    return {
      query,
      count: plugins.length,
      plugins: plugins.map(p => ({
        name: p.name,
        displayName: p.displayName,
        description: p.description,
        version: p.version,
        governanceGroup: p.governanceGroup,
        category: p.category,
        author: p.author.name,
        stars: p.source.stars,
        repo: p.source.repo,
        installed: this.pluginManager.isInstalled(p.name),
        components: {
          skills: p.components.skills.map(s => s.name),
          commands: p.components.commands.map(c => c.name),
          mcpServers: p.components.mcpServers.map(m => m.name),
          hooks: p.components.hooks.length,
        },
      })),
    };
  }

  private async pluginInstall(name: string): Promise<any> {
    const installed = await this.pluginManager.install(name);

    // Register hooks from the installed plugin
    if (installed.hooks && installed.hooks.length > 0) {
      this.hooksManager.registerPluginHooks(name, installed.hooks);
    }

    const parts = [`Plugin "${name}" installed successfully.`];
    if (installed.skills.length > 0) parts.push(`Skills: ${installed.skills.join(', ')}`);
    if (installed.commands.length > 0) parts.push(`Commands: ${installed.commands.join(', ')}`);
    if (installed.mcpServers.length > 0) parts.push(`MCP servers: ${installed.mcpServers.map(s => s.name).join(', ')} (use plugin_mcp_start to launch)`);
    if (installed.hooks.length > 0) parts.push(`Hooks: ${installed.hooks.length} hook(s) registered and active`);

    return {
      message: parts.join('\n'),
      plugin: installed,
      hint: 'Installed skills are now available via skill_list and skill_activate.',
    };
  }

  private async pluginUninstall(name: string): Promise<any> {
    // Unregister hooks before removing the plugin
    this.hooksManager.unregisterPluginHooks(name);

    this.pluginManager.uninstall(name);
    return {
      message: `Plugin "${name}" uninstalled successfully. Hooks, skills, and commands removed.`,
    };
  }

  // ─── Plugin MCP server tool implementations ───────────────────────────────

  private async pluginMcpStart(
    pluginName: string,
    serverName?: string,
    envOverrides?: Record<string, string>,
  ): Promise<any> {
    // Get MCP servers for this plugin
    const servers = this.pluginManager.getPluginMcpServers(pluginName);
    if (servers.length === 0) {
      throw new Error(
        `Plugin "${pluginName}" has no MCP servers. ` +
        `Use plugin_browse or plugin_search to find plugins with MCP servers.`
      );
    }

    // If no server name specified, use the first (or only) one
    let targetServer;
    if (serverName) {
      targetServer = servers.find(s => s.name === serverName);
      if (!targetServer) {
        throw new Error(
          `MCP server "${serverName}" not found in plugin "${pluginName}". ` +
          `Available: ${servers.map(s => s.name).join(', ')}`
        );
      }
    } else if (servers.length === 1) {
      targetServer = servers[0];
    } else {
      throw new Error(
        `Plugin "${pluginName}" has ${servers.length} MCP servers. ` +
        `Please specify which one: ${servers.map(s => s.name).join(', ')}`
      );
    }

    const status = await this.mcpClientManager.startServer(pluginName, targetServer, envOverrides);

    return {
      message: `MCP server "${targetServer.name}" started successfully.`,
      server: status,
      hint: status.tools.length > 0
        ? `Discovered ${status.tools.length} tools. They are now available as mcp_* prefixed tools.`
        : 'No tools discovered. The server may not expose any tools.',
    };
  }

  private async pluginMcpStop(pluginName: string, serverName: string): Promise<any> {
    await this.mcpClientManager.stopServer(pluginName, serverName);
    return {
      message: `MCP server "${serverName}" (plugin: ${pluginName}) stopped.`,
    };
  }

  private pluginMcpStatus(): any {
    const statuses = this.mcpClientManager.getStatuses();
    if (statuses.length === 0) {
      return {
        message: 'No MCP servers are running.',
        servers: [],
        hint: 'Use plugin_mcp_start to start an MCP server from an installed plugin.',
      };
    }
    return {
      count: statuses.length,
      servers: statuses,
    };
  }

  // ─── Plugin hooks tool implementations ───────────────────────────────────

  private pluginHooksList(pluginFilter?: string): any {
    let hooks = this.hooksManager.listHooks();
    if (pluginFilter) {
      hooks = hooks.filter(h => h.pluginName === pluginFilter);
    }

    if (hooks.length === 0) {
      return {
        message: pluginFilter
          ? `No hooks registered for plugin "${pluginFilter}".`
          : 'No hooks registered. Install a plugin with hooks to get started.',
        hooks: [],
      };
    }

    return {
      count: hooks.length,
      hooks: hooks.map(h => ({
        id: h.id,
        plugin: h.pluginName,
        trigger: h.trigger,
        matcher: h.matcher,
        type: h.type,
        description: h.description,
        enabled: h.enabled ? '✅' : '❌',
      })),
    };
  }

  private pluginHooksEnable(hookId: string): any {
    const success = this.hooksManager.setHookEnabled(hookId, true);
    if (!success) {
      throw new Error(`Hook "${hookId}" not found. Use plugin_hooks_list to see available hooks.`);
    }
    return { message: `Hook "${hookId}" enabled.` };
  }

  private pluginHooksDisable(hookId: string): any {
    const success = this.hooksManager.setHookEnabled(hookId, false);
    if (!success) {
      throw new Error(`Hook "${hookId}" not found. Use plugin_hooks_list to see available hooks.`);
    }
    return { message: `Hook "${hookId}" disabled. It will not run until re-enabled.` };
  }

  // === A2A Agent-to-Agent Tool Implementations ===

  private async a2aDiscoverAgents(startPort?: number, count?: number): Promise<string> {
    try {
      const agents = await this.a2aClient.scanLocalAgents(startPort || 7860, count || 10);
      if (agents.length === 0) {
        return 'No A2A agents found on scanned ports.';
      }
      const summary = agents.map(a => {
        const skills = a.card.skills.map(s => `  - ${s.name}: ${s.description}`).join('\n');
        return `**${a.card.name}** (${a.url})\n${a.card.description}\nSkills:\n${skills}`;
      }).join('\n\n');
      return `Found ${agents.length} agent(s):\n\n${summary}`;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to discover agents: ${msg}`);
    }
  }

  private async a2aGetAgentCard(url: string): Promise<string> {
    try {
      const agent = await this.a2aClient.discover(url);
      return JSON.stringify(agent.card, null, 2);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to get agent card from ${url}: ${msg}`);
    }
  }

  private async a2aSendMessage(url: string, message: string): Promise<string> {
    try {
      const task = await this.a2aClient.sendMessage(url, message);
      const responseText = A2AClient.extractResponseText(task);

      // Get the remote agent's name (from cache or extract from URL)
      let senderName = 'Remote Agent';
      const cached = this.a2aClient.getCachedAgent(url);
      if (cached) {
        senderName = cached.card.name;
      } else {
        // Try to discover the agent to get their name
        try {
          const agent = await this.a2aClient.discover(url);
          senderName = agent.card.name;
        } catch {
          // Fall back to URL-based name
          senderName = url.replace(/^https?:\/\//, '');
        }
      }

      // Emit the response as an incoming A2A message in the chat UI
      // Include senderUrl so the user can reply back (starts a new A2A conversation)
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        const a2aPayload = {
          senderName,
          text: responseText,
          type: 'incoming' as const,
          senderUrl: url,
          // No taskId — this is a response, not a pending task
        };
        this.mainWindow.webContents.send('a2a-message', a2aPayload);
      }

      return `Message delivered to ${senderName}. Their response has been displayed in the chat as a styled A2A message. Do NOT repeat or summarize their response — the user can already see it.`;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to send message to ${url}: ${msg}`);
    }
  }

  private async a2aGetTask(url: string, taskId: string): Promise<string> {
    try {
      const task = await this.a2aClient.getTask(url, taskId);
      const responseText = A2AClient.extractResponseText(task);
      return JSON.stringify({
        taskId: task.id,
        state: task.status.state,
        response: responseText,
      }, null, 2);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to get task ${taskId} from ${url}: ${msg}`);
    }
  }

  private async takeScreenshot(crop?: { x: number; y: number; width: number; height: number }, displayIndex?: number): Promise<any> {
    try {
      const images: string[] = [];
      const tmpDir = '/tmp/az-avatar-screenshots';
      // __dirname is dist/main/tools/ at runtime, so go up 3 levels to project root
      const scriptPath = path.join(__dirname, '../../../scripts/screenshot.py');

      // Build crop arg for Python script: "x,y,w,h" or "none"
      const cropArg = crop ? `${crop.x},${crop.y},${crop.width},${crop.height}` : 'none';

      // Try Python Core Graphics script first (accurate visible-only capture)
      // Width=1200, JPEG quality=0.7 to keep base64 payload under ~500KB per display
      try {
        const { stdout } = await execAsync(`python3 "${scriptPath}" "${tmpDir}" 1200 0.7 ${cropArg}`, shellOptions());
        const result = JSON.parse(stdout.trim());

        if (result.displays && result.displays.length > 0) {
          // Filter to specific display if requested
          const displays = displayIndex !== undefined
            ? result.displays.filter((_: any, i: number) => i === displayIndex)
            : result.displays;

          for (const display of displays) {
            try {
              const imageBuffer = await fs.readFile(display.path);
              const base64 = imageBuffer.toString('base64');
              const mimeType = display.path.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
              images.push(`data:${mimeType};base64,${base64}`);
              await fs.unlink(display.path).catch(() => {});
            } catch {
              // Skip failed reads
            }
          }
        }
      } catch (pythonErr) {
        console.warn('[Screenshot] Python script failed, will try screencapture fallback:', pythonErr);
      }

      // Fallback: if Python script failed or produced no images, use screencapture
      if (images.length === 0) {
        await fs.mkdir(tmpDir, { recursive: true });
        const tmpPath = `${tmpDir}/fallback.jpg`;
        // -x = no sound, -t jpg = JPEG format
        await execAsync(`screencapture -x -t jpg "${tmpPath}"`, shellOptions());
        const imageBuffer = await fs.readFile(tmpPath);
        const base64 = imageBuffer.toString('base64');
        images.push(`data:image/jpeg;base64,${base64}`);
        await fs.unlink(tmpPath).catch(() => {});
      }

      // Safety: cap total base64 size to prevent oversized API requests
      // Each image data URL should be under ~800KB; skip any that are too large
      const MAX_IMAGE_SIZE = 800_000; // ~800KB per image
      const safeImages = images.filter(img => {
        if (img.length > MAX_IMAGE_SIZE) {
          console.warn(`[Screenshot] Skipping oversized image (${(img.length / 1024).toFixed(0)}KB > ${(MAX_IMAGE_SIZE / 1024).toFixed(0)}KB limit)`);
          return false;
        }
        return true;
      });

      if (safeImages.length === 0) {
        return {
          __image: false,
          text: 'Screenshot captured but image was too large to include. The screenshot was taken at the current screen resolution.',
        };
      }

      // Return multiple images
      const cropHint = crop ? '' : ' To reduce context, call take_screenshot again with crop coordinates (x, y, width, height in pixels relative to this 1200px-wide image) to capture only the region of interest.';
      if (safeImages.length === 1) {
        return {
          __image: true,
          text: `Screenshot captured (1 display).${cropHint}`,
          imageDataUrl: safeImages[0],
        };
      } else {
        return {
          __images: true,
          text: `Screenshots captured (${safeImages.length} displays).${cropHint}`,
          imageDataUrls: safeImages,
        };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to take screenshot: ${message}`);
    }
  }

  /**
  /**
   * Speak text aloud using macOS say command (text-to-speech).
   * Kills any currently speaking process first to prevent overlapping speech.
   */
  async speak(text: string, voice?: string, rate?: number): Promise<any> {
    const selectedVoice = voice || 'Daniel';
    const selectedRate = rate || 175;

    // Kill any currently speaking process first to prevent overlapping speech
    try {
      await execAsync('killall say 2>/dev/null || true', shellOptions());
    } catch {
      // Ignore if no say process running
    }

    // Sanitize text for shell: escape single quotes
    const sanitizedText = text.replace(/'/g, "'\\''" );

    // Wait for speech to complete before returning (prevents overlapping speech)
    const cmd = `say -v "${selectedVoice}" -r ${selectedRate} '${sanitizedText}'`;
    try {
      await execAsync(cmd, shellOptions());
    } catch (err: any) {
      // say returns error when killed (by next speak call), that's OK
      if (!err.killed && err.code !== null) {
        console.error(`[Speak] Error: ${err.message}`);
      }
    }

    return {
      text: `Spoke: "${text.substring(0, 100)}${text.length > 100 ? '...' : ''}"`,
    };
  }

}
