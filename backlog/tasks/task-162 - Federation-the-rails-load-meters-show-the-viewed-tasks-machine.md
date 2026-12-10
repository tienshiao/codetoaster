---
id: TASK-162
title: 'Federation: the rail''s load meters show the viewed task''s machine'
status: Done
assignee: []
created_date: '2026-12-10T01:42:00Z'
updated_date: '2026-12-10T01:49:00Z'
labels:
  - frontend
  - federation
dependencies: []
ordinal: 169000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
With federation the right rail's CPU, memory and disk meters always showed the daemon serving the page, even while the task on screen ran on a peer, so the figures described a different box from the terminal beside them. Each peer already sends its own load feed down the tunnelled socket; the browser dropped it.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Viewing a peer's task, the rail's meters show that peer's CPU, memory and disk
- [x] #2 At the composer, the meters show the machine of the chosen project
- [x] #3 Once there are peers, each meter's card heading and accessible name say which machine it is (this machine by its own name too); with no peers nothing changes
- [x] #4 A peer's socket dropping empties that peer's meters only
- [x] #5 Render and unit tests cover the per-machine routing and the naming
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Each peer already sent its own load feed down its tunnelled socket; TaskContext dropped it. Now systemLoadOf(machine) gives one store per machine, each socket's load frames and drop go to its own machine's store, and TaskShell hands the rail the machine of the task on screen (at the composer, the chosen project's). Once there are peers, each card heading reads e.g. 'System load · air' and each meter's accessible name 'System load on air'; with no peers nothing changes. Tests: store registry unit test, per-machine routing and drop in TaskContext-machines, wired SystemLoad reading a peer's store, the v2 card naming the machine only when given; TaskShell test mocks gained self/peers. bun run test (2549 unit, 702 render) and typecheck clean. /code-review --fix: no findings. /verify: hub desk on 4610 with peer air on 4612 in Chrome; air's task showed meters 'on air' and the card 'System load · air', desk's task 'Memory · desk', the composer 'on desk'; stopping air emptied air's meters while desk's kept their figures; no console errors. Wiki: system-load and federation pages, log.
<!-- SECTION:FINAL_SUMMARY:END -->
