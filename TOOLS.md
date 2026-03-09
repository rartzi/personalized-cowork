# Tool Architecture

AZ-Avatar uses a unified MCP (Model Context Protocol) architecture for all tools.

## Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│                    Tool Discovery                        │
│  ┌──────────────────┐       ┌─────────────────────────┐│
│  │  Local MCP       │       │   Remote MCP Tools      ││
│  │  Server Tools    │   +   │  (from TrueFoundry)     ││
│  │  (20 built-in)   │       │                         ││
│  └──────────────────┘       └─────────────────────────┘│
└─────────────────────────────────────────────────────────┘
                            │
                            ▼
                    Tool Execution Router
                            │
              ┌─────────────┴─────────────┐
              ▼                           ▼
      ┌──────────────┐           ┌──────────────────┐
      │ Local MCP    │           │  Remote MCP      │
      │ Server       │           │  Gateway         │
      │ (in-process) │           │ (TrueFoundry)    │
      └──────────────┘           └──────────────────┘
```

## Local MCP Server Tools

All local tools now follow MCP protocol patterns. The local MCP server runs in-process within the Electron main process and provides filesystem operations, CLI execution, artifact editor integration, git repository management, and code editing capabilities:

### 1. `read_file`
Read contents of a local file.

**Parameters:**
- `path` (string, required): File path to read

**Example:**
```json
{
  "path": "/Users/username/document.txt"
}
```

### 2. `write_file`
Write content to a local file. Creates directories as needed.

**Parameters:**
- `path` (string, required): File path to write
- `content` (string, required): Content to write

**Example:**
```json
{
  "path": "/Users/username/output.txt",
  "content": "Hello, world!"
}
```

### 3. `list_directory`
List files and directories in a path.

**Parameters:**
- `path` (string, optional): Directory path (defaults to current directory)

**Example:**
```json
{
  "path": "/Users/username/Documents"
}
```

**Returns:**
```json
{
  "path": "/Users/username/Documents",
  "items": [
    { "name": "file.txt", "type": "file", "path": "/Users/username/Documents/file.txt" },
    { "name": "folder", "type": "directory", "path": "/Users/username/Documents/folder" }
  ],
  "count": 2
}
```

### 4. `execute_command`
Execute a shell command.

**Parameters:**
- `command` (string, required): Shell command to execute
- `cwd` (string, optional): Working directory

**Example:**
```json
{
  "command": "ls -la",
  "cwd": "/Users/username"
}
```

**Returns:**
```json
{
  "stdout": "file listing...",
  "stderr": "",
  "command": "ls -la",
  "success": true
}
```

### 5. `get_file_info`
Get metadata about a file or directory.

**Parameters:**
- `path` (string, required): File or directory path

**Example:**
```json
{
  "path": "/Users/username/document.txt"
}
```

**Returns:**
```json
{
  "path": "/Users/username/document.txt",
  "size": 1024,
  "type": "file",
  "created": "2024-01-01T00:00:00.000Z",
  "modified": "2024-01-02T00:00:00.000Z",
  "accessed": "2024-01-03T00:00:00.000Z",
  "permissions": "644"
}
```

### 6. `set_editor_content`
Set content and title in the artifact editor pane.

**Parameters:**
- `content` (string, required): Content to display
- `title` (string, optional): Document title

**Example:**
```json
{
  "content": "# Hello\n\nWorld",
  "title": "My Document"
}
```

### 7. `get_editor_content`
Get current content and title from the artifact editor.

**Returns:**
```json
{
  "content": "# Hello\n\nWorld",
  "title": "My Document",
  "contentLength": 14,
  "truncated": false
}
```

### 8. `append_editor_content`
Append content to the existing editor content.

**Parameters:**
- `content` (string, required): Content to append

### 9. `save_editor_to_file`
Save current editor content to a file.

**Parameters:**
- `path` (string, required): File path to save to

### Git Operations

#### 10. `git_status`
Get current git repository status.

**Parameters:**
- `cwd` (string, optional): Working directory

**Returns:**
```json
{
  "files": [
    { "status": "M ", "path": "file.ts" },
    { "status": "??", "path": "newfile.ts" }
  ],
  "summary": "...",
  "clean": false
}
```

#### 11. `git_diff`
Show changes between commits or working tree.

**Parameters:**
- `path` (string, optional): Specific file to diff
- `staged` (boolean, optional): Show staged changes
- `cwd` (string, optional): Working directory

#### 12. `git_add`
Stage files for commit.

**Parameters:**
- `paths` (array of strings, required): File paths to stage
- `cwd` (string, optional): Working directory

#### 13. `git_commit`
Create a commit with staged changes.

**Parameters:**
- `message` (string, required): Commit message
- `cwd` (string, optional): Working directory

#### 14. `git_log`
Show commit history.

**Parameters:**
- `maxCount` (number, optional): Maximum commits (default: 10)
- `oneline` (boolean, optional): Compact format
- `cwd` (string, optional): Working directory

#### 15. `git_branch`
List, create, or delete branches.

**Parameters:**
- `action` (string, optional): 'list', 'create', or 'delete' (default: 'list')
- `name` (string, optional): Branch name (for create/delete)
- `cwd` (string, optional): Working directory

#### 16. `git_checkout`
Switch branches or restore files.

**Parameters:**
- `target` (string, required): Branch name or file path
- `createBranch` (boolean, optional): Create new branch (-b)
- `cwd` (string, optional): Working directory

### Code Editing Operations

#### 17. `search_in_file`
Search for patterns in a file with line numbers.

**Parameters:**
- `path` (string, required): File to search
- `pattern` (string, required): Search pattern (regex supported)
- `caseSensitive` (boolean, optional): Case sensitive search

**Returns:**
```json
{
  "path": "/full/path/to/file.ts",
  "pattern": "function.*\\(",
  "totalMatches": 5,
  "matches": [
    { "line": 10, "content": "function foo() {", "matches": ["function foo("] }
  ]
}
```

#### 18. `replace_in_file`
Find and replace text in a file.

**Parameters:**
- `path` (string, required): File to modify
- `search` (string, required): Text/pattern to find
- `replace` (string, required): Replacement text
- `regex` (boolean, optional): Treat search as regex
- `all` (boolean, optional): Replace all occurrences (default: true)

**Returns:**
```json
{
  "path": "/full/path/to/file.ts",
  "replacements": 3,
  "message": "Replaced 3 occurrence(s)"
}
```

#### 19. `insert_at_line`
Insert content at a specific line number.

**Parameters:**
- `path` (string, required): File to modify
- `line` (number, required): Line number to insert at (1-based)
- `content` (string, required): Content to insert

#### 20. `delete_lines`
Delete a range of lines from a file.

**Parameters:**
- `path` (string, required): File to modify
- `startLine` (number, required): Start line (1-based, inclusive)
- `endLine` (number, required): End line (1-based, inclusive)

## Remote MCP Tools

Remote MCP tools are configured in the TrueFoundry control plane and discovered dynamically at runtime via the MCP protocol. Examples include:
- Web search and browsing
- Database queries
- API integrations
- Enterprise-specific tools

All tools (both local and remote) follow the same MCP protocol interface, providing a unified tool execution model.

## Tool Execution Flow

1. **Discovery Phase** (on app startup):
   - Local MCP server provides 20 built-in tools via `tools/list` method
     - 5 filesystem tools (read, write, list, info, command execution)
     - 4 artifact editor tools (set, get, append, save)
     - 7 git operations (status, diff, add, commit, log, branch, checkout)
     - 4 code editing tools (search, replace, insert, delete)
   - Remote MCP tools are discovered from TrueFoundry gateway via MCP protocol
   - All tools are combined and presented to the LLM

2. **Execution Phase** (when LLM calls a tool):
   - Tool name is checked against local MCP server tools
   - If local: Execute via local MCP server `tools/call` method (in-process)
   - If remote: Execute via TrueFoundry MCP gateway with session ID

3. **Result Handling**:
   - Results follow MCP protocol format
   - Results are formatted and sent back to the LLM
   - LLM continues the agentic loop until task completion

## Security Considerations

### Local MCP Server
- Runs in-process within Electron main process
- Has full filesystem access within the app's permissions
- No sandbox restrictions
- Command execution has same privileges as the app
- **Recommendation**: Consider adding user confirmation for sensitive operations

### Remote MCP Tools
- Execute remotely via TrueFoundry gateway
- Subject to gateway authentication and authorization
- Enterprise-controlled tool access policies
- Network communication secured via HTTPS and JWT tokens

## Adding New Local Tools

To add a new local tool:

1. Add tool definition to `listTools()` method in `src/main/tools/local-mcp-server.ts`
2. Implement execution logic in a private method
3. Add case to `callTool()` switch statement
4. Rebuild the app

Example:
```typescript
// In listTools() array:
{
  name: 'my_tool',
  description: 'Description of what the tool does',
  inputSchema: {  // Note: camelCase for MCP protocol
    type: 'object',
    properties: {
      param1: {
        type: 'string',
        description: 'Parameter description',
      },
    },
    required: ['param1'],
  },
}

// In callTool() switch:
case 'my_tool':
  return this.myTool(args.param1 as string);

// Private implementation method:
private async myTool(param1: string): Promise<any> {
  // Implementation here
}
```

## Manual Tool Configuration

If MCP discovery fails (network issues, SSL problems), tools can be manually configured in `mcp-tools.config.json`:

```json
{
  "tools": [
    {
      "name": "example_tool",
      "description": "Example MCP tool",
      "input_schema": {
        "type": "object",
        "properties": {
          "query": {
            "type": "string",
            "description": "Query parameter"
          }
        },
        "required": ["query"]
      }
    }
  ]
}
```

Local tools are always included, even in manual configuration mode.

## Implementation Files

- `src/main/tools/local-mcp-server.ts` - Local MCP server with built-in tools
- `src/main/tools/discovery.ts` - Tool discovery service (local + remote MCP)
- `src/main/index.ts` - Tool execution router and agentic loop

## MCP Protocol

All tools follow the MCP (Model Context Protocol) specification:
- **Tool Discovery**: `tools/list` method returns available tools
- **Tool Execution**: `tools/call` method executes a tool with arguments
- **Schema Format**: Uses `inputSchema` (camelCase) for tool parameters
- **Session Management**: `initialize` method establishes session

This unified protocol simplifies the architecture and makes it easier to add new tools, whether local or remote.
