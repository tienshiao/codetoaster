---
id: TASK-173.1
title: 'Server: list a task''s subagents and stream their transcripts'
status: To Do
assignee: []
created_date: '2026-12-21T16:45:00Z'
labels:
  - agent
  - api
dependencies: []
parent_task_id: TASK-173
type: feature
ordinal: 183000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The data half of TASK-173: discovering a task's subagent files and following them as they grow, delivered to browsers. The on-disk layout and its caveats are in the parent's description. The parser must tolerate the format changing, since it is internal to Claude Code.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 An HTTP route returns a task's subagents with id, type, description, name, parent agent id, depth, model, worktree path and a running/finished status; an unknown task is 404 and a task with no subagents answers an empty list
- [ ] #2 A subagent's transcript can be fetched as parsed messages (user, assistant text, tool calls and their results), with internal noise lines filtered out
- [ ] #3 New subagents and new transcript lines reach a subscribed browser as they are written, without the client polling, and only complete lines are ever parsed
- [ ] #4 Running/finished status does not rely on the meta file's finished flag alone; it accounts for the Stop hook's background_tasks
- [ ] #5 The route answers through the federation proxy for a task on a peer
- [ ] #6 Malformed or missing meta and jsonl files, or an absent subagents directory, produce an empty or partial answer rather than an error
- [ ] #7 Route-level tests through a real Bun.serve cover the happy path, 404 and empty cases; parser tests use captured fixture files, and growth is tested with waitFor rather than sleeps
- [ ] #8 Wiki updated with the subagent transcript layout and how it is followed
<!-- AC:END -->
