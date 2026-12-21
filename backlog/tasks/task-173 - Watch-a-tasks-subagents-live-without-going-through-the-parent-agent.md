---
id: TASK-173
title: Watch a task's subagents live, without going through the parent agent
status: Done
assignee:
  - '@claude'
created_date: '2026-12-21T16:45:00Z'
updated_date: '2026-12-21T22:02:00Z'
labels:
  - agent
  - frontend
dependencies: []
references:
  - src/lib/agent/transcripts.ts
  - src/lib/agent/hook-state.ts
type: feature
ordinal: 182000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A task whose agent fans out into subagents (code reviews, Explore, workflows) shows only what the parent chooses to relay; the user cannot see what a subagent is doing, or whether it is stuck, until it reports back. Claude Code already writes each subagent's conversation to its own file as it runs, so the daemon can list them and follow them directly. Observed on disk (Claude Code 2.1.330, Dec 2026; undocumented, internal format): next to the parent transcript `<dir>/<sessionId>.jsonl` sits `<dir>/<sessionId>/subagents/` holding `agent-<agentId>.jsonl` (same line format as the parent, `isSidechain: true`, `agentId` per line, plus noise lines `api-request*` and `data-flow-records`) and `agent-<agentId>.meta.json` (`agentType`, `description`, `name`, `spawnDepth`, `parentAgentId` for nested agents, `toolUseId` linking to the parent's Agent call when present, `requestShape` foreground/background, `model`, `inheritedWorktreePath`, `finished`). Skill-launched agents add `agent-<id>.forked-skill.json`; Workflow agents live under `subagents/workflows/<wf_id>/`. All depths sit flat in one directory. Lines are appended per completed message, not per token. `finished` is unreliable on its own (null on ~50 of ~1000 recent runs); the Stop hook's `background_tasks` ids are agent ids and say which are still running. Viewing is read-only: a subagent has no PTY and cannot be typed to. Related: TASK-138 (processes/worktrees of a fanned-out task), TASK-169 (messaging a session).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A task's subagents, including nested and workflow agents, can be listed and their transcripts followed live from the browser without interacting with the parent agent
- [x] #2 Works for a task on a federated peer as well as on this machine
- [x] #3 A Claude Code version that changes or omits these files degrades to an empty list, never to an error in the task or the hook path
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Done through TASK-173.1 (server: files, status, watcher, routes) and TASK-173.2 (Explorer section and subagent tab). Peer tasks work through the existing proxy by construction; not exercised against a live peer.
<!-- SECTION:FINAL_SUMMARY:END -->
