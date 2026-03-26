# Release Notes

## v0.6.0 — "The Agent Infrastructure Release" (2025-06-01)

A major release focused on agent infrastructure, voice experience, developer tooling, and workspace reliability. 80+ commits since v0.5.1.

### 🎙️ Voice — Chirp 3 HD TTS
- **Google Chirp 3 HD voices** — replaced macOS `say` with high-quality neural TTS via AI Gateway
- **30 voice catalog** — choose from 30 verified Chirp 3 HD voices in the new voice selector UI
- **Per-message speak button** — click to hear any message read aloud on demand
- **LLM-powered summarization** — messages are summarized before TTS for natural, concise speech
- **Per-block pipelined playback** — long responses are chunked and streamed block-by-block
- **Instant stop** — audio stops immediately when voice mode is toggled off
- **No dual overlap** — generation counter + AbortController prevent voice collision

### 🔌 Plugin Marketplace
- **Marketplace browser** — browse, search, install, and uninstall plugins from [Pluginfish](https://pluginfish.com)
- **MCP server spawning** — installed plugins can spawn MCP servers with dynamic tool discovery
- **Plugin hooks system** — intercept tool calls for validation, logging, or custom actions
- **Marketplace button** in the header bar for quick access

### 📓 Jupyter Notebooks
- **Syntax highlighting** — PrismJS highlighting during code cell editing
- **Collapsible outputs** — fold/unfold cell outputs to reduce visual clutter
- **Copy output button** — one-click copy on cell outputs
- **Reliable `setCwd`** — ref-based filePath with retry logic ensures kernel working directory is always correct
- **`sys.path` preamble** — prepended to every cell execution for reliable module imports
- **`executeCode` awaits completion** — kernel calls properly resolve before continuing

### 🗂️ Workspace Improvements
- **Auto-refresh navigator** — workspace files watched for external changes (no restart needed)
- **Inline rename** — double-click or right-click → Rename tasks and projects in-place
- **Drag and drop** — move tasks between projects by dragging in the navigator
- **Selected task highlight** — active task highlighted in blue
- **Editor tab ownership** — tabs stamped with `ownerTaskId` for per-task persistence
- **Auto-promote** — tasks move from To Do → In Progress on first message
- **Attention indicator** — orange blink when tasks are waiting for user input (10s duration)

### 🌿 Git Worktree Integration
- **Auto-create worktrees** — tasks in git-linked projects get isolated worktrees automatically
- **Auto-cleanup** — worktrees removed when tasks complete
- **Auto-symlink `node_modules`** — worktrees share the main repo's node_modules
- **Worktree CWD enforcement** — task-linked tool calls execute in the correct worktree
- **Branch badge** — task headers show the active worktree branch

### 🤖 Agent-to-Agent (A2A)
- Full A2A server running on configurable port (default 7860)
- Agent Card published at `/.well-known/agent.json`
- 4 tools: discover, get card, send message, get task status

### 📊 Smart Context Management
- **Context breakdown popup** — real-time, auto-refreshing breakdown of context usage
- **Per-conversation tracking** — context indicator and breakdown track per conversation
- **`MAX_PAYLOAD_SIZE` derived from model constants** — no more hardcoded limits
- **GPT/Gemini compatibility** — `tool_calls` detection, `stream_options` guard, `max_completion_tokens`

### 🔐 Authentication & Security
- **JWT token auto-renewal** — proactive timer + reactive 401 fallback
- **Automated SSO** — Azure AD ID token for AI Gateway
- **First-run disclaimer** — consent dialog on initial launch

### 🎓 Tutorial
- **Chapter 0** — Vision & Architecture added to the interactive tutorial
- **Tutorial button** — only shown on first run after SSO

### 🐛 Fixes & Reliability
- Unicode mojibake repair (UTF-8 decoded as cp1252) in task cards, messages, and editor
- Stream auto-retry with progressive `max_tokens` reduction
- File lock manager prevents concurrent writes
- Voice settings gear button unclickable due to missing `-webkit-app-region: no-drag`
- Notebook filePath preserved in task tab save/restore
- Context indicator passes `conversationId` to all instances
- Removed screenshot functionality to reduce context bloat

### 🏗️ CI/CD
- **GitHub Actions workflow** — automated macOS (arm64 + x64) and Windows builds
- Triggered on version tags (`v*`) or manual dispatch
- Artifacts: `.dmg` (arm64/x64), `.zip` (arm64/x64), Windows Setup `.exe`

---

## v0.5.1 (2025-05-15)

- Git graph visualization skill
- PDF viewer component
- Workspace navigator with projects & tasks
- RAG indexing and search (BM25)
- SharePoint integration
- Skills system with built-in and personal skills

## v0.5.0 (2025-05-01)

- Initial public release
- AI chat with Claude via AI Gateway
- Memory system (long-term + per-conversation)
- File, git, shell tools
- Word & Excel document creation
- Outlook email integration
- Voice input (Whisper)
- Artifact editor with multi-tab support
