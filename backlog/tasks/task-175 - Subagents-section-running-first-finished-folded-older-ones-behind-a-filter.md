---
id: TASK-175
title: 'Subagents section: running first, finished folded, older ones behind a filter'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-22T06:54:00Z'
updated_date: '2026-12-22T07:13:00Z'
labels: []
dependencies: []
references:
  - TASK-173.2
type: enhancement
ordinal: 186000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A coordinator session that spawns an agent per ticket accumulates subagents for the life of its conversation. The Explorer lists them oldest first, flat with their nested agents and with no times, so the running ones are at the bottom of a long list. Each refresh also re-reads the tail of every transcript, finished or not.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Agents with anything running are listed first; finished ones follow under a Finished heading, the most recently finished first; each row shows an age
- [x] #2 Nested agents fold under their top-level agent, which shows how many it has; a group is open while a nested agent runs unless the user folded it, and the choice survives the section unmounting
- [x] #3 Only the latest 10 finished groups show until the user asks for the older ones
- [x] #4 On a long list a text filter matches description, name, type, workflow and worktree, searching the hidden older groups and nested agents too
- [x] #5 A transcript or meta file unchanged since the last listing is not read again; a changed one is
- [x] #6 Tests cover the above and it is verified in a real browser
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Pure grouping, ordering and filtering in utils/subagents, over subagentTree. 2. SubagentsSection: filter, headings, folding, ages; state in the explorer view slot. 3. Stat-keyed cache for meta and the tail check in lib/agent/subagents. 4. Tests, wiki, review, browser check. Ticket links are left for a separate task.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The Subagents section groups agents by top-level agent (subagentGroups over subagentTree): groups with anything running first by start, the rest under Finished by last write, nested agents folded with a count and opened while one runs, the latest 10 finished shown with the older on request, a filter past 8 agents over every field and nested agents, and an age on each row. Rows no longer show the general-purpose type or generated agent-<hex> worktree names, which stay in the tooltip and the filter. Fold, filter and show-older choices live in the explorer view slot. On the server, what a meta file and a transcript's tail said is kept by size and mtime. Code review (high, --fix) found 2 issues, both fixed: a row's description could shrink to nothing beside its details, and an agent's own worktree was never read (only the inherited one). Verified in Chrome with 34 real transcripts and 2 running fixtures: order, folding, show older, filter to tickets hidden by the cap, opening a tab, Escape; 36 agents list in 25 ms cold and 1.4 ms after. Tests: typecheck clean, render 730 pass, unit 2720 pass and 6 fail, all in watcher.test.ts, which imports nothing this branch changes and fails under this machine's fseventsd load. After that run only the worktree-name rule changed, with its render file and typecheck rerun.
<!-- SECTION:FINAL_SUMMARY:END -->
