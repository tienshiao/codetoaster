---
id: TASK-171
title: Kitty graphics with Unicode placeholders in the terminal
status: To Do
assignee:
  - '@claude'
created_date: '2026-12-17T10:51:00Z'
labels: []
dependencies:
  - TASK-170
ordinal: 183000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Claude Code draws pictures (image thumbnails in fullscreen rendering, mod Image elements) only with the kitty graphics protocol using Unicode placeholders (APC G with U=1, then U+10EEEE cells carrying row/column diacritics and the image id in the foreground colour), or with iTerm2 OSC 1337 when XTVERSION names iTerm2 3.5+. TASK-98 made sixel and OSC 1337 work but left kitty out, and CodeToaster answers neither the kitty a=q query nor XTVERSION, so Claude Code shows alt text. Placeholders suit the server-authoritative grid: the image occupies ordinary text cells, so the server and every viewer agree on layout and restore carries the cells; only the pixels have to travel separately. The iTerm2 route was rejected: Claude Code sends doNotMoveCursor=1, which TASK-98's cursor emulation does not honour, and claiming iTerm2 changes Claude Code's other behaviour. @xterm/addon-image 0.10 beta has kitty graphics but no placeholder support. Federation: the server half runs on the task's host, the drawing half on the machine whose UI is open; both need the change.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A kitty graphics query (a=q) is answered once per PTY, by the server, with OK for the formats the server accepts
- [ ] #2 An image transmitted with U=1 (direct and chunked m=1 payloads, PNG and raw RGB/RGBA) is stored per PTY and every attached viewer draws it over the placeholder cells that reference it, including partial rows/columns and cells whose diacritics are inferred from the previous cell
- [ ] #3 Viewers that attach later (reload, second browser, reattach) and a task restored from its on-disk snapshot draw the same images
- [ ] #4 Image deletion (a=d) and per-PTY memory caps evict images; unknown or malformed APC G sequences are dropped without desynchronising the grid
- [ ] #5 Claude Code running in a task draws an image thumbnail in a real browser
- [ ] #6 Unit tests cover the APC scanner across chunk boundaries, the query reply, placeholder decoding and eviction
<!-- AC:END -->
