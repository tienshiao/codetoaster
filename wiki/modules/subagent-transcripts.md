---
type: Module
title: Subagent transcripts
description: A task's Claude Code subagents are listed and followed live from the files Claude Code writes beside the task's transcript; a watcher on that directory sends a subagents frame naming the agents that wrote, and the client refetches the list and reads each open transcript on from the byte offset it reached.
tags: [module, agent, subagents, transcripts, watcher, hooks]
level: project
status: draft
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-22T06:55:00Z }
sources:
  - id: subagents
    resource: ../../src/lib/agent/subagents.ts
    title: src/lib/agent/subagents.ts
  - id: watchers
    resource: ../../src/lib/tasks/subagent-watchers.ts
    title: src/lib/tasks/subagent-watchers.ts
  - id: route
    resource: ../../src/api/subagents.ts
    title: src/api/subagents.ts
  - id: hooks
    resource: ../../src/lib/tasks/hooks.ts
    title: src/lib/tasks/hooks.ts
  - id: section
    resource: ../../src/frontend/components/SubagentsSection.tsx
    title: src/frontend/components/SubagentsSection.tsx
  - id: pane
    resource: ../../src/frontend/components/tabs/panes/SubagentPane.tsx
    title: src/frontend/components/tabs/panes/SubagentPane.tsx
  - id: task-173
    resource: "../../backlog/tasks/task-173 - Watch-a-tasks-subagents-live-without-going-through-the-parent-agent.md"
    title: "TASK-173 — Watch a task's subagents live, without going through the parent agent"
---

A task's agent shows only what it chooses to relay about the subagents it launches. Claude Code writes each subagent's conversation to a file of its own while it runs, so the daemon reads those files directly. Nothing goes through the parent agent, and the view is read-only: a subagent has no terminal to type into.[^task-173]

# The files

The layout is internal to Claude Code and undocumented. It was observed on 2.1.330:[^subagents]

```
<dir>/<sessionId>.jsonl                    the task's transcript (task.transcript_path)
<dir>/<sessionId>/subagents/
  agent-<id>.jsonl                         one subagent's conversation
  agent-<id>.meta.json                     agentType, description, name, spawnDepth,
                                           parentAgentId, requestShape, model,
                                           worktreePath (its own), inheritedWorktreePath
                                           (its launcher's), finished, toolUseId
  agent-<id>.forked-skill.json             skill-launched agents (ignored)
  workflows/<workflowId>/agent-<id>.*      agents a Workflow run started
```

- **Flat layout.** Agents of every depth sit in the one directory. A nested agent's `parentAgentId` names the agent that launched it, and the client builds the tree from that.
- **Append-only.** Lines are appended as each message completes and are never rewritten. That is what makes following a transcript by byte offset sound. Updates arrive per message, not per token.
- **Mixed contents.** A transcript holds more than conversation: `api-request*` and `data-flow-records` records, attachments (prompt snapshots, environment, dates) and `isMeta` user lines. Only `user` and `assistant` lines that are not meta become entries, one per content block: `prompt`, `text`, `thinking`, `tool_use` and `tool_result`. Each entry's text is cut at 20,000 characters and marked `truncated`.
- **Tolerant reads.** Every read tolerates the format changing. A missing directory, a malformed meta file or a torn line gives an empty or partial answer, never an error. A Claude Code that moves the files leaves the list empty.
- **One conversation at a time.** Only the task's current conversation is listed. After a `/clear` or a resume the transcript path moves, and the earlier session's subagents drop out of the list.

# Status

The files alone cannot say whether a subagent is still running. A killed subagent never writes an ending, and `finished: true` in the meta was missing on about 50 of roughly 1,000 surveyed runs that had plainly ended. So `subagentStatus` reads the files and the parent's state together, in this order:

1. **Finished** if the meta says `finished`, or the transcript's last conversational line ended the turn. That is an assistant `end_turn`, or a user line with `toolEndsTurn`, which marks the report a background agent sends its caller. Every finished transcript surveyed ended one of these two ways. The check reads the last 256 KiB of the file.
2. **Stopped** if the task is not live, or its agent is `exited` or `could_not_resume`. Such a subagent never reported an ending, and its process is gone.
3. **Stopped** if the agent was last written before the running agent process reported its session start. A resume keeps the session id, and with it the `subagents/` directory, so an unfinished agent from before was left behind by a process that no longer exists. `TaskHooks` records that start from every `SessionStart` except a compaction's.
4. **Finished** if the parent is `idle`. Claude Code sends a `Stop` with no background work only once every subagent has reported back.
5. **Finished** if the parent is `background` and the last `Stop`'s `background_tasks` names at least one of our agents but neither this one nor the top-level agent it descends from. The list names only the task agent's own launches, so a nested agent is read through its top-level ancestor, found by following `parentAgentId` upward. A list that names none of ours is ignored: its ids may not be agent ids, or the outstanding work may be a shell. `TaskHooks` keeps the ids in memory per task and forgets them with the process.
6. **Running** otherwise.

# Following it live

`SubagentWatchers` keeps a recursive watch on the directory holding each live task's transcript, while a browser is connected. It is reconciled from the same calls as the checkout watcher. The watch is on the transcript's directory rather than on `subagents/`, because `subagents/` does not exist until the first subagent starts and a watch cannot be opened on a missing directory. The stream is shared through the [watch pool](/modules/change-watcher.md). Paths outside `<sessionId>/subagents/` are dropped, which includes the parent transcript, written on every message.[^watchers]

Changes are coalesced: 200 ms of quiet, at most 1 s. Each flush sends one `{ type: "subagents", taskId, agents }` frame naming the agents that wrote. The frame carries no content. The client refetches the list and reads each open transcript on from where it got to.

**State changes.** Status also depends on the parent's lifecycle and agent state, and neither of those writes a file. The reconcile that runs on every row broadcast therefore compares each watched task's `lifecycle/agent_state` and transcript path with the last values it saw. When either changes, the reconcile sends a frame with `agents: []`, which means the list is stale but no transcript changed. This also happens as a task leaves `live`, just before its watch stops, and after a `/clear` or a resume onto another session, which moves the transcript path without necessarily moving the state.

**Testing against Bun's FSEvents.** The watcher tests drive a fake `fs.watch` through `WatchPool`'s injected watch function. On Bun 1.4.4, a recursive FSEvents stream opened soon after another one closed sometimes delivered nothing for seconds. Every write was lost in that window, not just the first. Against a real stream, the tests failed about one run in eight. The daemon's watches are long-lived, so in production the risk is a missed update right after a watch reopens, and the next write or the next parent state change makes up for it.

# The Explorer section and the tab

These are in the browser half (TASK-173.2).

**Rail item.** Subagents is an Explorer section beside Processes. Subagents run inside the parent `claude` process, so they never appear under Processes. The rail shows the item for a task root once the task has any subagents, or while Subagents is the section on screen. A task that never fans out would otherwise carry an item that always opens onto nothing. The item's count is the number of subagents running, so it reads with the panel shut.[^section]

**The list (TASK-175).** A conversation keeps every subagent it ever launched, so a coordinator that hands out tickets collects many. `subagentGroups` takes the tree `subagentTree` builds from `parentAgentId` and makes one group per top-level agent. An agent whose parent is not listed, such as a workflow's agent, is top-level.

- **Order.** Groups with anything running come first, the latest started on top. Start time does not move, whereas ordering by activity would swap rows on every line written. The rest follow under a Finished heading, the latest to write first.
- **Folding.** Nested agents fold under their group's row, which counts them. A group is open while a nested agent runs, unless the user has folded or opened it. That choice is held in the `explorer` view slot.
- **Older groups.** Only the latest 10 finished groups show until the rest are asked for.
- **Filter.** Past 8 agents a filter appears. It matches every word against one agent's description, name, type, workflow, worktree name or id. It searches older and nested agents too, and keeps a matching group whole.

Each row shows a status dot (running as busy, finished as idle, stopped as exited), the description, the worktree unless Claude Code generated its name (`agent-<hex>`), the type unless it is `general-purpose`, and an age: since it started while running, since it last wrote after.[^section]

**Opening a tab.** A click previews a `subagent` tab, and a double-click pins it. The tab key is `subagent:<id>`. The description rides on the descriptor as `label` and is not part of the key, so a tab reopened from `?tab=` shows a short id until the section opens it again.

**The pane.** `SubagentPane` draws the transcript read-only. The prompt sits in a box, cut short by height when it is long, until opened. Replies are shown whole. Thinking, and each tool call together with its result, start as one collapsed line. A tool call's line summarises it from its input: the command, file, pattern, URL and so on. Opened, it lists the input field by field with real line breaks, an edit's two sides tinted as removed and added; input over the size cap has its long strings shortened, so it still parses.[^pane]

**Markdown (TASK-174).** The prompt, replies, thinking, and the results of tools that answer in prose (`Agent`, `Task`, `WebFetch`) render through the file view's [Markdown preview](/modules/markdown-preview.md), with single line breaks kept. Other results stay verbatim. Many agents deliver their answer through a `SubagentHandback` call rather than a reply, so `reportOf` lifts its `message` out and the pane shows it open, as the report.

The preview runs in its `untrusted` mode. A subagent may repeat a page it fetched, and a remote image is a request carrying whatever its URL says, sent by merely showing it. So a remote image becomes a link, a mermaid fence stays source (a node can name an image), and a repository link is its text, since the pane does not open files. Text markdown cannot draw is shown as it is: an error boundary catches nesting deep enough to overflow the parser, and `drawableAsMarkdown` refuses a table that would pad out to a huge one.

**Reading on.** The transcript query, `useSubagentTranscript`, keeps every entry read so far plus the byte offset. Each refetch reads on from that offset, so an invalidation appends. A `reset` answer replaces what is held, and a 404 becomes a notice over what was already read.

**Scroll position.** It lives in the view store's `subagent` slot. `null` means following the end, which is how a fresh tab starts and where it stays while the reader is at the bottom. A number is a place the reader scrolled to, held while new entries arrive and restored on remount.

# Routes

The list is read again whenever any agent writes, so what a transcript's tail and a meta file said is kept until the file's size or mtime moves; the transcript route reads its file on every request. A peer's task is reached through the federation proxy, which forwards any `/api/…` path.[^route]

- `GET /api/tasks/:id/subagents` returns `{ live, agents }`, oldest first. A task with no transcript or no subagents gets an empty list, and an unknown task gets 404.
- `GET /api/tasks/:id/subagents/:agentId/transcript?from=<byte offset>` returns `{ entries, offset, more, reset }`:
  - **Complete lines only.** A line still being written is left for the next read.
  - **`more`.** A read stops after 2 MiB, and `more: true` says to ask again from `offset`. A single line longer than that cap is skipped unparsed; it is a prompt snapshot, never conversation.
  - **`reset`.** An offset past the end of the file means the file was replaced. The read restarts from the top and sets `reset: true`, so the client replaces what it holds.
  - **Errors.** A malformed agent id or offset gets 400. An unknown task or agent gets 404.

# Related

- The task's processes, which do not include subagents because those run inside the parent `claude` process: [Task processes and ports](/modules/task-processes.md).
- What `background_tasks` means for harvesting: [Task suspension and the idle harvester](/modules/task-suspension.md).

[^subagents]: src/lib/agent/subagents.ts
[^watchers]: src/lib/tasks/subagent-watchers.ts
[^route]: src/api/subagents.ts
[^section]: src/frontend/components/SubagentsSection.tsx
[^pane]: src/frontend/components/tabs/panes/SubagentPane.tsx
[^task-173]: TASK-173 — Watch a task's subagents live, without going through the parent agent
