---
id: TASK-164
title: >-
  Federation: the task row's machine label moves to the second line, under the
  age
status: Done
assignee:
  - '@claude'
created_date: '2026-12-10T02:48:19Z'
updated_date: '2026-12-10T02:53:51Z'
labels:
  - frontend
  - federation
dependencies: []
ordinal: 171000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
With peers, each sidebar task row named its machine in a column beside the age on the title line. A column is as wide as its widest line, so a name like 'studio-workstation' (up to 80px) truncated the title and the preview alike, leaving titles a few words long.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The machine label sits at the end of the row's second line, right-aligned under the age
- [x] #2 The title line shares its width only with the branch/archive glyph and the age
- [x] #3 A row with no preview still shows the machine on a second line; with no peers rows are unchanged
- [x] #4 A render test pins which line the machine label is on
- [x] #5 The offline mark stays visible beside a long machine name, which truncates instead
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. TaskRow: each line carries its own trailing marks instead of one trailing column (title+glyph+age; preview+machine; worktree line).
2. Machine label makes the row stacked; cap at max-w-24.
3. Render test for placement; screenshots before/after on hub+peer servers.
4. /code-review --fix, /verify, bun run test, typecheck; wiki federation page + log.

5. Found in /verify: a long name hid ' · offline' (pre-existing, max-w truncated the whole string); the name now truncates alone and the mark stays.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Each line of a TaskRow now carries its own trailing marks instead of the row sharing one trailing column: title + branch/archive glyph + age on line 1; preview + machine label on line 2; the worktree line full width, its counts under the age. A column is as wide as its widest line, so the machine name beside the age had truncated every line including the title. The label is capped at 96px; a row with no preview gains a second line for it; with no peers rows are unchanged. /verify found a long name pushing ' · offline' out of sight (true of the old column too), so the name now truncates on its own and the mark stays. Tests: render tests pin the label's line and the visible offline mark; bun run typecheck clean; bun run test:render 703 pass; bun run test:unit 2545 pass, 1 fail - harvester.test.ts 'a task with something running in a terminal is left alone', which fails identically on unchanged HEAD 579c2d6 on this machine: the test's bash -i runs Universal Blue's /usr/bin/ublue-motd from the user's startup files, which queries the terminal (OSC 11, CSI 6n) and waits for a reply nothing in the test sends, so it holds the foreground and swallows the typed command. Unrelated to this change; passes where the shell's startup files do not do that. /code-review --fix: no findings, twice (before and after the offline fix). /verify: hub on 4599 with peer studio-workstation on 4598 driven in headless Chromium (Playwright): every row's line 2 ends with its machine, titles get 176px, clicking a peer row opened /t/<slug>, no console errors; stopping the peer mid-session showed 'studio-workstati... · offline' on its rows; a no-peers server's row is one line with no label. Wiki: federation page and log.
<!-- SECTION:FINAL_SUMMARY:END -->
