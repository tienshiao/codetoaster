---
id: TASK-173.2
title: 'UI: subagent list and a read-only subagent transcript tab'
status: To Do
assignee: []
created_date: '2026-12-21T16:46:00Z'
updated_date: '2026-12-21T16:50:00Z'
labels:
  - frontend
dependencies:
  - TASK-173.1
parent_task_id: TASK-173
type: feature
ordinal: 184000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The browser half of TASK-173: letting the user find a running subagent and watch it. The list is an Explorer section in the right rail beside Processes (TASK-138.1): both are task-scoped, read-only trees of what the agent fanned out into, and subagents never appear under Processes because they run inside the parent claude process. A subagent has no terminal, so its view is a rendered conversation, not an xterm, and it opens as a tab in the task layout rather than a bespoke pane.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 An Explorer section beside Processes lists the task's subagents as a tree (nested agents under their parent), each row showing description, type, a running/finished state and, when it has one, the worktree it runs in; it updates live as agents start and finish
- [ ] #2 The section header shows how many subagents are running, visible while the section is collapsed
- [ ] #3 Choosing a subagent opens or focuses a subagent tab in the task's tab layout, and the tab survives switching tasks and reloading
- [ ] #4 The tab renders the conversation read-only (prompt, assistant text, tool calls and results, collapsed where long) and appends new messages live, keeping the scroll position unless the user is at the bottom
- [ ] #5 A subagent tab whose agent has finished stays readable; one whose files have disappeared says so rather than going blank
- [ ] #6 Built from components/v2 with semantic tokens only
- [ ] #7 Rendering tests cover live append and remount; verified in a real browser against a task running a background subagent
<!-- AC:END -->
