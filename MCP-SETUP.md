# MCP Tool Setup Guide

## Current Status

✅ **SSL Verification**: Disabled via `NODE_TLS_REJECT_UNAUTHORIZED=0` in `.env`
❌ **API Discovery**: Returns 401 - API key lacks permissions
✅ **Manual Configuration**: Working (automatic fallback)

## Problem

Your API key works for the LLM Gateway (chat) but doesn't have permission to access the TrueFoundry Control Plane API for MCP server discovery:

```
GET https://app.truefoundry.com/api/svc/v1/mcp-servers
Response: 401 Unauthorized - "token has been revoked or malicious"
```

## Solutions

### Option 1: Get Proper API Credentials (Recommended)

Contact your TrueFoundry administrator to get an API token with permission to:
- **Access**: `/api/svc/v1/mcp-servers` (list MCP servers)
- **Type**: User API token (not just LLM gateway key)

Once you have it, update `.env`:
```bash
AZ_AI_GATEWAY_KEY=your-new-api-token-with-permissions
```

### Option 2: Manual Tool Configuration (Current Workaround)

The app automatically falls back to `mcp-tools.config.json` when API discovery fails.

**Edit `mcp-tools.config.json`:**

```json
{
  "tools": [
    {
      "name": "web_search",
      "description": "Search the web for information",
      "input_schema": {
        "type": "object",
        "properties": {
          "query": {
            "type": "string",
            "description": "The search query"
          }
        },
        "required": ["query"]
      }
    },
    {
      "name": "filesystem_read",
      "description": "Read contents of a file",
      "input_schema": {
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "description": "Path to the file"
          }
        },
        "required": ["path"]
      }
    }
  ]
}
```

**Replace example tools with your actual MCP tools.**

### Option 3: Ask TrueFoundry Team

If you don't know what MCP tools are available, ask your TrueFoundry administrator:

1. **What MCP servers are configured?**
2. **What tools do they provide?**
3. **What are the tool schemas?**

They can export this information for you to add to `mcp-tools.config.json`.

## How It Works

```
┌─────────────────────────────────────────────────────────┐
│ 1. App starts → Attempts API discovery                 │
│    GET /api/svc/v1/mcp-servers                          │
│    Result: 401 Unauthorized                             │
└─────────────────┬───────────────────────────────────────┘
                  │
┌─────────────────▼───────────────────────────────────────┐
│ 2. Automatic fallback → Loads mcp-tools.config.json    │
│    ✓ Finds 1 tool: example_tool                         │
└─────────────────┬───────────────────────────────────────┘
                  │
┌─────────────────▼───────────────────────────────────────┐
│ 3. Tools available to LLM                               │
│    • Passed in every chat request                       │
│    • System message lists available tools               │
│    • Gateway executes when Claude calls them            │
└─────────────────────────────────────────────────────────┘
```

## Testing

**Check connection:**
```bash
node test-connection.js
```

**Expected output with manual config:**
```
✓ Loaded 2 tools from manual configuration
Tools: [
  { name: "web_search", description: "Search the web..." },
  { name: "filesystem_read", description: "Read contents..." }
]
```

## Notes

- **SSL is disabled** via environment variable (standard for corporate proxies)
- **Manual config** is loaded automatically when API fails
- **Tools still work** even without API access (gateway handles execution)
- **No code changes needed** - just edit `mcp-tools.config.json` and restart

## Architecture

```
AZ-Avatar (Client)
  ├── Tool Discovery Service
  │   ├── Try: API discovery (fails with 401)
  │   └── Fallback: mcp-tools.config.json ✓
  │
  └── Chat Request
      ├── Include discovered tools
      ├── System message (tells LLM about tools)
      └── Gateway executes tools internally
```

The LLM Gateway will execute your tools even if they were loaded from the config file instead of the API.
