---
id: TASK-169.1
title: >-
  Spike: can the daemon deliver to a Claude Code session through its messaging
  socket
status: To Do
assignee: []
created_date: '2026-12-14T16:44:00Z'
labels:
  - federation
  - agent
  - spike
dependencies: []
references:
  - https://code.claude.com/docs/en/cross-session-messaging.md
  - https://code.claude.com/docs/en/settings-reference#crosssessioninbound
  - https://code.claude.com/docs/en/hooks
parent_task_id: TASK-169
ordinal: 177000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
TASK-169 rests on Claude Code cross-session messaging, but the docs leave two things unstated: whether a message posted by a process that is not the session child (the CodeToaster daemon) wakes an idle session, and whether CLAUDE_CODE_MESSAGING_SOCKET actually reaches the hook environment of a session started with --settings. The design picks between the socket and the asyncRewake Stop-hook fallback on this result, so it is settled by experiment before any build work. Findings, the Claude Code version tested and any message framing or auth details belong in the task notes.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Recorded whether CLAUDE_CODE_MESSAGING_SOCKET (and the token variable) is present in the environment of a SessionStart hook in a CodeToaster-spawned task
- [ ] #2 Recorded whether a message posted to that socket from an outside process starts a new turn in an idle session, and what crossSessionInbound setting that needs
- [ ] #3 Recorded how a message posted mid-turn is received, and what the agent sees as its sender
- [ ] #4 If the socket route fails, an asyncRewake Stop hook that exits 2 is tried the same way and its result recorded, including how the timeout re-arm behaves
- [ ] #5 A recommendation for the delivery mechanism is written into TASK-169
<!-- AC:END -->
