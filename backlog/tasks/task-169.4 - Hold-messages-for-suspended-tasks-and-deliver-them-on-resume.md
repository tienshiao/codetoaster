---
id: TASK-169.4
title: Hold messages for suspended tasks and deliver them on resume
status: To Do
assignee: []
created_date: '2026-12-14T19:53:00Z'
labels:
  - federation
  - agent
dependencies:
  - TASK-169.3
references:
  - src/lib/tasks
  - wiki/modules/task-suspension.md
parent_task_id: TASK-169
ordinal: 180000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The harvester suspends a task after it has been idle for harvest_after (30 minutes by default), and a suspended task has no process and no socket, so a message sent to it cannot be delivered then. The task it came from may be waiting on the answer, so the sender needs to know the message is waiting and not lost. Whether a message should also resume the task, so a waiting agent is answered without the operator, is an open product decision.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A message to a suspended task stays queued and the sender is told it is waiting for the task to resume
- [ ] #2 Queued messages are delivered in order once the resumed session reports its socket, and none is delivered twice across a daemon restart
- [ ] #3 Whether a message resumes a suspended task is decided with the user, implemented, and documented
- [ ] #4 Tests cover queueing while suspended and delivery after resume, including a restart in between
<!-- AC:END -->
