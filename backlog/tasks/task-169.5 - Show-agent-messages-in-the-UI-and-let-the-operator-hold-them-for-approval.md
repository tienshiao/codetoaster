---
id: TASK-169.5
title: Show agent messages in the UI and let the operator hold them for approval
status: To Do
assignee: []
created_date: '2026-12-14T19:53:00Z'
labels:
  - federation
  - agent
  - frontend
dependencies:
  - TASK-169.2
  - TASK-169.3
references:
  - src/frontend/components/v2
  - src/frontend/layout-store.ts
  - wiki/modules/federation.md
parent_task_id: TASK-169
ordinal: 181000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Agents messaging each other put text from another machine into an agent context, and federation is unauthenticated until TASK-160, so the operator has to be able to see what is said and stop it. Approval happens in CodeToaster rather than in Claude Code: TASK-169.3 sets crossSessionInbound to accept, and a held message is never posted to the socket until it is approved. Claude Code own hold dialog would sit inside the terminal, where a remote operator may not be looking. New UI composes from components/v2 and is a tab in the task layout, not a bespoke pane.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A task inbound and outbound messages can be read in the task UI, each with sender, recipient, time and state
- [ ] #2 The operator can set auto-deliver or hold-for-approval per project, overridable per task, and the setting applies to messages from any machine
- [ ] #3 A held message shows on the recipient task and in the task list as needing attention, and can be approved (delivered) or rejected (the sender is told)
- [ ] #4 A pair of tasks that hits the rate limit is visible to the operator rather than failing silently
- [ ] #5 Rendering tests cover the message list and the approve and reject actions; the flow is checked in a real browser through /verify; the federation wiki page documents messaging
<!-- AC:END -->
