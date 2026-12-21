---
id: TASK-173.1
title: 'Server: list a task''s subagents and stream their transcripts'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-21T16:45:00Z'
updated_date: '2026-12-21T22:07:00Z'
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
- [x] #1 An HTTP route returns a task's subagents with id, type, description, name, parent agent id, depth, model, worktree path and a running/finished status; an unknown task is 404 and a task with no subagents answers an empty list
- [x] #2 A subagent's transcript can be fetched as parsed messages (user, assistant text, tool calls and their results), with internal noise lines filtered out
- [x] #3 New subagents and new transcript lines reach a subscribed browser as they are written, without the client polling, and only complete lines are ever parsed
- [x] #4 Running/finished status does not rely on the meta file's finished flag alone; it accounts for the Stop hook's background_tasks
- [x] #5 The route answers through the federation proxy for a task on a peer
- [x] #6 Malformed or missing meta and jsonl files, or an absent subagents directory, produce an empty or partial answer rather than an error
- [x] #7 Route-level tests through a real Bun.serve cover the happy path, 404 and empty cases; parser tests use captured fixture files, and growth is tested with waitFor rather than sleeps
- [x] #8 Wiki updated with the subagent transcript layout and how it is followed
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. lib/agent/subagents.ts (pure, fs-tolerant): subagentsDirFor(transcript_path) = <dir>/<sessionId>/subagents; listSubagentFiles walks it and workflows/<wf>/ for agent-<id>.meta.json/.jsonl; parseMeta defensive; readTranscriptFrom(path, offset) reads only complete lines from a byte offset and returns {messages, offset}; parseTranscriptLine maps user/assistant/attachment lines to SubagentMessage (text, tool_use, tool_result, truncated) and drops api-request*, data-flow-records and meta lines; tailEndsTurn reads the last conversational line (assistant end_turn, or user toolEndsTurn). 2. Status: subagentStatus pure — finished when meta.finished or the tail ended its turn; stopped when the task is not live or its agent_state is exited/could_not_resume, or when idle (a Stop with no background work means nothing is running); a background Stop whose background_tasks ids include known agents marks unlisted ones finished; otherwise running. TaskHooks keeps the last Stop's background ids per task (in memory, forgotten with the process). 3. types/subagents.ts shared SubagentInfo/SubagentMessage/responses. 4. lib/tasks/subagent-watchers.ts mirrors CheckoutWatchers: per live task with a transcript_path while a client is connected, a recursive watchPool stream on dirname(transcript_path), filtered to <sessionId>/subagents/, coalesced (settle/max-wait) into a socket frame {type: subagents, taskId, agents: string[]}; reconciled from the manager's existing reconcile/stop hooks; a Stop hook also sends one so status moves. 5. api/subagents.ts: GET /api/tasks/:id/subagents and GET /api/tasks/:id/subagents/:agentId/transcript?from=N (400 bad agentId/from, 404 task/agent), registered in server.ts; federation proxy is path-blind so peers work. 6. Tests: parser/status unit tests on captured-shape fixtures, watcher test with waitFor, route tests through Bun.serve. 7. Wiki page modules/subagent-transcripts.md + index + log.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Verified on an isolated server (port 4599, scratch db, shell task, hooks posted to point its transcript at a fixture session holding copies of two real subagent runs plus a synthetic one): list and transcript routes answered as intended, 400 for a malformed id or offset, 404 for an unknown task or agent; a WebSocket client received a subagents frame naming the agent it appended to. Frame latency was ~27-36s because fseventsd was pinned at 100% CPU machine-wide during the session; the same load made the pre-existing FSEvents-backed watcher.test.ts fail (untouched by this branch). Peer support is by construction: rootApi prefixes /api/m/<machine> and the hub proxy forwards any /api path, shared with every task route; not exercised against a live peer. Parser fixtures are cut-down captured line shapes (test/subagent-fixtures.ts) rather than copied files.

Federation exercised after the first summary: two isolated daemons (peer on 4598, hub on 4599 with --peers naming it). A task created on the peer through /api/m/peerbox/tasks answered /api/m/peerbox/tasks/:id/subagents and its transcript route through the hub (200, and 404 for an unknown agent), and a socket on the hub's /terminal?machine=peerbox received the peer's subagents frame for an appended line, so a tunnelled viewer counts as a client on the peer and the frame reaches the per-machine onMessage branch that invalidates. watcher.test.ts's import closure (10 files) has no overlap with this branch's changes, so its FSEvents failures are on code identical to main; rerun alone at load ~19 it still failed 7 of 21. The unread-result row's copy was softened to not claim a cause, with a render case.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Server half of watching a task's subagents. lib/agent/subagents.ts reads Claude Code's <sessionId>/subagents/ layout (meta, transcripts, workflows/) defensively: listSubagents with a status ladder (meta finished or a transcript that ended its turn; stopped when the parent is not running or the agent was last written before the current process's session started; finished when the parent is idle; background Stop ids read per top-level agent; else running), readTranscriptFrom reading complete lines from a byte offset with a 2 MiB cap, a skip for single oversized lines, reset on truncation and 404 for a removed file. TaskHooks keeps the last Stop's background ids and the session start. SubagentWatchers holds a recursive watch on the transcript's directory per live task while a client is connected and sends a subagents frame naming the agents that wrote, plus an empty one when the parent's state or transcript path moves. Routes GET /api/tasks/:id/subagents and /subagents/:agentId/transcript?from=. Code review (high, --fix; the first run died on a network error) found 7 important issues; 6 fixed by the review with tests (resume leaving dead agents running, nested agents under a background agent, a removed file read as reset, a frame lost during first load, transcripts cut at the page cap, /clear not refreshing the list); the 7th (a result line over 2 MiB leaving its call 'waiting' forever) handled in the pane: a call the agent has written past reads as done with its result not shown, covered by unit and render tests. Verification: isolated server with a fixture session (routes 200/400/404, socket frame, browser live append, scroll hold, finished flip) and a two-daemon federation run (routes and frame through the hub). Live latency was 27-45s throughout because fseventsd was pinned at 100% CPU machine-wide; under normal load it is unmeasured. Parser fixtures are cut-down captured line shapes, and watcher growth is tested through a fake fs.watch rather than waitFor on real FSEvents, which dropped events. bun run typecheck clean; test:render pass; test:unit 2628 pass with failures only in watcher.test.ts, whose code under test is unchanged from main and fails alone under the same load. Wiki: modules/subagent-transcripts.md.
<!-- SECTION:FINAL_SUMMARY:END -->
