---
id: TASK-170
title: PTYs do not inherit the launching terminal's identity
status: Done
assignee:
  - '@claude'
created_date: '2026-12-17T10:51:00Z'
updated_date: '2026-12-17T11:13:00Z'
labels: []
dependencies: []
ordinal: 182000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Every PTY (agent and shell) is spawned with the daemon's whole environment, so a daemon started from Ghostty hands TERM_PROGRAM=ghostty, TERM_PROGRAM_VERSION, GHOSTTY_*, TERMINFO and COLORTERM to every task. Programs that key features off those variables then believe they run in Ghostty while they talk to xterm.js. The identity a PTY reports must be CodeToaster's, whatever terminal launched the daemon.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Every PTY gets TERM=xterm-256color and COLORTERM=truecolor whatever the daemon inherited
- [x] #2 Explicit PtyOptions.env overrides still win over the scrub
- [x] #3 Unit tests cover the scrub; a PTY end-to-end test shows a child does not see a planted TERM_PROGRAM
- [x] #4 A PTY's environment carries none of TERM_PROGRAM, TERM_PROGRAM_VERSION, TERM_FEATURES, COLORFGBG, TERMINFO, LC_TERMINAL, LC_TERMINAL_VERSION, VTE_VERSION, GNOME_TERMINAL_*, TMUX, TMUX_PANE, STY, WT_SESSION, TERM_SESSION_ID or the KONSOLE_, ALACRITTY_, KITTY_, GHOSTTY_, ITERM_, WEZTERM_ families inherited from the daemon; TERMINFO_DIRS, which users and distributions set, passes through
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. lib/xtmux/terminal-env.ts: pure function terminalEnv(source) returning the overrides map (undefined for inherited identity keys, TERM/COLORTERM set). 2. pty.ts spawns with {...process.env, ...terminalEnv(process.env), ...options.env}. 3. Tests: terminal-env.test.ts and one Pty test printing env. 4. Wiki: note in the relevant xtmux page + log.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Code review (/code-review high --fix): added TERM_FEATURES, COLORFGBG, GNOME_TERMINAL_SERVICE/SCREEN and the KONSOLE_ prefix. Its third finding was taken too: TERMINFO_DIRS is set by users and distributions (Nix, Homebrew ncurses), not terminals, so it now passes through; AC updated. VSCODE_* deliberately kept, since VS Code's GIT_ASKPASS depends on them. Verification: bun run test and typecheck clean; isolated server on 4599 started with TERM_PROGRAM=ghostty, GHOSTTY_SURFACE_ID and TERM_FEATURES planted, a shell task's env shows only TERM=xterm-256color and COLORTERM=truecolor. Side effect: Claude Code in a task no longer picks its fullscreen renderer from a Ghostty-launched daemon; /tui fullscreen turns it back on.

Correction: an earlier note and the wiki page said the inherited TERM_PROGRAM switched Claude Code to its fullscreen renderer. It did not: the user has tui=fullscreen in their settings, and later probes showed fullscreen without TERM_PROGRAM. Claude Code 2.1.351 decides image support from the XTVERSION reply (TASK-171), not TERM_PROGRAM. The side effect noted above does not exist.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
PTYs now get CodeToaster's terminal identity, not the launching terminal's: terminalEnv (lib/xtmux/terminal-env.ts) removes TERM_PROGRAM*, TERM_FEATURES, COLORFGBG, TERMINFO, LC_TERMINAL*, VTE_VERSION, GNOME_TERMINAL_*, TMUX/STY/ZELLIJ and the GHOSTTY_/KITTY_/ITERM_/WEZTERM_/ALACRITTY_/KONSOLE_ families and sets TERM=xterm-256color, COLORTERM=truecolor; pty.ts merges it under the caller's env. Reviewed with /code-review high --fix (three findings, all applied) and verified on an isolated server with a planted Ghostty environment. Takes effect for tasks started after the daemon is rebuilt and restarted.
<!-- SECTION:FINAL_SUMMARY:END -->
