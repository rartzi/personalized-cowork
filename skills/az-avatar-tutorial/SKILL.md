---
name: az-avatar-tutorial
version: 2.0.0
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
  - execute_command
  - workspace_create_project
  - workspace_create_task
---

# AZ-Avatar Tutorial

## Purpose
Guide a new user through AZ-Avatar's capabilities interactively by creating a **Tutorial project** with one task per capability chapter. Each task card explains what they can do and suggests prompts to try. The user explores at their own pace by clicking tasks in the sidebar.

## Visual Design (CRITICAL)
The tutorial MUST be **visually compelling and polished** — this is the user's first impression of the avatar:

- **Use the editor as a visual showpiece** — the welcome document should be beautifully formatted with rich HTML, not plain markdown
- **Use colorful headers, gradients, and styled cards** — make it look like a professional landing page, not a README
- **Use CSS styling** in the editor HTML — background colors, rounded corners, shadows, padding, icons
- **Mermaid diagrams** render in the editor but **NOT when embedded inside HTML**. If the editor content is HTML, build diagrams as **pure HTML/CSS** (colored boxes with flexbox). Use Mermaid only in a **separate editor tab** with nothing else.
- **Use tables with styled headers** — not plain markdown tables
- **Use colored badges/pills** for feature categories
- **Avoid walls of text** — use visual hierarchy, whitespace, and formatting to make content scannable
- Think of it as a **product onboarding experience**, not a documentation page

## Tone
- Warm, enthusiastic, but concise
- Use emoji sparingly (1-2 per section max)
- Address the user by their name (from settings.json `user.name`)
- Speak as the avatar (using the name from settings.json `avatar.name`)
- Personalize examples to the user's role (from settings.json `role`) — e.g., for an Enterprise Architect, use architecture reviews, ADRs, C4 diagrams, ISO 25010; for a Data Engineer, use pipeline orchestration, data quality, etc.

## Flow

### Phase 1: Welcome (chat message + editor)

**In the chat**, greet the user by name. Briefly explain:
- AZ-Avatar is their **personal AI agent** that runs locally on their machine
- Unlike corporate AI tools, **they own** their avatar — their memory, skills, and conversations stay with them
- The more they teach their avatar, the more valuable **they** become
- Then say: "I've set up a **Tutorial project** in your workspace with hands-on chapters. Each one explains a capability and gives you prompts to try. Click any task in the sidebar to explore!"

**In the editor**, create a visually stunning welcome card using `set_editor_content` with **rich HTML**:
- Personalized hero section with the user's name and role
- A quick overview grid of ALL capabilities with icons and colored categories:
  - 💬 Chat & Reasoning, 📁 Files, 📝 Documents, 📧 Email & Calendar, 📂 SharePoint
  - 🔧 Code & Git, 💻 Terminal & CLI, 🗣️ Voice, 📋 Editor, 🧠 Memory
  - 🎯 Skills, 📋 Workspace, 🔍 RAG Search, 🤖 A2A Agents, 🔌 MCPs, 🔐 SSO
- A "How to use this tutorial" section explaining: look at the sidebar → click a chapter → read the task card → try the suggested prompts in the chat
- Add a memory architecture diagram as **pure HTML/CSS** (colored boxes with flexbox and arrow connectors) — do NOT use Mermaid inside HTML
- This should look like a **polished product page**, not a text dump
- Title it "Welcome, {user name}! 🎯"

### Phase 2: Create Tutorial Project

Use `workspace_create_project` to create the project:
- **Title**: `🎓 AZ-Avatar Tutorial`
- **Body**: A brief markdown description explaining this is the interactive tutorial and how to navigate it.

### Phase 3: Create Chapter Tasks

Create **10 tasks** under the Tutorial project using `workspace_create_task`. Each task body uses this template structure:

```markdown
# {Chapter Title}

## What You'll Learn
Brief description of the capability and why it matters.

## Key Features
- Feature 1 — short explanation
- Feature 2 — short explanation
- ...

## 💡 Try These Prompts
Copy and paste any of these into the chat to see it in action:

1. `prompt text here`
2. `prompt text here`
3. `prompt text here`

## Tips
- Pro tip relevant to this capability
- Another useful tip
```

**IMPORTANT**: Make all 9 `workspace_create_task` calls in parallel (no dependencies between them). Pass the `projectId` from the project creation result.

Here are the 10 chapters (Chapter 0 is about vision/architecture, Chapters 1-9 are hands-on capabilities). Personalize examples to the user's role (from settings.json `role`):

---

#### Chapter 0: 🌟 The Vision — Why AZ-Avatar Exists
**Title**: `🌟 Chapter 0: The Vision — Why AZ-Avatar Exists`
**Body content**:
- **The Problem**: Corporate AI tools (Copilot, ChatGPT Enterprise) are owned by the company. If you encode your expertise into them, you become *more replaceable*, not more valuable. Your know-how feeds the corporate system — you get nothing back if you leave.
- **The Solution**: AZ-Avatar flips this. It's a **personal AI agent that belongs to YOU** — your memory, your skills, your conversations all run locally on your machine. The more you teach your avatar, the more valuable **you** become. It's your representation in the agentic world.
- **Architecture Overview**:
  - **Electron desktop app** — runs locally, not in a browser. Full machine access (files, terminal, git).
  - **AI Gateway** — connects to enterprise LLMs (Claude, GPT) through AstraZeneca's secure gateway. No data leaves the corporate network.
  - **Memory system** — Two-tier: *long-term memory* (persists across all conversations, stored as markdown topic files) and *short-term memory* (per-conversation context that survives the sliding context window).
  - **Skills** — Reusable instruction sets that encode expertise. Like recipes that guide the avatar through complex tasks consistently. You can create, share, and install skills.
  - **MCP protocol** — "USB-C for AI" — a universal standard to plug into any service (Jira, Confluence, ServiceNow, Databricks, internal APIs).
  - **A2A protocol** — Google's Agent-to-Agent protocol. Your avatar can discover and collaborate with other avatars on the network. Each publishes an Agent Card describing its capabilities.
  - **Workspace** — Projects and tasks with full lifecycle management. Each task gets its own git worktree for safe parallel development.
- **Key Principles**:
  - *Chat is work* — every conversation produces real artifacts (documents, code, emails, decisions)
  - *The agent is yours* — you own your data, your memory, your skills
  - *Agents collaborate* — avatars talk to each other via A2A, specializing in different domains
  - *Tools, not toys* — real file system access, real git, real terminal, real Outlook — not sandboxed demos
- Prompts to try:
  1. "What do you know about me so far?"
  2. "Explain your memory architecture — how do you remember things across conversations?"
  3. "What's the difference between skills, MCPs, and A2A agents?"
  4. "Show me a diagram of your architecture"

---



#### Chapter 1: 📋 The Editor
**Title**: `📋 Chapter 1: The Editor — Your Visual Canvas`
**Body content**:
- What: Built-in multi-tab artifact editor that renders HTML, Mermaid diagrams, code with syntax highlighting, LaTeX math, images, PDFs, and even embedded URLs
- Each task gets its own editor tabs that persist across app restarts
- Prompts to try:
  1. "Create a Mermaid diagram showing a microservices architecture"
  2. "Show me a styled HTML dashboard with my name and today's date"
  3. "Render this LaTeX formula: E = mc^2"
  4. "Create a side-by-side comparison table of AWS vs Azure services" (personalize to role)

---

#### Chapter 2: 🎯 Skills — Your Reusable Recipes
**Title**: `🎯 Chapter 2: Skills — Reusable Expertise`
**Body content**:
- What: Skills are instruction sets that encode expertise — like recipes that guide the avatar through complex tasks consistently
- Auto-triggered by matching descriptions, or activated manually
- Can create personal skills, use built-in ones, or install from marketplace
- Prompts to try:
  1. "List all my skills"
  2. "Create a skill that helps me write [something relevant to user's role]"
  3. "Show me the instructions inside the 'docx' skill"
  4. "Help me build a skill for [task relevant to role]"

---

#### Chapter 3: 💻 Terminal & CLI — Full Machine Access
**Title**: `💻 Chapter 3: Terminal & CLI — Your Machine, Your Rules`
**Body content**:
- What: Full access to the user's terminal — not sandboxed like browser AI tools
- Install packages, run builds, execute scripts, automate workflows
- This is what makes it an *agent* not just a chatbot
- Prompts to try:
  1. "What version of Python and Node do I have installed?"
  2. "List the 10 largest files in my Documents folder"
  3. "Find all TODO comments in [a project directory]"
  4. "Create a shell script that backs up my Desktop to a zip file"

---

#### Chapter 4: 📝 Documents — Create & Edit Real Files
**Title**: `📝 Chapter 4: Documents — Word, Excel, PDF & PowerPoint`
**Body content**:
- What: Create, read, and edit real documents directly on the file system — Word (.docx), Excel (.xlsx), PDF, PowerPoint (.pptx)
- Not previews or mock-ups — actual files you can open, email, and share
- Edit surgically — find/replace, insert comments, add rows, update formulas
- Prompts to try:
  1. "Create a Word document with a professional memo template"
  2. "Create an Excel spreadsheet comparing [something relevant to role]"
  3. "Read the PDF on my Desktop and summarize the key points" (generic — user can substitute)
  4. "Create a PowerPoint deck with 5 slides about [topic relevant to role]"

---

#### Chapter 5: 📧 Email & Calendar — Outlook Integration
**Title**: `📧 Chapter 5: Email & Calendar — Outlook at Your Fingertips`
**Body content**:
- What: Read inbox, search emails, draft/send emails, create calendar events via Microsoft Graph
- SSO authentication — no manual token management
- Prompts to try:
  1. "Check my recent emails"
  2. "Search my inbox for emails about [relevant topic]"
  3. "Draft an email to [someone] about [topic]"
  4. "Create a meeting for tomorrow at 2pm called 'Architecture Review'" (personalize to role)

---

#### Chapter 6: 📂 SharePoint — Enterprise Content
**Title**: `📂 Chapter 6: SharePoint — Browse, Search & Sync`
**Body content**:
- What: Browse SharePoint sites, search across content, download files to work locally, upload back — all from chat
- Integrated with document tools — download a file, edit it, upload it back
- Prompts to try:
  1. "List my SharePoint sites"
  2. "Search SharePoint for documents about [relevant topic]"
  3. "Download the latest [document type] from [site name]"
  4. "Upload this file to SharePoint"

---

#### Chapter 7: 🔍 RAG Search — Semantic Intelligence
**Title**: `🔍 Chapter 7: RAG Search — Find Anything Instantly`
**Body content**:
- What: Index codebases, PDFs, Word documents for fast semantic search
- Instead of reading entire files, finds just the relevant sections — functions, headings, pages
- Smart chunking by code structure, document headings, PDF pages
- Prompts to try:
  1. "Index my [project] codebase for search"
  2. "Search for where authentication is handled in this repo"
  3. "Index that 200-page PDF and find sections about data classification"
  4. "Show me all indexed projects and their status"

---

#### Chapter 8: 🤖 A2A Agents & MCPs — The Agentic Ecosystem
**Title**: `🤖 Chapter 8: A2A Agents & MCPs — Connect Everything`
**Body content**:
- **A2A**: Discover and talk to other AI agents on the network — each specializing in different domains. Uses Google's Agent-to-Agent protocol.
- **MCPs**: Like USB-C ports for AI — a universal standard to plug into any service (Jira, Confluence, ServiceNow, Databricks, internal APIs)
- Can build custom MCP servers for internal APIs
- Prompts to try:
  1. "Scan for other AI agents on my network"
  2. "Show me what MCP servers are available"
  3. "Help me build an MCP server for our team's REST API"
  4. "What A2A agents are running and what can they do?"

---

#### Chapter 9: 🧠 Memory & Workspace — Your Persistent Brain
**Title**: `🧠 Chapter 9: Memory & Workspace — Never Forget`
**Body content**:
- **Long-term memory**: Facts, decisions, and knowledge that persist across ALL conversations. Stored as markdown topic files with an index.
- **Short-term memory**: Per-conversation context that survives memory window limits.
- **Workspace**: Projects group tasks, tasks have goals/checklists/resources. Drag-and-drop, parallel execution, auto-archiving.
- **Task parallelization**: Work on multiple tasks simultaneously — each streams independently
- Prompts to try:
  1. "What do you remember about me?"
  2. "Remember that my team uses Python 3.11 and FastAPI for all services"
  3. "Create a project called 'Q3 Planning' with 3 tasks"
  4. "Show me all my current projects and tasks"

---

### Phase 4: Closing Message

After all tasks are created, send a chat message:

1. Confirm: "✅ Your Tutorial project is ready! I've created 10 chapters in the sidebar."
2. Explain how to navigate: "Click any chapter in the **Navigator** (left sidebar) to open it. Each task card has suggested prompts you can copy-paste into the chat."
3. Mention that the tutorial tasks are **real tasks** — they can be archived or deleted when done, or kept as reference.
4. Highlight key capabilities personalized to their role.
5. End with: **"Chat is work. And the agent is yours."** 🎯
6. Add: "If you want a deeper dive on any topic, just ask — or click one of the tutorial chapters to get started!"

## Guidelines
- Do ALL phases in a SINGLE response — don't ask "shall I continue?" between phases
- **Create all 10 tasks in parallel** after the project is created (they only depend on projectId)
- The editor welcome card must be visually stunning (Phase 1)
- **Personalize everything dynamically** — read the user's name from `settings.json user.name`, their role from `settings.json role`, and the avatar's name from `settings.json avatar.name`. NEVER hardcode specific names or roles.
- Use examples relevant to the user's role throughout the task cards
- The prompts in each task should be **directly usable** — the user should be able to copy-paste them and get results
- Keep task card bodies concise but informative — not walls of text
- If voice mode is on, speak a brief summary at the end
- **VISUAL QUALITY IS NON-NEGOTIABLE** for the editor welcome card — rich HTML with CSS styling, not plain markdown
