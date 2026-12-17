---
type: Module
title: Images in the terminal
description: The server lifts every image sequence out of PTY output before either side parses it; sixel and iTerm images become cell-boxed OSC 1337 for every viewer, kitty images with Unicode placeholders travel to viewers on a private OSC and are painted over the placeholder cells; Claude Code's own PTY introduces itself as Ghostty so it draws thumbnails.
tags: [terminal, xterm, images, kitty, sixel, frontend, server]
level: project
status: draft
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-17T00:00:00Z }
sources:
  - id: task-98
    resource: "../../backlog/tasks/task-98 - Inline-images-in-the-terminal-sixel-and-IIP-rendered-live-and-surviving-restore.md"
    title: "TASK-98 — Inline images in the terminal: sixel and IIP, rendered live and surviving restore"
  - id: task-171
    resource: "../../backlog/tasks/task-171 - Kitty-graphics-with-Unicode-placeholders-in-the-terminal.md"
    title: "TASK-171 — Kitty graphics with Unicode placeholders in the terminal"
  - id: image-stream
    resource: ../../src/lib/xtmux/image-stream.ts
    title: src/lib/xtmux/image-stream.ts
  - id: inline-images
    resource: ../../src/lib/xtmux/inline-images.ts
    title: src/lib/xtmux/inline-images.ts
  - id: kitty-graphics
    resource: ../../src/lib/xtmux/kitty-graphics.ts
    title: src/lib/xtmux/kitty-graphics.ts
  - id: kitty-protocol
    resource: ../../src/lib/xtmux/kitty-protocol.ts
    title: src/lib/xtmux/kitty-protocol.ts
  - id: profile
    resource: ../../src/lib/agent/profile.ts
    title: src/lib/agent/profile.ts
---

# The split

The server's headless terminal owns the grid and answers the PTY's queries; only a browser can paint pixels. So `ImageStream` lifts every image sequence out of the output synchronously, before either side parses it, and hands each side a substitute.[^image-stream]

# Sixel and iTerm inline images

A sixel or OSC 1337 image is decoded, boxed into cells against a canonical 10×20 px cell, and sent to every viewer as an OSC 1337 with that box spelled out, so every viewer's image addon takes the same number of rows. The headless terminal gets a private DCS that moves its cursor the way the addon does, and the image is remembered against a buffer marker so `serialize` splices it back into a restore and the on-disk snapshot.[^task-98][^inline-images]

# Kitty graphics with Unicode placeholders

A program sends `APC G` commands and then prints U+10EEEE cells that name the image in their foreground colour and their position with combining diacritics. Those cells are ordinary text: the headless terminal and every viewer lay them out identically, and restore carries them like any other text.[^task-171][^kitty-protocol]

- `KittyGraphics` answers queries (`a=q`, synchronously, so the answer lands before the Primary DA a program sends behind it), stores images normalised to PNG, and acknowledges commands that carry an id unless `q` silences them.[^kitty-graphics]
- Virtual placements (`U=1`) go to viewers on a private `OSC 7377` channel (`img`, `place`, `del`); `serialize` puts at the head of a restore the images a placeholder in the buffer still names, plus any sent after the newest of those (not yet printed); an image whose cells have left the scrollback stays stored but is not replayed. A program's own OSC 7377 is dropped from the stream.[^kitty-protocol]
- Classic placements (no `U=1`) take the OSC 1337 road above; `C=1` is not displayed.[^kitty-graphics]
- Only direct transmission (`t=d`). Files, temp files and shared memory are answered with kitty's one `EBADF` error, so the daemon never reads or deletes a path a program names.[^kitty-graphics]
- RIS drops every image on both sides; a per-PTY byte cap evicts the oldest.[^inline-images]
- The viewer (`frontend/utils/kitty-placeholder-addon.ts`) paints an overlay canvas over the placeholder cells, filling each cell's background first and making the placeholder text in the DOM row transparent, since a browser draws U+10EEEE as a fallback box wider than its cell.[^task-171]
- xterm's V6 width table gives 134 of the 297 diacritics (index 34 up) a cell of their own; `installPlaceholderWidths` (kitty-protocol.ts) makes them zero-width on the headless terminal and in every viewer, or a large placement's rows would differ.[^kitty-protocol]

# Who Claude Code draws for

Claude Code 2.1 draws image thumbnails only when `CLAUDE_CODE_IMAGE_THUMBNAILS=1` and the XTVERSION reply starts with `ghostty` or `kitty`. A PTY answers XTVERSION with `CodeToaster(<version>)`, except the agent PTY of the Claude profile, which says `ghostty 1.4.0` and gets the env var (`CLAUDE_TERMINAL` in `profile.ts`). Shell tabs keep the honest name.[^profile][^task-171]

Under that identity Claude Code also enables the kitty keyboard protocol and modifyOtherKeys without waiting for an answer (xterm.js ignores both) and wraps `[Image #N]` in OSC 8 links to `file://` paths on the agent's machine, which no browser opens. `frontend/utils/osc8-links.ts` replaces xterm's `confirm()`-then-open click: http(s) links open in a new tab and show their target on hover, other schemes are not linked.[^task-171]

A viewer on a build without the painter (a federated hub on an older version, a tab with a stale bundle) shows the placeholder cells as fallback boxes.

Federation: the server half runs on the daemon hosting the task, the painter on the machine whose UI is open; both need this change for a remote task's thumbnails to draw.
