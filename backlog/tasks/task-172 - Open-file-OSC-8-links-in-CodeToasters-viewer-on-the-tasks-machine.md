---
id: TASK-172
title: Open file:// OSC 8 links in CodeToaster's viewer, on the task's machine
status: To Do
assignee: []
created_date: '2026-12-17T19:01:00Z'
labels: []
dependencies:
  - TASK-171
ordinal: 184000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Under the Ghostty identity (TASK-171) Claude Code wraps [Image #N] in OSC 8 links to file:// paths on the agent's machine (~/.claude/projects/.../images/N.png). The browser will not open file:// from an http page, and for a task on a federated peer the file is not on this machine, so TASK-171 left such links unlinked. Route a click on a file:// link to the daemon hosting the task (through /api/m/<peer>/ for a peer) and show the file in CodeToaster's viewer, e.g. a file tab. The daemon must only serve paths it is willing to expose (the task's tree and the agent's own project/image directory), not any path a program names.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Clicking a file:// OSC 8 link in a task terminal opens the file in CodeToaster, on the machine that hosts the task, including a federated peer
- [ ] #2 Paths outside the allowed roots are refused by the daemon, with a route test
- [ ] #3 http(s) link behaviour from TASK-171 is unchanged
<!-- AC:END -->
