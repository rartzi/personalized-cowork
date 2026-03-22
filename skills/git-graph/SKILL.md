---
name: git-graph
version: 1.0.0
description: Generate and display an interactive git graph visualization in the
  editor. Shows commit history with branch labels, tags, color-coded commit
  types, and click-to-copy hashes. Use when the user asks for a git graph, git
  visualization, commit history visualization, or branch overview.
author: Aleix Puig
tags:
  - git
  - visualization
  - graph
  - commits
  - branches
tools:
  - execute_command
  - set_editor_content
  - get_editor_content
resources:
  - git-graph-template.html
---

# Git Graph Visualization

## When to Activate
- User asks for a "git graph", "git visualization", "commit graph", "branch graph", or "show me the history"
- User wants to see an interactive visual of their git repo

## Instructions

### Step 1: Gather Git Data
Run these commands in the target repo directory:

```bash
# Get commit log: hash, decorations, subject (last 80 commits)
git log --oneline --decorate=short -80 --format='%h|%D|%s'

# Get branch list
git branch -a --format='%(refname:short)'

# Get tags
git tag --sort=-creatordate
```

### Step 2: Load the Template
Use `skill_read_resource` to load `git-graph-template.html`.

### Step 3: Generate the Data
Parse the git log output into a JavaScript array. Each entry is:
```js
['<hash>', '<commit message>', ['<branch1>', '<branch2>']]  // branches optional
```

Rules for branch labels:
- Parse the `%D` decoration field from git log
- `HEAD -> main` becomes two badges: `HEAD` and `main`
- `origin/main` gets its own badge style
- Other branches get the default badge style
- Tags get a yellow badge style

### Step 4: Inject Into Template
Replace the hardcoded `c=[...]` array in the template with the real commit data.
Replace the `tg={...}` object with real tag data (hash→tag mapping).
Update the header stats (commit count, unpushed count, branch name, branch count, tag count).

To calculate unpushed commits:
```bash
git rev-list --count origin/main..HEAD 2>/dev/null || echo 0
```

### Step 5: Display in Editor
Use `set_editor_content` with the generated HTML. If there's an existing tab, update it with `tabIndex`.

**IMPORTANT**: Do NOT use `filePath` — render content directly in the editor to avoid Electron file:// issues.
**IMPORTANT**: Do NOT use Google Fonts or any CDN — the editor sandbox blocks external resources.
**IMPORTANT**: Keep total HTML under 15KB to avoid editor rendering issues.

### Step 6: Commit Type Colors
The template auto-detects commit types from prefixes:
- `feat:` → blue
- `fix:` → purple  
- `refactor:` → green
- `chore:` → gray
- `style:` → pink
- `docs:` → cyan
- `perf:` → orange

### Badge Styles
- **HEAD** → solid orange background (`bh` class)
- **main** (current branch) → orange border (`bb` class)
- **origin/*** → orange-red border (`br` class)
- **other branches** → green border (custom style)
- **tags** → yellow border (`bt` class)

## Guidelines
- Always use the real repo's data, never hardcode
- Keep to max 80 commits to stay under size limits
- The graph is a single linear lane (no multi-lane branching — keeps it clean and fast)
- Click on any row to copy the commit hash
- Pulsing animation on the HEAD commit
- If the repo has no commits, show a friendly message instead
