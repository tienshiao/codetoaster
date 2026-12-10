---
id: TASK-166
title: Sidebar toggle to show this machine's tasks only
status: Done
assignee: []
created_date: '2026-12-10T15:48:00Z'
updated_date: '2026-12-10T15:55:00Z'
labels:
  - frontend
  - federation
dependencies: []
ordinal: 173000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
With federation on, the task list mixes this machine's tasks with every peer's. A toggle beside Show archived narrows the list to this machine's tasks and projects, and back. Shown only when there are peers; persisted like the other sidebar settings.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A toggle next to Show archived appears only when peers exist
- [x] #2 On, the list (flat and grouped) shows only this machine's tasks, projects and unclaimed worktrees
- [x] #3 The setting persists across reloads like grouped and showArchived
- [x] #4 Unit and rendering tests cover the filter and the toggle
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added a this-machine-only toggle (laptop icon) beside Show archived in the task sidebar. It is a persisted sidebar-store setting (localOnly). When peers exist and it is on, selectTasks drops rows that carry a machine (archived ones too), peer projects are left out of the empty group headers, and peer unclaimed worktrees are left out of the band. The button is absent with no peers, and a stored setting then filters nothing. The reorder guard counts the toggle as a view change. Code review (/code-review high): no findings. Verify: hub on 4599 with a peer on 4598 via --peers; in Chrome the toggle hid the peer group, persisted across reload, and restored it when turned off. bun run test and typecheck are clean. Wiki federation page and log are updated.
<!-- SECTION:FINAL_SUMMARY:END -->
