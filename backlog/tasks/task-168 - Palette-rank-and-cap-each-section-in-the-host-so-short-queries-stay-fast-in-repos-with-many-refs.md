---
id: TASK-168
title: >-
  Palette: rank and cap each section in the host so short queries stay fast in
  repos with many refs
status: To Do
assignee: []
created_date: '2026-12-12T17:43:00Z'
labels:
  - frontend
  - performance
dependencies:
  - TASK-167
ordinal: 175000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
After TASK-167 the scoring cost is gone, but 1-3 character queries still take 90-175 ms on the production build in a repository with 741 branches and tags and 258 changed files: about 1,100 rows stay mounted and cmdk re-sorts them on each keystroke. Memoizing the rows with a stable onSelect did not change it (142/88/159 ms against 140/96/174 ms). Proposed: filter and rank in the host with filterByKeywords, cap each section after ranking (never before, or branch 600 of 661 becomes unfindable), and run cmdk with shouldFilter false. That also replaces the forceMount handling of file rows.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Rows mounted per section are capped after ranking, with the section saying how many more matched
- [ ] #2 A one-character query in a repository with hundreds of refs renders in well under 100 ms on the production build
- [ ] #3 Every row stays findable by a query specific enough to rank it inside the cap
<!-- AC:END -->
