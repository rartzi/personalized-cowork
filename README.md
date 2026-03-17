# AZ-Avatar

**Your personal AI agent. Owned by you, not your company.**

AZ-Avatar is a local-first AI assistant built as an Electron desktop app. It connects to Claude (Anthropic) and gives you a personal agent with persistent memory, extensible skills, and deep integration with your desktop tools — all running on your machine.

> *"Chat is work. And the agent is yours."*

---

## The Vision

**AZ-Avatar is your representation in the Agentic Enterprise.**

The company operates as a unified AI-native organization where all work — across departments, functions, and systems — is orchestrated by interconnected agents. Human workers interact with this enterprise-wide intelligence through a single conversational interface: their Avatar.

```
┌─────────────────────────────────────────────────────────────────┐
│                         THE ENTERPRISE                          │
│                    (Agentic AI System)                          │
│                                                                 │
│   ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────┐          │
│   │ Finance │  │   HR    │  │  Legal  │  │   Eng   │  ...     │
│   │  Agent  │  │  Agent  │  │  Agent  │  │  Agent  │          │
│   └────┬────┘  └────┬────┘  └────┬────┘  └────┬────┘          │
│        └────────────┴────────────┴────────────┘                │
│                          │                                      │
│                    ┌─────┴─────┐                                │
│                    │    AI     │                                │
│                    │  Gateway  │                                │
│                    └─────┬─────┘                                │
└──────────────────────────┼──────────────────────────────────────┘
                           │
                    ┌──────┴──────┐
                    │  AZ-Avatar  │
                    │  (Human UI) │
                    └──────┬──────┘
                           │
                      ┌────┴────┐
                      │  Human  │
                      │ Worker  │
                      └─────────┘
```

### Core Principles

- **Chat is work** — every task, request, query, or collaboration happens through conversation
- **The AI understands intent**, routes to the right agents, executes actions, and returns results as interactive artifacts
- **Two UI elements**: the Chat Stream (conversation) and the Artifact Canvas (interactive work products)
- **Transparent orchestration** — you see which agents are involved and what they're doing

### What It Looks Like

```
User: "I need to onboard a new engineer starting Monday"

Enterprise:
  ● HR Agent: Creating employee record...
  ✓ HR Agent: Employee record created (ID: EMP-2847)
  ● IT Agent: Provisioning accounts...
  ✓ IT Agent: Email, Slack, GitHub access ready
  ● Facilities Agent: Assigning workspace...
  ✓ Facilities Agent: Desk B-247 assigned

  [Artifact: Onboarding Checklist]
  [Artifact: First Week Schedule]
  [Artifact: Team Introduction Email Draft]

Would you like me to send the welcome email?
```

---

## Why AZ-Avatar?

Most enterprise AI assistants are corporate tools. If you teach them your know-how, you become replaceable. AZ-Avatar flips that:

- **You own your agent** — it runs locally, your data stays on your machine
- **You own your memory** — conversations, decisions, and knowledge persist across sessions
- **You own your skills** — the more you teach your avatar, the more valuable *you* become
- **Your avatar is your representation** in the agentic world

---

## Features

### 💬 AI Chat
- Powered by Claude (Anthropic) with streaming responses
- Persistent conversation history
- Long-term and short-term memory that the AI maintains proactively

### 📁 File System
- Read, write, search, and modify files
- Git operations (status, diff, commit, branch, checkout)
- Line-level editing (insert, delete, replace, search)

### 📄 Document Creation
- **Word** (.docx) — headings, tables, lists, styled text, review comments
- **Excel** (.xlsx) — multi-sheet, formulas, formatting, auto-filters, cell comments
- PDF and PowerPoint support via built-in skills

### 📧 Outlook Integration
- Read inbox, search emails
- Send emails and create drafts
- Create calendar events
- Authenticated via Microsoft Graph API (device code flow)

### 🌐 Web Access
- Fetch and read web pages
- Extract content from URLs

### 🗣️ Voice Mode
- Text-to-speech narration
- Useful for demos and presentations

### 📝 Artifact Editor
- Built-in editor panel for reviewing/editing content
- Multi-tab support
- Save directly to files

### 🧠 Memory System
- **Long-term memory** (`~/.az-avatar/long-term-memory.md`) — persists across sessions
- **Short-term memory** (`~/.az-avatar/short-term-memory.md`) — current task context
- **System prompt** (`~/.az-avatar/system-prompt.md`) — user-editable personality & instructions

### 🛠️ Skills System
- Reusable instruction sets that guide AI behavior for specific tasks
- **Built-in skills**: document creation, MCP builder, tutorials
- **Personal skills**: create your own in `~/.az-avatar/skills/personal/`
- Skills are Markdown files — easy to read, write, and share

---

## Architecture

```
az-avatar/
├── src/
│   ├── main/              # Electron main process
│   │   ├── index.ts       # App entry, IPC handlers, system prompt
│   │   ├── preload.ts     # Context bridge
│   │   └── tools/         # Tool implementations
│   │       ├── local-tools.ts       # File, git, editor, doc tools
│   │       ├── outlook-tools.ts     # Microsoft Graph integration
│   │       ├── outlook-auth.ts      # MSAL device code auth
│   │       ├── skills-manager.ts    # Skill discovery & management
│   │       └── docx-tools.ts       # Word document operations
│   ├── renderer/          # React frontend
│   │   ├── App.tsx        # Main chat UI + artifact editor
│   │   └── App.css        # Styling
│   └── shared/            # Shared types
├── skills/                # Built-in skills (shipped with app)
│   └── tutorial/          # Interactive onboarding tutorial
├── docs/
│   └── SPEC.md            # Full product specification
├── .github/workflows/     # CI/CD (self-hosted runner)
└── ~/.az-avatar/          # User data directory
    ├── settings.json
    ├── system-prompt.md
    ├── long-term-memory.md
    ├── short-term-memory.md
    ├── conversation-history.json
    └── skills/personal/   # User-created skills
```

### Tech Stack

| Layer | Technology |
|-------|------------|
| Framework | Electron |
| Frontend | React + TypeScript |
| AI | Claude (Anthropic SDK) |
| Auth | MSAL (@azure/msal-node) |
| Email | Microsoft Graph API |
| Docs | docx, exceljs |
| Build | electron-builder |
| Auto-update | electron-updater |

---

## Getting Started

### Prerequisites
- Node.js 18+
- Anthropic API key

### Install & Run

```bash
git clone https://github.com/kcvm063_azu/az-avatar.git
cd az-avatar
npm install
npm start
```

### Build for Distribution

```bash
npm run build
npx electron-builder --mac --publish never
```

Output: `release/AZ-Avatar-{version}-arm64.dmg`

### First Launch

1. Open AZ-Avatar
2. Enter your Anthropic API key when prompted
3. Click **"Start here"** for an interactive tutorial
4. Start chatting — your avatar learns and remembers

---

## Configuration

All user data lives in `~/.az-avatar/`:

| File | Purpose | Editable? |
|------|---------|-----------|
| `settings.json` | User identity, preferences | By app only |
| `system-prompt.md` | Custom instructions, personality | ✅ By user |
| `long-term-memory.md` | Persistent knowledge across sessions | ✅ By AI + user |
| `short-term-memory.md` | Current task context | ✅ By AI + user |
| `conversation-history.json` | Chat history | By app only |

---

## Skills

### Built-in Skills
| Skill | Description |
|-------|-------------|
| `az-avatar-tutorial` | Interactive onboarding tutorial |
| `safe-document-creation` | Guidelines for reliable doc generation |
| `architecture-solution-blueprint-review` | Architecture review framework |
| `goals-definition` | Annual goals alignment tool |

### Creating Your Own Skill

Just ask: *"Create a skill for [whatever you need]"*

Your avatar will interview you, draft a SKILL.md, show it in the editor for review, and save it. Skills are instantly available after creation.

---

## Auto-Update

AZ-Avatar checks GitHub Releases on startup. When a new version is found, it downloads and installs automatically.

Current release: [v0.1.0](https://github.com/kcvm063_azu/az-avatar/releases/tag/v0.1.0)

---

## License

Private — AstraZeneca internal use.


---

**Created by Aleix Puig — AI Enterprise Architecture, AstraZeneca**
