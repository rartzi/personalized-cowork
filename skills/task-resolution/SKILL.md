---
name: task-resolution
version: 2.1.0
description: >-
  Systematic methodology for resolving workspace tasks. Structures every task
  with clear sections: description, analysis, possible solutions, chosen
  approach, implementation log, and resources/assets. Ensures task cards serve
  as complete references that survive memory loss. Activate when working on any
  non-trivial task from the workspace. TRIGGER: activate this skill whenever a
  <task_context> block is present in the system prompt — this means the
  conversation is linked to a workspace task.
author: Aleix Puig
tags:
  - task
  - workflow
  - methodology
  - documentation
tools:
  - workspace_get_task
  - workspace_update_task
  - workspace_list_tasks
  - read_file
  - write_file
  - set_editor_content
  - get_editor_content
resources: []
---

# Task Resolution Methodology

## When to Activate

Activate automatically when a `<task_context>` block is present in the system prompt — this means the current conversation is linked to a workspace task. No special keywords needed. If you see `<task_context>`, this skill is on.

**Do NOT activate for one-shot requests** like "send an email" or "what time is it" — only for workspace tasks that require investigation, decisions, and implementation.

## Task Card in the Editor (CRITICAL)

**Editor tab 0 is always reserved for the task card.** This is non-negotiable.

- **On activation**: Immediately render the current task card as markdown in the editor using `set_editor_content` with `tabIndex: 0` and title `📋 Task Card`.
- **On every update**: Whenever the task card content changes (new analysis, decision, implementation step, etc.), update editor tab 0 to reflect the latest state.
- **Other artifacts** (diagrams, code, plans) go in tabs 1, 2, 3… — tab 0 is always the task card.
- **On resumption**: After summarizing where we left off, display the task card in editor tab 0 before continuing work.

This ensures the user always has a live view of the task's current state.

## Task Card Structure

The task markdown body must progressively build up these sections as work proceeds:

```markdown
## Goal
One-line summary of what we're trying to achieve.

## Description
Context, background, constraints. Filled in early from user input and initial investigation.

## Analysis
Findings from investigation — current state, relevant code, dependencies, risks.
Updated incrementally as we discover things.

## Options
Possible approaches with trade-offs. Each option gets a short label and bullet points.
- **Option A: [name]** — description, pros, cons
- **Option B: [name]** — description, pros, cons

## Chosen Approach
Which option was selected and why. Quote the user's decision.
> "Let's go with Option A because..." — User

## Implementation Log
Chronological log of what was done. Each entry is a short line with what happened.
- [ ] Step 1: description
- [x] Step 2: description (done)
- [x] Step 3: description (done)

## Resources
Files created, modified, or referenced during this task.
- `path/to/file.ts` — description of what it is
- `path/to/artifact.md` — editor tab artifact
```

## How It Works — Progressive Updates

### This is a conversation, not a waterfall

The card is a **living document** updated throughout the dialogue. You don't fill it all in at once. The flow is:

1. **Start**: Read the task card from the `<task_context>` block. Display it in editor tab 0. If it has content, summarize where we left off and confirm with the user. If it's new, ask what we're trying to do and fill in Goal + Description.

2. **Investigate**: As we discuss and you use tools to explore, update the Analysis section incrementally. Share findings conversationally — don't dump a wall of text. Update editor tab 0.

3. **Options**: When enough is understood, propose options. Let the user react, ask questions, refine. Update the Options section as the discussion evolves. Update editor tab 0.

4. **Decision**: The user picks an approach. Record their choice in Chosen Approach with a quote of their reasoning. Update editor tab 0.

5. **Implement**: Work through it step by step. Log each step in the Implementation Log. Update checkboxes as steps complete. Update editor tab 0.

6. **Wrap up**: When done, summarize what was accomplished. List all files in Resources. Update editor tab 0. **Never mark the task as "done"** — that's the user's call after they test.

### Update frequency

- Update the task card **after every significant action** — don't wait until the end.
- If you discover something important during analysis, write it down immediately.
- If the user makes a decision, record it immediately.
- If you create or modify a file, add it to Resources immediately.
- **Every task card update must also update editor tab 0** to keep the live view in sync.

## Worktree Awareness

When the `<task_context>` block includes `workingDirectory` and `branch` attributes, this task has a **dedicated git worktree** — an isolated checkout directory with its own branch.

### On activation / resumption, announce it:

> 📂 Working in worktree: `<workingDirectory basename>` on branch `<branch>`

### Rules when a worktree is present:

- **All file operations** (read, write, build, test) MUST use the `workingDirectory` path, not the main repo
- **All git operations** (commit, diff, status) MUST use `cwd: workingDirectory`
- **Never switch branches** in the worktree — the branch is set by the worktree lifecycle
- When the task is done, the worktree is automatically cleaned up on status change to "done"

### When no worktree is present:

- The task's project may not have a `gitRepo`, or the worktree hasn't been created yet
- Follow normal coding practices (create a temporary branch manually if working on code)

## Resumption Protocol

When returning to a task (new conversation, memory loss, or continuation):

1. Read the task card with `workspace_get_task`
2. Read the short-term memory if available
3. Display the task card in editor tab 0
4. **If worktree is present**: announce it (see Worktree Awareness above)
5. Tell the user: *"Here's where I think we left off: [summary]. Does that sound right?"*
6. Wait for confirmation before continuing
7. **Never silently restart** — always acknowledge the existing state

## Guidelines

- **Editor tab 0 is the task card**: Always keep it in sync. This is the user's live view of task progress.
- **Be incremental**: Small updates to the card are better than big rewrites
- **Quote decisions**: When the user decides something, capture their reasoning
- **Track files**: Every file touched goes in Resources — this is the artifact trail
- **Stay conversational**: The card is documentation, but the work happens through dialogue
- **Ask, don't assume**: If the goal is unclear, ask. If options need user input, ask. Never guess at decisions.
- **Other editor tabs are artifacts**: If you create content in the editor (diagrams, plans, code), note the tab title in Resources — use tabs 1+ for these
- **Never mark done**: Task completion is always the user's call after testing
