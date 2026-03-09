# Tool Architecture

AZ-Avatar uses a hybrid tool execution model combining local tools and MCP (Model Context Protocol) tools.

## Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│                    Tool Discovery                        │
│  ┌──────────────────┐       ┌─────────────────────────┐│
│  │   Local Tools    │       │     MCP Tools          ││
│  │  (5 built-in)    │   +   │  (from TrueFoundry)     ││
│  └──────────────────┘       └─────────────────────────┘│
└─────────────────────────────────────────────────────────┘
                            │
                            ▼
                    Tool Execution Router
                            │
              ┌─────────────┴─────────────┐
              ▼                           ▼
      ┌──────────────┐           ┌──────────────────┐
      │ Local Tools  │           │   MCP Gateway    │
      │  (Electron)  │           │ (TrueFoundry)    │
      └──────────────┘           └──────────────────┘
```

## Local Tools

These tools execute directly in the Electron main process with full filesystem and CLI access:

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

## MCP Tools

MCP tools are configured in the TrueFoundry control plane and discovered dynamically at runtime. Examples include:
- Web search and browsing
- Database queries
- API integrations
- Enterprise-specific tools

## Tool Execution Flow

1. **Discovery Phase** (on app startup):
   - Local tools are always available (built-in)
   - MCP tools are discovered from TrueFoundry gateway
   - All tools are combined and presented to the LLM

2. **Execution Phase** (when LLM calls a tool):
   - Tool name is checked against local tools
   - If local: Execute directly in Electron main process
   - If MCP: Execute via TrueFoundry gateway with session ID

3. **Result Handling**:
   - Results are formatted and sent back to the LLM
   - LLM continues the agentic loop until task completion

## Security Considerations

### Local Tools
- Run with full filesystem access of the Electron app
- No sandbox restrictions
- Command execution has same privileges as the app
- **Recommendation**: Consider adding user confirmation for sensitive operations

### MCP Tools
- Execute remotely via TrueFoundry gateway
- Subject to gateway authentication and authorization
- Enterprise-controlled tool access policies

## Adding New Local Tools

To add a new local tool:

1. Add tool definition to `LocalToolExecutor.getLocalTools()` in `src/main/tools/local-tools.ts`
2. Implement execution logic in a private method
3. Add case to `executeTool()` switch statement
4. Rebuild the app

Example:
```typescript
{
  name: 'my_tool',
  description: 'Description of what the tool does',
  input_schema: {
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

- `src/main/tools/local-tools.ts` - Local tool definitions and executor
- `src/main/tools/discovery.ts` - Tool discovery service (MCP + local)
- `src/main/index.ts` - Tool execution router and agentic loop
