---
id: TASK-169.3
title: >-
  Deliver messages into live Claude Code tasks through the session messaging
  socket
status: To Do
assignee: []
created_date: '2026-12-14T19:53:00Z'
labels:
  - federation
  - agent
dependencies:
  - TASK-169.2
references:
  - src/cli/hook.ts
  - src/lib/agent/settings.ts
  - src/lib/agent/hook-state.ts
  - https://code.claude.com/docs/en/cross-session-messaging.md
parent_task_id: TASK-169
ordinal: 179000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A stored message is no use until the agent reads it, and an idle agent runs nothing that could fetch it. TASK-169.1 showed (Claude Code 2.1.346) that a line posted to the session messaging socket wakes an idle agent and reaches a busy one at its next tool result, without touching the PTY. Its notes hold the details this work depends on: the socket path arrives in the hook env and changes on every start; the line format is {"type":"user","from":...,"message":{"role":"user","content":...}} with no ack; a task in bypassPermissions holds messages unless crossSessionInbound is accept in --settings; the model never sees the from field and is told to answer with SendMessage, which cannot reach another machine; identical repeats are dropped. Non-Claude profiles have no socket and no hooks.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 The hook relay reports the session socket path to the daemon on every SessionStart, and the daemon forgets it when the session ends
- [ ] #2 Task settings written for every Claude Code task set crossSessionInbound to accept, so delivery does not depend on the task permission mode
- [ ] #3 A message to a live task is posted to its socket, wakes it when idle and reaches it mid-turn, and is marked delivered; a failed post leaves it queued
- [ ] #4 The delivered text carries a header naming the sender task and machine, a message id, and the exact codetoaster send command to reply with, and says it comes from another agent
- [ ] #5 A message to a non-Claude task is refused with a clear error, or another behaviour is decided and documented
- [ ] #6 Tests cover socket reporting, settings, header framing and delivery against a fake socket; a real two-task exchange is driven on an isolated server through /verify
<!-- AC:END -->
