---
id: TASK-159.4
title: 'Federation: frontend shows and drives tasks from every machine'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-06T23:35:00Z'
updated_date: '2026-12-07T01:29:00Z'
labels:
  - federation
  - frontend
dependencies: []
parent_task_id: TASK-159
ordinal: 166000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The browser has to hold one socket per machine and merge the task lists, then route each task's API calls and terminals to its machine. The local machine keeps today's unprefixed paths.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The UI learns the machine list from the hub and opens one socket per machine
- [x] #2 Tasks and projects from all machines appear in the sidebar, labelled with their machine when federation is on
- [x] #3 A peer task's terminals, diff, files, history and actions work as a local task's do
- [x] #4 A peer going offline is shown and its tasks recover when it returns, without disturbing other machines
- [x] #5 No machine UI appears when no peers are configured
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Machine registry (self, peers, id to machine) with apiBase(); rootApi and raw /api call sites prefix /api/m/<name> for peer ids; socket connection object so PtyProvider holds one router per machine; MachineScope context makes usePty resolve the task's machine; TaskContext keeps per-machine slices, stamps machine, merges with byRecency, routes sends per machine, ignores peer load frames, keeps offline slices marked; sidebar shows machine labels and offline state only when peers exist.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Second browser pass through a hub (4610) and peer (4611): History and a commit tab, a file tab with highlighting, rename, archive (preview from the peer), the archived list including the peer row, unarchive, and delete all reached the peer. An upload through /api/m/studio/tasks/:id/upload landed on the peer and was typed into its terminal (sent with curl in the browser's multipart shape). Cold task links re-checked after the review's t.$slug fix: a peer task on the hub (all requests prefixed), a local task on the hub (unprefixed), and a task on a server with no peers file (no machine UI).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Browser half: machines.ts registry (self, peers, task and project id to machine, apiBase), socket-connection.ts replacing use-websocket, PtyProvider with one router per machine and MachineScope so usePty resolves to the task's machine, TaskContext with per-machine slices (machine-slices.ts) merged by recency, task HTTP calls and uploads routed to the task's machine, peer load frames ignored. Sidebar labels each row with its machine and dims offline ones, only when peers exist. Project ids are not unique across machines (every daemon has general), so peer groups are keyed id@machine and project actions name the machine. Verified in a real browser against a hub and a peer: a cold deep link to a peer task routes every request to /api/m/studio, input and a shell tab reach the peer, stopping the peer marks its row offline, restarting it recovers and Reopen works, and a no-peers server shows no machine UI. Code review (high) fixed a cold-link race sending panes to local routes, a peer never asked for its list after a provider remount, and palette project names colliding on general. Follow-up not done: one peer that never answers holds off the stored-layout sweep.
<!-- SECTION:FINAL_SUMMARY:END -->
