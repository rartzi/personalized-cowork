# AZ-Avatar

**Your personal AI agent. Owned by you.**

AZ-Avatar is a local-first AI assistant built as an Electron desktop app. It connects to Claude (Anthropic) via an AI Gateway and gives you a personal agent with persistent memory, extensible skills, and deep integration with your desktop tools — all running on your machine.

> *"Chat is work. And the agent is yours."*

---

## The Vision

**AZ-Avatar is your representation in the Agentic Enterprise.**

The company operates as a unified AI-native organization where all work — across departments, functions, and systems — is orchestrated by interconnected agents. Human workers interact with this enterprise-wide intelligence through a single conversational interface: their Avatar.

```mermaid
graph TD
    subgraph Enterprise["THE ENTERPRISE"]
        F["Finance Agent"]
        H["HR Agent"]
        L["Legal Agent"]
        E["Eng Agent"]
        More["..."]
        A2A["A2A Protocol"]
        F --> A2A
        H --> A2A
        L --> A2A
        E --> A2A
    end
    A2A --> AZ["AZ-Avatar (Your AI)"]
    AZ --> HW["Human Worker"]
```

### Core Principles

- **Chat is work** — every task, request, query, or collaboration happens through conversation
- **The AI understands intent**, routes to the right agents, executes actions, and returns results as interactive artifacts
- **Two UI elements**: the Chat Stream (conversation) and the Artifact Editor (interactive work products)
- **Transparent orchestration** — you see which agents are involved and what they're doing
- **You own your agent** — it runs locally, your data stays on your machine, your skills make *you* more valuable

---

## Features

### 💬 AI Chat
- Powered by Claude (Anthropic) via AI Gateway with streaming responses
- **Model picker** — switch AI models on-the-fly from the header dropdown
- Persistent conversation history stored locally
- Two-tier memory system (long-term + per-conversation distilled memory)
- **First-run disclaimer dialog** — informed consent before first use

### 🧠 Memory System
- **Long-term memory** — indexed knowledge base that persists across all sessions (`~/.az-avatar/long-term-memory/`)
  - `long-term-memory.md` — index file, always loaded into context
  - Topic files — loaded on demand via `read_file`
- **Per-conversation distilled memory** — each conversation gets its own `<id>-distilled.md` file
  - AI proactively saves key decisions, progress, and context
  - Loaded automatically when conversation resumes
- **Sliding window** — only last 40 messages sent to LLM (configurable via `CONTEXT_WINDOW_MESSAGES`)
- **Full history preserved** — all messages stored locally in `<id>-history.json` for the UI

### 📁 File & Code Tools
- Read, write, search, and modify files with line-level precision
- Execute shell commands
- Full git operations (status, diff, add, commit, log, branch, checkout)

### 📄 Document Creation
- **Word** (.docx) — headings, tables, lists, styled text, images, review comments
- **Excel** (.xlsx) — multi-sheet, formulas, formatting, auto-filters, cell comments
- **PDF** — read, merge, split, watermark, encrypt, OCR (via skill)
- **PowerPoint** (.pptx) — create and edit presentations (via skill)

### 📧 Outlook Integration
- Read inbox, search emails
- Send emails and create drafts
- Create calendar events
- Authenticated via Microsoft Graph API (device code flow)

### 📂 SharePoint Integration
- List and search SharePoint sites
- Browse document libraries and folders
- Download and upload files
- Search across SharePoint content
- Authenticated via same Microsoft Graph API session

### 🗣️ Voice Mode
- Speech-to-text input (local Whisper model)
- **Google Chirp 3 HD TTS** — high-quality neural text-to-speech via AI Gateway
- **30-voice catalog** — choose from 30 verified voices in the voice selector UI
- **Per-message speak button** — click any message to hear it read aloud
- **LLM-powered summarization** — messages summarized for natural, concise speech
- **Per-block pipelined playback** — long responses streamed block-by-block
- Conversational mode for hands-free operation

### 📝 Artifact Editor
- Built-in multi-tab editor panel
- Renders HTML, Markdown, Mermaid diagrams, code, PNG, SVG, and PDF
- **LaTeX math rendering** — inline `$...$` and block `$$...$$` in both editor and chat
- **Prism syntax highlighting** — fenced code blocks rendered with full syntax colours
- Markdown and HTML files open in preview mode by default
- **External URL embedding** — load websites directly in editor tabs via iframe
- **Resizable panels** — drag the horizontal divider between chat and editor
- **Tabs per entity** — each task, project, and conversation gets its own editor tabs
- **Persistent tabs** — editor state survives app restarts (stored in localStorage)
- Save directly to files from the editor

### 📓 Jupyter Notebook Environment
- Integrated notebook execution with managed Jupyter kernel
- Python code cells with full execution and output display
- Markdown cells with rendering (double-click to edit)
- Syntax highlighting via PrismJS with AZ purple theme
- Automatic kernel lifecycle management with retry logic

### 📊 Git Graph Visualization
- Built-in skill for interactive git commit history
- Color-coded commits by type (feat, fix, refactor, etc.)
- Branch labels, tags, and click-to-copy commit hashes
- Rendered as interactive HTML in the editor

### 📋 Workspace — Projects & Tasks
- Built-in project and task management with a **Navigator sidebar**
- **Projects** organize related tasks with their own description, plan, and resources
- **Tasks** have goals, step checklists, resources, and status tracking (To Do → In Progress → Done → Blocked)
- **Project subdirectories** — each project gets its own folder; project tasks are stored alongside the project file
- **Inline rename** — double-click or right-click → Rename to edit task/project titles in-place
- **Drag and drop** — move tasks between projects by dragging in the navigator
- **Context linking** — conversations are linked to tasks/projects; header bars show active context
- **Auto-promote** — tasks automatically move from To Do → In Progress on first message
- **Status management** — right-click context menu, click-to-toggle status icons, or use header dropdowns
- **Spinning indicator** — navigator shows a spinner for conversations that are actively streaming
- **Archive section** — completed tasks and projects move to a collapsible archive in the navigator
- **Fold/unfold persistence** — navigator section states survive app restarts
- **Standalone tasks** — tasks without a project live in the flat `tasks/` directory
- **Task folders** — each task gets its own folder for persistent editor tabs and artifact storage
- **Task context injection** — active task context is injected into the system prompt automatically
- **Auto-trigger task-resolution skill** — structured methodology activates when working on tasks
- **Auto-refresh editor** — editor tabs refresh when task/project files are updated on disk
- All data stored as Markdown files in `~/.az-avatar/projects/` and `~/.az-avatar/tasks/`


### ⚡ Smart Context Management
- **Auto-continue** — responses that hit the 16,384 token limit auto-resume seamlessly
- **Background streaming** — AI keeps generating when you switch conversations
- **Context window indicator** — clickable circle in the header showing context usage with detailed breakdown
- **Context reset** — one-click button to reset context when approaching limits
- **Tiered context trimming** — aggressive tool-result trimming (Layer 2) with softer message trimming (Layer 3)
- **Progressive tool disclosure** — compact skill catalog in system prompt, parameter descriptions stripped to save tokens
- **Real payload measurement** — context indicator uses actual JSON payload size, not estimates
- **Chars-per-token calibration** — uses trimmed messages for accurate token counting
- **Auto-generated titles** — conversation titles derived from first exchange

### 🛡️ Reliability & Safety
- **Stream auto-retry** — automatic retry on stream disconnection (TypeError: terminated)
- **Progressive max_tokens reduction** — reduces output limit on retries to avoid repeated failures
- **Fallback strategies** — graceful recovery when all stream retries are exhausted
- **Send/stop button sync** — button accurately reflects streaming state per conversation
- **File lock manager** — prevents concurrent file writes to the same path
- **Resilient shell execution** — fallback strategies prevent ENOENT retry loops
- **Pre-dev port check** — detects stale processes blocking ports before startup
- **Layout persistence** — panel widths and visibility survive app restarts


### 🤖 Agent-to-Agent (A2A) Communication
- Implements [Google's A2A Protocol](https://github.com/google/A2A) for inter-agent collaboration
- **A2A Server** — publishes an Agent Card at `/.well-known/agent.json` on port 7860
- **A2A Client** — discovers agents by port scanning, sends messages, polls task status
- **4 tools**: `a2a_discover_agents`, `a2a_get_agent_card`, `a2a_send_message`, `a2a_get_task`
- Incoming messages displayed as styled chat bubbles with reply capability
- JSON-RPC 2.0 over HTTP with task lifecycle (submitted → working → completed)

### 🔌 Plugin Marketplace
- Browse, search, install, and uninstall plugins from [Pluginfish](https://pluginfish.com)
- Installed plugins can spawn **MCP servers** with dynamic tool discovery
- **Plugin hooks** — intercept tool calls for validation, logging, or custom actions
- Marketplace button in the header bar for quick access

### 🌿 Git Worktree Integration
- **Auto-create worktrees** — tasks in git-linked projects get isolated worktrees automatically
- **Auto-cleanup** — worktrees removed when tasks complete
- **Auto-symlink `node_modules`** — worktrees share the main repo's dependencies
- **Worktree CWD enforcement** — task-linked tool calls execute in the correct worktree
- **Branch badge** — task headers show the active worktree branch

### 🛠️ Skills System
- Reusable instruction sets that guide AI behavior for specific tasks
- **Built-in skills**: docx, xlsx, pdf, pptx, git-graph, mcp-builder, skill-creator, task-resolution, tutorial
- **Personal skills**: create your own — just ask *"Create a skill for [whatever you need]"*
- Skills are Markdown files with YAML frontmatter — easy to read, write, and share
- Auto-triggered based on skill descriptions matching user intent

### 🌐 Web Access
- Fetch and read web pages via MCP fetch tool

### 🔍 RAG — Semantic Code & Document Search
- **BM25-based indexing** — index any directory or codebase for fast keyword/semantic search
- **Code-aware chunking** — splits by function/class for code, by heading for Markdown
- **PDF RAG** — index and search PDFs page-by-page using pdfjs-dist
- **Word document RAG** — index and search .docx files by section/heading
- **Incremental updates** — only re-indexes changed files; use `force` to rebuild
- **3 tools**: `rag_index`, `rag_search`, `rag_status`

### 🔐 Authentication
- **Automated SSO** — Azure AD ID token for AI Gateway authentication
- **JWT auto-renewal** — proactive timer + reactive 401 fallback for seamless sessions
- **MSAL device code flow** — for Microsoft Graph (Outlook, SharePoint)
- **First-run disclaimer** — consent dialog on initial launch
│   │   ├── workspace-manager.ts  # Project & task CRUD, file migration


---

## Architecture

```
az-avatar/
├── src/
│   ├── main/                    # Electron main process
│   │   ├── index.ts             # App entry, IPC handlers, system prompt, agentic loop
│   │   ├── config.ts            # App configuration
│   │   ├── preload.ts           # Context bridge (main ↔ renderer)
│   │   ├── whisper-service.ts   # Local speech-to-text
│   │   └── tools/
│   │       ├── local-tools.ts       # File, git, editor, doc tools
│   │       ├── local-mcp-server.ts  # MCP protocol wrapper for local tools
│   │       ├── discovery.ts         # Tool discovery (local + remote MCP)
│   │       ├── outlook-tools.ts     # Microsoft Graph integration
│   │       ├── outlook-auth.ts      # MSAL device code auth
│   │       ├── skills-manager.ts    # Skill discovery & management
│   │       ├── a2a-server.ts        # A2A protocol server
│   │       ├── a2a-client.ts        # A2A protocol client + tools
│   │       ├── workspace-tools.ts    # Project & task tool handlers
│   │       ├── workspace-manager.ts # Project & task CRUD, file operations
│   │       ├── sharepoint-tools.ts  # SharePoint integration via Graph API
│   │       ├── rag-tools.ts         # RAG indexing & search (BM25, PDF, Word)
│   │       ├── sso-auth.ts          # Automated SSO with Azure AD ID token
│   │       ├── plugin-manager.ts    # Marketplace: browse, install, uninstall plugins
│   │       ├── plugin-mcp.ts        # MCP server spawning for installed plugins
│   │       ├── plugin-hooks.ts      # Plugin hooks system
│   │       ├── git-tools.ts         # Git operations (status, diff, commit, worktree)
│   │       └── a2a-types.ts         # A2A type definitions
│   ├── renderer/                # React frontend
│   │   ├── App.tsx              # Main chat UI + artifact editor
│   │   ├── App.css              # Styling
│   │   ├── MermaidBlock.tsx     # Mermaid diagram renderer
│   │   ├── NotebookRenderer.tsx # Jupyter notebook UI
│   │   ├── PdfViewer.tsx        # PDF viewer component
│   │   ├── VoiceInput.tsx       # Voice input component
│   │   ├── WorkspaceNavigator.tsx # Project/task navigator sidebar
│   │   ├── workspace.css        # Workspace navigator styles
│   │   └── main.tsx             # Renderer entry point
│   └── shared/
│       ├── tool-types.ts        # Shared type definitions
│       └── workspace-types.ts   # Project & task type definitions
├── skills/                      # Built-in skills (shipped with app)
│   ├── az-avatar-tutorial/      # Interactive onboarding
│   ├── docx/                    # Word document skill
│   ├── git-graph/               # Interactive git history visualization
│   ├── xlsx/                    # Excel spreadsheet skill
│   ├── pdf/                     # PDF manipulation skill
│   ├── pptx/                    # PowerPoint skill
│   ├── mcp-builder/             # MCP server creation guide
│   ├── skill-creator/           # Skill authoring guide
│   └── task-resolution/         # Structured task methodology
└── ~/.az-avatar/                # User data directory
    ├── settings.json            # User identity & AI Gateway config
    ├── system-prompt.md         # User-editable instructions & personality
    ├── long-term-memory/        # Persistent knowledge base
    │   ├── long-term-memory.md  # Index (always loaded)
    │   └── *.md                 # Topic files (loaded on demand)
    ├── conversations/           # Per-conversation data
    │   ├── *-history.json       # Full message history (for UI)
    │   └── *-distilled.md       # AI-maintained context notes
    ├── projects/                 # Project data (each project in its own subfolder)
    │   ├── _index.json          # Project index
    │   └── <proj-id>/           # One folder per project
    │       ├── project.md       # Project definition
    │       └── <task-id>.md     # Tasks belonging to this project
    ├── tasks/                   # Standalone tasks (not in any project)
    │   ├── _index.json          # Task index
    │   └── <task-id>.md         # Task files
    ├── skills/personal/         # User-created skills
    └── models/                  # Local ML models (Whisper)
```

### System Prompt Layers

The AI's context is assembled from multiple sources in this order:

| Layer | Source | Contents |
|-------|--------|----------|
| 1 | `settings.json` | Identity, preferences |
| 2 | Hardcoded system prompt | Core rules, tool docs |
| 3 | `system-prompt.md` | User personality & guidelines |
| 4 | `long-term-memory.md` (index) | Cross-session knowledge |
| 5 | `*-distilled.md` | Per-conversation context |
| 6 | Skills catalog + active skill | Dynamic capabilities |
| 7 | Last 40 messages | Recent conversation window |

### Tech Stack

| Layer | Technology |
|-------|------------|
| Framework | Electron |
| Frontend | React + TypeScript |
| AI | Claude (Anthropic) via AI Gateway |
| Auth | MSAL (@azure/msal-node) |
| Email | Microsoft Graph API |
| Documents | docx, exceljs, pdfjs, pptxgenjs |
| Voice | OpenAI Whisper (local), Web Speech API |
| Agent Comms | Google A2A Protocol (JSON-RPC 2.0) |
| Build | Vite + electron-builder |
| Auto-update | electron-updater (GitHub Releases) |

---

## Getting Started

### Prerequisites
- Node.js 18+
- AI Gateway API key (or direct Anthropic API key)

### Install & Run

```bash
git clone https://github.com/kcvm063_azu/az-avatar.git
cd az-avatar
npm install
npm start
```

### Configuration

Copy `settings.example.json` to `~/.az-avatar/settings.json` and fill in your values:

```json
{
  "user": { "name": "Your Name", "id": "your-id" },
  "avatar": { "name": "George" },
  "role": "Your Role",
  "organisation": "Your Organisation",
  "AI Gateway": {
    "AI Gateway URL": "https://your-ai-gateway-url",
    "AI Gateway Key": "your-api-key",
    "AI Model": "anthropic/claude-sonnet-4-20250514"
  },
  "a2a": { "port": 7860 }
}
```

### First Launch

1. Open AZ-Avatar
2. Click **"Start here"** for an interactive tutorial
3. Start chatting — your avatar learns and remembers

### Build for Distribution

```bash
npm run build
npx electron-builder --mac --publish never
```

### CI/CD

Releases are automated via **GitHub Actions** (`.github/workflows/release.yml`):

- **Trigger:** push a version tag (`v*`) or manual dispatch
- **Builds:** macOS arm64 + x64, Windows x64
- **Artifacts:** `.dmg`, `.zip`, Windows Setup `.exe`
- **Auto-publish:** creates a GitHub Release with all assets

```bash
# To release a new version:
git tag v0.6.0
git push origin v0.6.0
# GitHub Actions will build and publish automatically
```

---

## User Data

All user data lives in `~/.az-avatar/`:

| File/Directory | Purpose | Who edits it |
|---|---|---|
| `settings.json` | Identity, API keys, config | App / user manually |
| `system-prompt.md` | Custom instructions, personality | ✅ User |
| `long-term-memory/` | Persistent knowledge base | ✅ AI + user |
| `conversations/` | Chat history + distilled memory | App + AI |
| `skills/personal/` | User-created skills | ✅ AI + user |
| `projects/` | Project folders with tasks | ✅ AI + user |
| `tasks/` | Standalone tasks | ✅ AI + user |
| `models/` | Local ML models (Whisper) | App (auto-download) |

---

## License

Private — AstraZeneca internal use.

---

**Created by Aleix Puig — AI Enterprise Architecture, AstraZeneca**
