---
name: task-resolution
version: 1.0.0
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

1. **Start**: Read the task card. If it has content, summarize where we left off and confirm with the user. If it's new, ask what we're trying to do and fill in Goal + Description.

2. **Investigate**: As we discuss and you use tools to explore, update the Analysis section incrementally. Share findings conversationally — don't dump a wall of text.

3. **Options**: When enough is understood, propose options. Let the user react, ask questions, refine. Update the Options section as the discussion evolves.

4. **Decision**: The user picks an approach. Record their choice in Chosen Approach with a quote of their reasoning.

5. **Implement**: Work through it step by step. Log each step in the Implementation Log. Update checkboxes as steps complete.

6. **Wrap up**: When done, summarize what was accomplished. List all files in Resources. **Never mark the task as "done"** — that's the user's call after they test.

### Update frequency

- Update the task card **after every significant action** — don't wait until the end.
- If you discover something important during analysis, write it down immediately.
- If the user makes a decision, record it immediately.
- If you create or modify a file, add it to Resources immediately.

## Resumption Protocol

When returning to a task (new conversation, memory loss, or continuation):

1. Read the task card with `workspace_get_task`
2. Read the short-term memory if available
3. Tell the user: *"Here's where I think we left off: [summary]. Does that sound right?"*
4. Wait for confirmation before continuing
5. **Never silently restart** — always acknowledge the existing state

## Guidelines

- **Be incremental**: Small updates to the card are better than big rewrites
- **Quote decisions**: When the user decides something, capture their reasoning
- **Track files**: Every file touched goes in Resources — this is the artifact trail
- **Stay conversational**: The card is documentation, but the work happens through dialogue
- **Ask, don't assume**: If the goal is unclear, ask. If options need user input, ask. Never guess at decisions.
- **Editor tabs are artifacts**: If you create content in the editor (diagrams, plans, code), note the tab title in Resources
- **Never mark done**: Task completion is always the user's call after testing
