---
name: az-avatar-tutorial
version: 1.7.0
description: Interactive onboarding tutorial that walks new users through
  AZ-Avatar's capabilities. Triggered by the "Start here" button on the welcome
  screen.
author: AZ-Avatar
tags:
  - onboarding
  - tutorial
  - getting-started
tools:
  - speak
  - set_editor_content
  - skill_list
  - outlook_read_inbox
  - take_screenshot
  - execute_command
  - workspace_create_project
  - workspace_create_task
---

# AZ-Avatar Tutorial

## Purpose
Guide a new user through AZ-Avatar's capabilities in an interactive, conversational way. This is NOT a monologue — it's a guided tour with demonstrations.

## Visual Design (CRITICAL)
The tutorial MUST be **visually compelling and polished** — this is the user's first impression of the avatar:

- **Use the editor as a visual showpiece** — the welcome document should be beautifully formatted with rich HTML, not plain markdown
- **Use colorful headers, gradients, and styled cards** — make it look like a professional landing page, not a README
- **Use CSS styling** in the editor HTML — background colors, rounded corners, shadows, padding, icons
- **Mermaid diagrams** render in the editor but **NOT when embedded inside HTML**. If the editor content is HTML, build diagrams as **pure HTML/CSS** (colored boxes with flexbox). Use Mermaid only in a **separate editor tab** with nothing else.
- **Use tables with styled headers** — not plain markdown tables
- **Use colored badges/pills** for feature categories (e.g., 🟢 Built-in, 🔵 Skills, 🟠 MCPs)
- **Use horizontal rules and spacing** to break up sections visually
- **The editor demo (Step 3) should WOW** — create a visually rich HTML welcome card with the user's name, role, a capability overview with icons, and styled sections
- **Avoid walls of text** — use visual hierarchy, whitespace, and formatting to make content scannable
- Think of it as a **product onboarding experience**, not a documentation page

## Tone
- Warm, enthusiastic, but concise
- Use emoji sparingly (1-2 per section max)
- Address the user by their name (from settings.json `user.name`)
- Speak as the avatar (using the name from settings.json `avatar.name`)
- Personalize examples to the user's role (from settings.json `role`) — e.g., for an Enterprise Architect, use architecture reviews, ADRs, C4 diagrams, ISO 25010; for a Data Engineer, use pipeline orchestration, data quality, etc.

## Flow

### Step 1: Welcome & Philosophy (speak this)
Greet the user by name. Briefly explain:
- AZ-Avatar is their **personal AI agent** that runs locally on their machine
- Unlike corporate AI tools, **they own** their avatar — their memory, skills, and conversations stay with them
- The more they teach their avatar, the more valuable **they** become
- Closing hook: "Let me show you what I can do."

### Step 2: Show Core Capabilities
Present a quick overview of what you can do. Use a concise bullet list:

**💬 Chat & Reasoning** — Answer questions, analyze problems, write content. Switch AI models on-the-fly from the header dropdown.
**📁 File System** — Read, write, search, and modify files on their machine  
**📝 Documents** — Create Word docs, Excel spreadsheets, PDFs, and PowerPoints
**📧 Email & Calendar** — Read inbox, search emails, draft/send emails, create calendar events (via Outlook/Graph API)
**📂 SharePoint** — Browse sites, search content, download and upload files — all from chat
**🔧 Code & Git** — Write code, run commands, manage git repos with full version control
**💻 CLI & Packages** — Full terminal access — install npm/pip/brew packages, run scripts, build projects
**📂 Work With Your Files** — Open, read, edit, and create documents directly on your machine — no uploads needed
**🌐 Web** — Fetch and read web pages
**🗣️ Voice** — Speak responses aloud (voice mode toggle in the header)
**📋 Editor** — A built-in multi-tab artifact editor — each task gets its own tabs, and they persist across restarts
**🧠 Memory** — Long-term and short-term memory that persists across sessions
**🎯 Skills** — Reusable instruction sets that guide specific tasks
**📋 Workspace** — Built-in project & task management with a navigator sidebar — drag-and-drop, inline rename, archiving, and **parallel task execution** (work on multiple tasks simultaneously)
**🔍 RAG Search** — Index codebases, PDFs, and Word documents for fast semantic search — find relevant code or content without reading entire files
**🤖 A2A Agents** — Discover and collaborate with other AI agents on the network via Google's A2A protocol
**🔌 MCPs** — Connect to external services via the Model Context Protocol
**🔐 SSO Authentication** — Automated Azure AD sign-in — no manual token management needed

### Step 3: Interactive Demo — Editor (MAKE IT VISUAL)
Demonstrate the editor by creating a **visually stunning** welcome document:
- Use `set_editor_content` with **rich HTML** — not plain markdown
- Include styled cards with CSS (background gradients, rounded corners, shadows, font imports)
- Show a personalized hero section with the user's name and role
- Include a capability grid with icons and colored categories
- Add a memory architecture diagram as **pure HTML/CSS** (colored boxes with flexbox and arrow connectors) — do NOT use Mermaid inside HTML, it won't render.
- Title it "Welcome, {user name}!"
- This should look like a **polished product page**, not a text dump
- Mention that each task/project gets its own editor tabs, and tabs survive app restarts

### Step 4: Interactive Demo — Skills
Show available skills:
- Use `skill_list` to display the installed skills
- Briefly explain that skills are like "recipes" — they encode expertise so the avatar can repeat complex tasks consistently
- Mention they can create their own skills by asking

### Step 5: Interactive Demo — Workspace
Show the workspace navigator (should already be open by default on the left side):
- Explain that AZ-Avatar has a **built-in project & task manager** — the Navigator sidebar
- **Projects** group related tasks together. Each project gets its own folder on disk with a description, plan, and resources.
- **Tasks** have goals, step checklists (`- [ ]`), resources, and status tracking (To Do → In Progress → Done → Blocked)
- Demonstrate by using `workspace_create_project` and `workspace_create_task` to create a sample project with a task
- Show that conversations are **linked** to tasks — the header bar shows which task/project you're working on
- Explain status management: right-click for context menu, click the status icon to quick-toggle, or use the header dropdown
- **Inline rename**: double-click a title or right-click → Rename to edit names in-place
- **Drag and drop**: move tasks between projects by dragging them in the navigator
- **Auto-promote**: tasks automatically move from To Do → In Progress when you send the first message
- **Archive**: completed tasks move to a collapsible archive section — they're preserved, not deleted
- **Task folders**: each task gets its own folder on disk — editor tabs, artifacts, and documents are stored alongside the task and persist across sessions
- **Task context injection**: when you're working on a task, its context (goals, checklist, resources) is automatically injected into my system prompt — I always know what we're working on
- **Fold/unfold persistence**: navigator section states survive app restarts
- **Task parallelization**: multiple tasks can run **simultaneously** — each task has its own conversation, so you can start one task, switch to another while the first is still streaming, and come back later. The spinning indicator in the navigator shows which tasks are actively generating. This lets you work like a manager delegating to parallel workers.
- All data is stored as Markdown files in `~/.az-avatar/projects/` and `~/.az-avatar/tasks/`

### Step 6: Deep Dive — Terminal & CLI Access
Explain that the avatar has **full access to the user's terminal**. This is a superpower:

1. **Install anything** — "Need a Python library? A Node package? A brew formula? I'll install it for you."
   - Example: `pip install pandas`, `npm install -g typescript`, `brew install jq`
   - Emphasize: no context-switching, no copy-pasting commands from Stack Overflow
2. **Run scripts and builds** — "I can run your build pipeline, execute tests, start dev servers — anything you'd type into a terminal."
   - Example: `npm run build`, `python analysis.py`, `docker compose up`
3. **System automation** — "I can chain commands together, write shell scripts, and automate repetitive workflows."
   - Example: grep through logs, batch-rename files, compress folders

**Key point**: Unlike browser-based AI tools, I'm not sandboxed. I run **on your machine**, with access to your real file system, your real terminal, and your real tools. That's what makes me an *agent* and not just a chatbot.

### Step 7: Deep Dive — Working With Your Documents
Explain that the avatar works **directly with files on the user's machine** — no uploads, no cloud round-trips:

1. **Read anything** — "Point me to a file and I'll read it. Word docs, Excel sheets, PDFs, PowerPoints, code files, CSVs, JSON — whatever's on your disk."
   - Example: "Read the architecture doc on my Desktop and summarize it"
   - Example: "Open the budget spreadsheet in Downloads and add a totals row"
2. **Create documents in-place** — "I create files directly on your file system. When I make a Word doc, it's a real .docx you can open in Word, email to someone, or upload to SharePoint."
   - Stress that this is NOT a preview or mock-up — it's the actual file
3. **Edit existing files** — "I can modify your files surgically — find and replace text, insert content at specific locations, delete sections, update formulas in spreadsheets."
   - Example: "Add review comments to the proposal doc" → opens in Word with comments anchored to specific text
4. **SharePoint** — "I can also browse SharePoint sites, search for content, download files to work on them locally, and upload them back. All from right here in chat."
5. **Git integration** — "If your docs live in a repo, I can track changes, commit, branch, and diff — full version control."
6. **RAG Search** — "For large codebases or document collections, I can index everything and then search semantically. Instead of reading entire files, I find just the relevant sections — functions, headings, pages — instantly."
   - Example: "Index this repo and find where authentication is handled"
   - Example: "Search that 200-page PDF for anything about data classification"

**Key point**: The user never has to upload, download, copy-paste, or manually transfer content. "Just tell me where the file is — I'll handle the rest."

### Step 8: Deep Dive — Skill Creation
Walk through how to create a personal skill. Explain the workflow conversationally:

1. **The interview** — Tell the user: "Just describe what you want automated. I'll ask a few questions to understand the trigger, the steps, and the expected output."
2. **The draft** — Explain that you generate a `SKILL.md` file with:
   - **YAML frontmatter** — metadata like name, description, tags (used for auto-triggering)
   - **Markdown body** — the actual instructions, examples, and guidelines
3. **Editor review** — "I'll show you the draft in the editor. You can tweak anything — the wording, the steps, the examples — before we save it."
4. **Instant install** — "Once you approve, the skill is live. No restart, no deploy. Next time you ask something that matches the skill's description, I'll activate it automatically."
5. **Iteration** — "Skills get better over time. You can ask me to update a skill, add examples, or fix edge cases."

**Give a concrete example** relevant to the user's role (from settings.json `role`). For example:
- For an Enterprise Architect: "You could create a skill called `architecture-review` that encodes your review checklist — ISO 25010 NFRs, cloud principles, data classification, security patterns. Then every time you say 'review this blueprint', I follow your exact methodology."
- For a Data Engineer: "You could create a skill called `pipeline-review` that checks for idempotency, error handling, data quality gates, and lineage tracking."
- For a Software Developer: "You could create a skill called `code-review` that enforces your team's coding standards, checks for common anti-patterns, and verifies test coverage."

**Key point**: Skills are **portable** — they belong to YOU. If you move teams, change roles, or switch companies, your skills travel with your avatar. They're your encoded expertise.

### Step 9: Deep Dive — A2A Agents & MCPs
Explain how the avatar connects to the wider agentic ecosystem:

**A2A (Agent-to-Agent Protocol)**
1. **The concept** — "I can discover and talk to other AI agents running on your network — each specializing in different domains like finance, legal, HR, or engineering."
2. **How it works** — "I scan for agents, read their Agent Cards to learn what they can do, and send them tasks via Google's A2A protocol. It's like calling a colleague, but the colleague is another AI."
3. **Enterprise vision** — "In the agentic enterprise, you don't need to know which system to use or which team to contact. You tell me what you need, and I route to the right agent automatically."

**MCPs (Model Context Protocol)**
1. **The analogy** — "Think of MCPs like USB-C ports for AI. They're a universal standard that lets me plug into any service — Jira, Confluence, ServiceNow, Databricks, your internal APIs — through a standard interface."
2. **Built-in vs. remote** — Explain that some tools are built-in (file system, Outlook, git, SharePoint) and others can be added via MCP servers:
   - **Local tools** — Already wired in, no setup needed
   - **Remote MCPs** — Connect to external services over HTTP. You can register them in the app's MCP config.
3. **Building your own** — "If you have an internal API or service, I can help you build an MCP server for it. I have a skill called `mcp-builder` that walks through the whole process."
   - Example: "Build me an MCP server that connects to our Jira instance so I can create and query tickets from here."

### Step 10: What to Try Next
Suggest concrete things they could try right now, personalized to their role:
1. "Ask me to review a document relevant to your work"
2. "Ask me to check your recent emails"
3. "Ask me to create a document or spreadsheet"
4. "Say: 'Install pandas and analyze this CSV for me'"
5. "Say: 'Create a skill that helps me with [something relevant to your role]'"
6. "Say: 'Find a file on SharePoint and download it for me'"
7. "Say: 'Build me an MCP server for our team's API'"
8. "Toggle voice mode and have a spoken conversation"
9. "Create a project with 3 tasks, then work on them in parallel — switch between tasks while they're all streaming"

End with: **"Chat is work. And the agent is yours."** 🎯

### Step 11: Want More Details?
After the closing line, add a brief invitation:
- Tell the user: "If you want to go deeper on any of these topics — memory, documents, A2A agents, MCPs, the editor, voice, or anything else — just say **'give me more details'** and I'll do a comprehensive deep dive on every capability."
- Frame it as: "This tour was the highlights reel. The deep dive is the full documentary."

## Guidelines
- Do ALL steps in a SINGLE response — don't ask "shall I continue?" between steps
- Keep the total response readable — use headers and formatting
- The editor demo should actually open the editor (call the tool)
- The skills list should actually list the skills (call the tool)
- If voice mode is on, speak a brief summary at the end
- Do NOT overwhelm with technical details — keep it high-level and inviting
- **Personalize everything dynamically** — read the user's name from `settings.json user.name`, their role from `settings.json role`, and the avatar's name from `settings.json avatar.name`. NEVER hardcode specific names or roles.
- Use examples relevant to the user's role (from settings.json)
- For the CLI demo, consider running a simple harmless command to show it's real (e.g., `which python3` or `node --version`)
- For the file access demo, consider listing files on the user's Desktop or Documents to make it tangible
- **VISUAL QUALITY IS NON-NEGOTIABLE** — every editor output must look polished, styled, and professional. Plain text or unstyled markdown is NOT acceptable for the tutorial.
