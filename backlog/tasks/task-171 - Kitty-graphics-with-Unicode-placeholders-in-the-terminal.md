---
id: TASK-171
title: Kitty graphics with Unicode placeholders in the terminal
status: Done
assignee:
  - '@claude'
created_date: '2026-12-17T10:51:00Z'
updated_date: '2026-12-17T12:21:00Z'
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
- [x] #1 A kitty graphics query (a=q) is answered once per PTY, by the server, with OK for the formats the server accepts
- [x] #2 An image transmitted with U=1 (direct and chunked m=1 payloads, PNG and raw RGB/RGBA) is stored per PTY and every attached viewer draws it over the placeholder cells that reference it, including partial rows/columns and cells whose diacritics are inferred from the previous cell
- [x] #3 Viewers that attach later (reload, second browser, reattach) and a task restored from its on-disk snapshot draw the same images
- [x] #4 Image deletion (a=d) and per-PTY memory caps evict images; unknown or malformed APC G sequences are dropped without desynchronising the grid
- [x] #5 Claude Code running in a task draws an image thumbnail in a real browser
- [x] #6 Unit tests cover the APC scanner across chunk boundaries, the query reply, placeholder decoding and eviction
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Shared import-free module lib/xtmux/kitty-protocol.ts: viewer OSC (img/place/del) encode+parse, diacritics table. 2. image-stream.ts captures APC G (ESC _ and C1 0x9f); other APC passes through. 3. lib/xtmux/kitty-graphics.ts: control parsing, chunked m=1 with cap, t=d only (t=f/t/s answered EBADF so clients fall back), o=z, f=100/24/32 normalised to PNG via encodePng, actions t/T/p/q/d, I numbers, q suppression, replies through the headless reply path synchronously, per-PTY byte cap FIFO; U=1 placements go to viewers as private OSC; non-virtual placements reuse the TASK-98 IIP path (C=1 dropped). 4. InlineImages owns it: RIS clears, serialize() prepends the image/placement replay. 5. XTVERSION answered by the server: CodeToaster(<version>) by default, ghostty for agent PTYs (PtyOptions.terminalName); agent env gets CLAUDE_CODE_IMAGE_THUMBNAILS=1. 6. Viewer: frontend/utils/kitty-placeholders.ts (pure decoder) + kitty-placeholder-addon.ts (OSC store, overlay canvas painted on render, background fill under tiles); loaded in Terminal.tsx. 7. Tests: scanner, graphics state machine, replies, decoder against headless buffers, serialize replay, Pty end-to-end, XTVERSION per PTY kind. 8. Verify in a browser with a real Claude Code task; wiki page.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Findings (2026-12-17, Claude Code 2.1.351, fake-terminal captures): thumbnails need CLAUDE_CODE_IMAGE_THUMBNAILS=1 AND an XTVERSION reply starting with ghostty or kitty (CodeToaster(1.0), xterm.js(6.0.0) and 'CodeToaster ghostty-compatible' get none; TERM_PROGRAM and the kitty keyboard reply do not matter). Probe: a=q,i=31,s=1,v=1,t=d,f=24;AAAA then DA1, then CSI 16t. Draw: a=T,U=1,q=2,f=100,i=<24-bit id>,c=13,r=5,p=1 with a direct PNG payload; placeholders carry the id in a 24-bit SGR 38 colour, explicit row and column diacritics, no underline colour; cleanup a=d,d=I,i=<id>,q=2. Headless xterm keeps U+10EEEE plus diacritics in one cell with its RGB foreground through SerializeAddon (underline colour is not kept, unused by Claude Code). Decision (user): answer XTVERSION as Ghostty in agent PTYs only and set CLAUDE_CODE_IMAGE_THUMBNAILS=1 there; shells answer CodeToaster.

Done (2026-12-17). Built as planned, plus: xterm's V6 width table gives 134 of the 297 placeholder diacritics (index 34 and up) a cell of their own, so installPlaceholderWidths (kitty-protocol.ts) registers a provider making them zero-width on the server's headless terminal and in every viewer. The painter hides the placeholder text in the DOM row (a browser draws U+10EEEE as a fallback box wider than its cell, which spilled past the tiles). Restore replays only images a placeholder in the buffer still names, plus any sent after the newest of those, so a long session does not ship every pasted screenshot on each attach. OSC 8 links (Claude Code links [Image #N] to a file:// path under the Ghostty identity): http(s) opens a new tab with no confirm() and shows its target as a tooltip on hover; other schemes are not linked. Open: a frontend without this build (federated hub on an old version, a stale tab) shows placeholder cells as tofu.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Claude Code draws image thumbnails in CodeToaster. The server speaks the kitty graphics protocol with Unicode placeholders: it answers a=q and the acknowledgements, stores images per PTY (chunked, PNG and raw, o=z, deletes, a 64 MB FIFO cap, t=d only), and sends virtual placements to viewers on a private OSC 7377 that a program cannot forge; classic placements go down TASK-98's inline-image road. Agent PTYs answer XTVERSION as ghostty 1.4.0 and get CLAUDE_CODE_IMAGE_THUMBNAILS=1; shells answer CodeToaster(<version>). A viewer addon paints each image over the U+10EEEE cells that name it. Restores and snapshots replay the images still referenced. Placeholder diacritics are zero-width on both sides. OSC 8 links open http(s) only, with no dialog and the target on hover. Review: /code-review high --fix found 6; fixed the RIS ordering, the viewer-OSC guard (leading zeros, bare-ESC end), placement-only d=I/d=N deletes, the unbounded replay and the OSC 8 hidden target; mixed-version tofu left open as a deployment decision. Verify: an isolated server (port 4599, scratch db) with a real Claude Code task drew the pasted image in Chrome, after reload and in a second tab, with no console errors; an OSC 8 link in a shell showed its target on hover and a file:// link was not linked. bun run test (2649 unit, 710 render) and bun run typecheck clean.
<!-- SECTION:FINAL_SUMMARY:END -->
