---
id: TASK-165
title: 'harvester.test: the foreground-job test''s shell skips the user''s startup files'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-10T02:56:02Z'
updated_date: '2026-12-10T02:58:19Z'
labels:
  - test
dependencies: []
ordinal: 172000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
'a task with something running in a terminal is left alone' starts bash -i and types 'sleep 30'. On a machine whose bash startup runs Universal Blue's /usr/bin/ublue-motd, that script queries the terminal (OSC 11, CSI 6n), waits for a reply the test PTY never sends, holds the foreground and swallows the typed command, so the test fails on every run. Found while verifying TASK-164.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The test's shell is interactive (job control) but reads no profile or rc files
- [x] #2 The test passes on a machine whose bash startup runs ublue-motd
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Spawn ["bash", "--noprofile", "--norc", "-i"] and say why in the comment.
2. Run the file and bun run test; /code-review --fix. Test-only change, so no /verify.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The foreground-job test now starts [bash, --noprofile, --norc, -i]: still interactive, so job control puts 'sleep 30' in the foreground, but none of the machine's startup files run. On Universal Blue the bashrc runs /usr/bin/ublue-motd, which queries the terminal (OSC 11, CSI 6n) and waits for a reply the test PTY never sends, so it held the foreground and swallowed the typed command; the test failed every run there. harvester.test.ts: 46 pass, three runs in a row, on that machine. bun run test: 2546 unit pass, 703 render pass, 0 fail; bun run typecheck clean. /code-review --fix: no findings. Test-only change, so no /verify.
<!-- SECTION:FINAL_SUMMARY:END -->
