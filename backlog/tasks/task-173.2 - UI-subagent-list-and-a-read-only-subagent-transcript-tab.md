---
id: TASK-173.2
title: 'UI: subagent list and a read-only subagent transcript tab'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-21T16:46:00Z'
updated_date: '2026-12-22T06:22:00Z'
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
- [x] #1 An Explorer section beside Processes lists the task's subagents as a tree (nested agents under their parent), each row showing description, type, a running/finished state and, when it has one, the worktree it runs in; it updates live as agents start and finish
- [x] #2 The section header shows how many subagents are running, visible while the section is collapsed
- [x] #3 Choosing a subagent opens or focuses a subagent tab in the task's tab layout, and the tab survives switching tasks and reloading
- [x] #4 The tab renders the conversation read-only (prompt, assistant text, tool calls and results, collapsed where long) and appends new messages live, keeping the scroll position unless the user is at the bottom
- [x] #5 A subagent tab whose agent has finished stays readable; one whose files have disappeared says so rather than going blank
- [x] #6 Built from components/v2 with semantic tokens only
- [x] #7 Rendering tests cover live append and remount; verified in a real browser against a task running a background subagent
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. query-keys: subagents(id), subagentTranscript(id, agentId). 2. hooks/use-subagents.ts: useSubagents(root) lists a task root's subagents (react-query, no polling); useSubagentTranscript(root, agentId) reads on from the cached byte offset, looping while more and replacing on reset, so an invalidation appends. 3. TaskContext: a subagents frame invalidates the task's list and the transcripts of the agents it names (an empty list is a parent-state change: list only). 4. explorer-store gains Subagents after Processes; the rail shows it for a task root once the task has subagents (or while it is the section showing), with the running count as the item's count. 5. SubagentsSection: tree from parentAgentId (orphans and workflow agents at the root, workflow named), each row a status dot, description, type and worktree basename; click previews the tab, double-click pins. 6. layout-store: a subagent descriptor {agentId, label?} keyed subagent:<id>, round-tripping through descriptorFromKey and isDescriptor; TabStrip TAB_KINDS icon; tab-labels presents the label or a short id; TabPane renders SubagentPane. 7. view-state-store: subagent slot {scrollTop: number|null}, null meaning follow the end; persisted and prunable. 8. SubagentPane: the transcript read-only — prompt, text, collapsible thinking and tool calls paired with their results, long text collapsed — following new entries while at the bottom and holding the place otherwise; a 404 says the files are gone. 9. Tests: layout-store key round-trip, tab-labels, rail/section logic, a rendering test for live append and remount; browser check via verify.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Verified in Chrome against the isolated server: the Subagents rail item appeared for the task with a running count of 1, the section listed three agents with status dots, clicking one opened a preview subagent tab with its description, type, model and status; appending to its transcript showed the new tool call live while pinned to the end, scrolling to 200px held that place through further appends and through switching to the Agent tab and back; an end_turn line flipped the header and row to finished and cleared the rail count; a real claude-code-guide transcript showed its prompt and collapsed WebFetch calls, one expanded with its input and paired result.

AC 7 was left unchecked when this was marked Done: the browser check had used a fixture agent. Since checked, during TASK-174, against a real running background subagent, through a shell task pointed at its parent session's transcript.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Browser half of watching a task's subagents. Explorer gains a Subagents section beside Processes (subagents run inside the parent claude process, so Processes never shows them), on the rail once the task has any or while it is the section shown, with the running count on the rail item. The section draws a tree from parentAgentId (status dot, description, type, worktree) and opens a subagent tab, previewed on click and pinned on double-click. New tab kind subagent keyed subagent:<agentId>, the description riding as a label outside the key; SubagentPane renders the transcript read-only: prompt box, prose cut past 16 lines, thinking and tool calls collapsed to one line each with a summary from their input and the result paired under the call, a notice when the files are gone. useSubagentTranscript keeps entries plus the byte offset so a subagents frame's invalidation appends; the view store's subagent slot holds the scroll place (null follows the end) and expanded entries across unmounts. TaskContext turns subagents frames into invalidations (subagentInvalidations). Tests: tree/summary/pairing unit tests, layout key round-trip and label tests, invalidation tests, a rendering test for live append, remount scroll, gone notice, section and rail. Code review and verification are summarised on TASK-173.1 (one branch); browser verification passed as noted.
<!-- SECTION:FINAL_SUMMARY:END -->
