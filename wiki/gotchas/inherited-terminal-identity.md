---
type: Gotcha
title: PTYs inherit the launching terminal's identity
description: A daemon passes its environment to every PTY, so tasks of a daemon started from Ghostty claimed to be in Ghostty; pty.ts now replaces the terminal-identity variables with CodeToaster's own.
tags: [gotcha, terminal, pty, environment]
level: project
status: draft
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-17T00:00:00Z }
sources:
  - id: task-170
    resource: "../../backlog/tasks/task-170 - PTYs-do-not-inherit-the-launching-terminals-identity.md"
    title: "TASK-170 — PTYs do not inherit the launching terminal's identity"
  - id: terminal-env
    resource: ../../src/lib/xtmux/terminal-env.ts
    title: src/lib/xtmux/terminal-env.ts
---

# Symptom

Programs in a task behave as if they ran in the terminal the daemon was started from. With a daemon launched from Ghostty, every agent saw `TERM_PROGRAM=ghostty`, `GHOSTTY_*` and Ghostty's `TERMINFO`, so any program that keys features off those variables was told it could use Ghostty's, which xterm.js does not have. (Claude Code 2.1.351 turned out to decide its image support from the XTVERSION reply rather than from `TERM_PROGRAM`, so this was not what kept its pictures away; see TASK-171.)[^task-170]

# Cause

`Bun.spawn` in `pty.ts` was given `{ ...process.env, TERM }`, and the daemon's `process.env` is whatever the launching shell had.[^task-170]

# Rule

`terminalEnv` (`lib/xtmux/terminal-env.ts`) removes the variables that name a terminal, multiplexer or terminal session (`TERM_PROGRAM*`, `TERMINFO*`, `LC_TERMINAL*`, `TERM_FEATURES`, `COLORFGBG`, `VTE_VERSION`, `GNOME_TERMINAL_*`, `TMUX`, `STY`, the `GHOSTTY_`/`KITTY_`/`ITERM_`/`WEZTERM_`/`ALACRITTY_`/`KONSOLE_` families, …) and sets `TERM=xterm-256color` and `COLORTERM=truecolor`. A caller's `PtyOptions.env` still wins. A program that needs to know it runs under CodeToaster has `CODETOASTER_TASK_ID` from `taskEnv`.[^terminal-env]

Removing a key means naming it `undefined` in the map spread over `process.env`; Bun drops undefined entries, and the end-to-end test in `terminal-env.test.ts` pins that.[^terminal-env]
