# MCP Tool Setup Guide

## Configuration

All configuration is in `~/.az-avatar/settings.json`:

```json
{
  "user": {
    "name": "Your Name",
    "id": "your-id"
  },
  "avatar": {
    "name": "George"
  },
  "role": "Your Role",
  "organisation": "Your Organisation",
  "AI Gateway": {
    "AI Gateway URL": "https://your-ai-gateway-url",
    "AI Gateway Key": "your-api-key-here",
    "AI Model": "anthropic/claude-sonnet-4-20250514"
  }
}
```

Copy `settings.example.json` to `~/.az-avatar/settings.json` and fill in your values.

## How It Works

```
AZ-Avatar (Client)
  ├── Tool Discovery Service
  │   ├── Local tools (filesystem, git, Office docs, etc.)
  │   └── Remote MCP tools (via AI Gateway)
  │
  └── Chat Request
      ├── Include discovered tools
      ├── System prompt (settings + memory + skills)
      └── AI Gateway routes to LLM
```

## Notes

- **SSL**: `NODE_TLS_REJECT_UNAUTHORIZED=0` is set programmatically for corporate proxies
- **Local tools** run in-process (no external MCP servers needed)
- **Remote tools** are routed through the AI Gateway
