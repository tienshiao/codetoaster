---
id: TASK-168
title: >-
  Palette: rank and cap each section in the host so short queries stay fast in
  repos with many refs
status: Done
assignee: []
created_date: '2026-12-12T17:43:00Z'
updated_date: '2026-12-12T18:29:00Z'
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
- [x] #1 Rows mounted per section are capped after ranking, with the section saying how many more matched
- [x] #2 A one-character query in a repository with hundreds of refs renders in well under 100 ms on the production build
- [x] #3 Every row stays findable by a query specific enough to rank it inside the cap
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Add rankGroups to v2/palette-filter.ts, a pure function: at a blank query it returns the groups as given; while searching it scores every row with filterByKeywords over the row's haystack, keeps rows with a positive score plus force-mounted rows, sorts each group by score (stable, so builder order breaks ties), caps it at SECTION_CAP after ranking with a count of the rest, and orders groups by their best score, as cmdk did. v2/CommandPalette renders its result with shouldFilter false and draws a 'N more' line under a capped group; the forceMount group and empty-state workarounds go. Unit tests for rankGroups; render tests for the cap line and ranked order. Measure on an isolated production server over marbi-cloud.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Design: cmdk runs with shouldFilter false and only draws, navigates and pre-selects the first row (its search setState still calls selectFirstItem in DOM order, and its empty count becomes rows mounted, so the forceMount group and empty-state workarounds went). rankGroups in v2/palette-filter.ts scores rows with filterByKeywords, keeps force-mounted rows as given, sorts each section stably by score, caps at SECTION_CAP (10) after ranking with a count of the rest, and orders sections by their best row (ties in host order). That ordering is a choice: checked on the live app, cmdk ranked rows within a section but left the sections in place, and the user found the item searched for was never at the top, so they asked for sections to reorder. Blank query: unranked, uncapped. Measured on an isolated production server over marbi-cloud (741 branches and tags, 258 changes, 222 archived tasks with real messages): 1-5 character queries took 90-175 ms with about 1,100 rows mounted before, 13-21 ms with 30-46 rows after. Branch 600 of 661 is the top hit for its full name. Empty box: 270 rows, unchanged.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Short palette queries in a repository with many refs took 90-175 ms per keystroke because cmdk mounted and re-sorted every matching row, about 1,100 in marbi-cloud. cmdk now runs with shouldFilter false and only draws and navigates; rankGroups (components/v2/palette-filter.ts) ranks each section with filterByKeywords, caps it at 10 after ranking with a 'N more — keep typing to narrow' line, keeps server-narrowed rows as given, and orders sections by their best row, which the user preferred to the fixed order cmdk kept. Result: 13-21 ms per keystroke with 30-46 rows mounted; branch 600 of 661 is still the top hit for its name; the empty box is unchanged. Review: /code-review --fix found nothing. Verification: bun run test and typecheck clean; /verify drove the palette on an isolated production server over marbi-cloud with 222 seeded archived tasks.
<!-- SECTION:FINAL_SUMMARY:END -->
