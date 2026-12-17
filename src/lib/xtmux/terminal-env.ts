/**
 * The terminal identity every PTY runs under.
 *
 * A PTY is spawned with the daemon's environment, and the daemon's environment
 * is whatever terminal it was started from. Left alone, a daemon launched from
 * Ghostty hands `TERM_PROGRAM=ghostty`, `GHOSTTY_*` and Ghostty's `TERMINFO` to
 * every task, and programs that key features off those (Claude Code picks its
 * renderer and its image protocol from them) believe they are in Ghostty while
 * they are really talking to xterm.js through this daemon. So the variables
 * that say which terminal a process is in are removed, and the ones that
 * describe this terminal are set.
 *
 * Returned as an overrides map: a key whose value is `undefined` removes the
 * inherited one when spread over `process.env` (Bun drops undefined entries),
 * the same idiom `taskEnv` uses.
 */

/** Variables naming the terminal, multiplexer or session a process is in. */
const IDENTITY_KEYS = [
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "TERM_SESSION_ID",
  // iTerm2's capability list and rxvt/Konsole/iTerm2's foreground;background
  // colours: both describe the launching terminal, not xterm.js and its theme.
  "TERM_FEATURES",
  "COLORFGBG",
  // The launching terminal's own terminfo directory. TERMINFO_DIRS stays: users
  // and distributions set it (Nix, Homebrew ncurses), and it may be where
  // xterm-256color is found.
  "TERMINFO",
  "TERMINAL_EMULATOR",
  "LC_TERMINAL",
  "LC_TERMINAL_VERSION",
  "VTE_VERSION",
  "GNOME_TERMINAL_SERVICE",
  "GNOME_TERMINAL_SCREEN",
  "WT_SESSION",
  "WT_PROFILE_ID",
  "TMUX",
  "TMUX_PANE",
  "STY",
  "ZELLIJ",
  "ZELLIJ_SESSION_NAME",
  "TERMINATOR_UUID",
  "TILIX_ID",
  "XTERM_VERSION",
];

/** Families named by prefix, since only the source knows which members are set. */
const IDENTITY_PREFIXES = ["GHOSTTY_", "KITTY_", "ITERM_", "WEZTERM_", "ALACRITTY_", "KONSOLE_"];

export function terminalEnv(source: Record<string, string | undefined>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const key of IDENTITY_KEYS) env[key] = undefined;
  for (const key of Object.keys(source)) {
    if (IDENTITY_PREFIXES.some((prefix) => key.startsWith(prefix))) env[key] = undefined;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}
