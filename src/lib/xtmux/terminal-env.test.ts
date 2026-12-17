import { test, expect, afterEach } from "bun:test";
import { terminalEnv } from "./terminal-env";
import { Pty } from "./pty";
import { waitFor } from "../../../test/wait";

// What a daemon started from Ghostty inside tmux inherits.
const launchedFromGhostty = {
  PATH: "/usr/bin:/bin",
  HOME: "/Users/someone",
  TERM: "xterm-ghostty",
  TERM_PROGRAM: "ghostty",
  TERM_PROGRAM_VERSION: "1.4.0",
  TERMINFO: "/Applications/Ghostty.app/Contents/Resources/terminfo",
  COLORTERM: "24bit",
  GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty",
  GHOSTTY_SURFACE_ID: "0x1",
  KITTY_WINDOW_ID: "3",
  ITERM_SESSION_ID: "w0t0p0",
  LC_TERMINAL: "iTerm2",
  TERM_FEATURES: "T3LrMSc7UUw9Ts3BFGsSyHNoSxF",
  COLORFGBG: "15;0",
  GNOME_TERMINAL_SERVICE: ":1.95",
  KONSOLE_PROFILE_NAME: "Default",
  TMUX: "/tmp/tmux-501/default,1,0",
};

test("removes every variable naming the launching terminal", () => {
  const merged = { ...launchedFromGhostty, ...terminalEnv(launchedFromGhostty) };
  for (const key of [
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "TERMINFO",
    "GHOSTTY_RESOURCES_DIR",
    "GHOSTTY_SURFACE_ID",
    "KITTY_WINDOW_ID",
    "ITERM_SESSION_ID",
    "LC_TERMINAL",
    "TERM_FEATURES",
    "COLORFGBG",
    "GNOME_TERMINAL_SERVICE",
    "KONSOLE_PROFILE_NAME",
    "TMUX",
  ]) {
    expect(merged[key as keyof typeof merged]).toBeUndefined();
  }
});

test("describes this terminal and leaves everything else alone", () => {
  const merged = { ...launchedFromGhostty, ...terminalEnv(launchedFromGhostty) };
  expect(merged.TERM).toBe("xterm-256color");
  expect(merged.COLORTERM).toBe("truecolor");
  expect(merged.PATH).toBe("/usr/bin:/bin");
  expect(merged.HOME).toBe("/Users/someone");
});

test("keeps TERMINFO_DIRS, which users and distributions set", () => {
  const source = { TERMINFO_DIRS: "/nix/store/x/share/terminfo:" };
  expect({ ...source, ...terminalEnv(source) }.TERMINFO_DIRS).toBe("/nix/store/x/share/terminfo:");
});

test("sets the same identity from an empty environment", () => {
  const env = terminalEnv({});
  expect(env.TERM).toBe("xterm-256color");
  expect(env.COLORTERM).toBe("truecolor");
  expect(env.TERM_PROGRAM).toBeUndefined();
});

// End to end: the variables have to be gone from the child's environment, not
// just from a map, which depends on Bun dropping undefined entries.
const planted = ["TERM_PROGRAM", "GHOSTTY_SURFACE_ID"] as const;
const saved = planted.map((k) => process.env[k]);
let pty: Pty | null = null;
afterEach(() => {
  pty?.kill();
  pty = null;
  planted.forEach((k, i) => {
    if (saved[i] === undefined) delete process.env[k];
    else process.env[k] = saved[i];
  });
});

test("a PTY's child does not see the daemon's terminal identity", async () => {
  process.env.TERM_PROGRAM = "ghostty";
  process.env.GHOSTTY_SURFACE_ID = "0x1";
  const script = 'printf "[%s|%s|%s|%s]" "${TERM_PROGRAM-unset}" "${GHOSTTY_SURFACE_ID-unset}" "$TERM" "$COLORTERM"; sleep 5';
  pty = new Pty("env", ["sh", "-c", script], 80, 24);
  expect(await waitFor(() => pty!.serialize().includes("]"))).toBe(true);
  expect(pty.serialize()).toContain("[unset|unset|xterm-256color|truecolor]");
});

test("a caller's explicit env still wins over the identity", async () => {
  pty = new Pty("env2", ["sh", "-c", 'printf "[%s]" "$TERM_PROGRAM"; sleep 5'], 80, 24, { env: { TERM_PROGRAM: "custom" } });
  expect(await waitFor(() => pty!.serialize().includes("]"))).toBe(true);
  expect(pty.serialize()).toContain("[custom]");
});
