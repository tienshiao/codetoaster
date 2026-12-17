import type { Subprocess } from "bun";
import { readlink } from "node:fs/promises";
import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { captureCommand } from "../processes";
import { InlineImages } from "./inline-images";
import { isOnlyChatter } from "./query-output";
import type { ClientInfo, ServerMessage } from "./types";
import { sendFrame } from "./socket";
import { terminalEnv } from "./terminal-env";
import { installPlaceholderWidths } from "./kitty-protocol";
import packageJson from "../../../package.json";

// Validate a client-reported terminal size. Messages are parsed from the wire,
// so cols/rows can be anything (null, NaN, 0, floats, absurd values) — treat
// everything that isn't a workable integer pair as "no measurement" rather
// than letting it into smallest-wins negotiation, where Math.min would coerce
// it and resize every client's terminal to garbage.
export function sanitizeSize(cols: unknown, rows: unknown): { cols: number; rows: number } | null {
  if (
    typeof cols !== "number" || !Number.isInteger(cols) || cols < 2 || cols > 10000 ||
    typeof rows !== "number" || !Number.isInteger(rows) || rows < 1 || rows > 10000
  ) {
    return null;
  }
  return { cols, rows };
}

export interface PtyOptions {
  cwd?: string;
  // Merged over the PTY's own defaults (process.env with the launching
  // terminal's identity replaced by this one, terminal-env.ts), so a caller
  // can both add variables and remove inherited ones by naming them undefined.
  env?: Record<string, string | undefined>;
  /** The name the XTVERSION reply gives; TERMINAL_NAME when absent. */
  terminalName?: string;
}

/** What a PTY says it is when asked (XTVERSION), unless its owner says otherwise. */
export const TERMINAL_NAME = `CodeToaster(${packageJson.version})`;

// A pseudo-terminal and the authoritative view of what it has painted. It
// knows nothing about tasks, naming, or worktrees: what it is running is a
// command vector its owner chose — `claude …` for an agent, $SHELL for a plain
// terminal — and who it is for is a set of attached clients.
export class Pty {
  public readonly id: string;
  public readonly createdAt: number;
  private proc: Subprocess;
  private terminal: Terminal;
  private serializeAddon: SerializeAddon;
  private images: InlineImages;
  // Keyed by connection, `${clientId}:${ptyId}` — the address a terminal view
  // has on the wire (docs/v2-architecture.md §5.3). A client shows any given
  // PTY at most once, so clientId alone would still be unique inside one PTY's
  // map; spelling out the full key keeps an entry meaningful when it is read
  // outside the PTY that holds it.
  private clients: Map<string, ClientInfo> = new Map();
  private size: { cols: number; rows: number };
  public title: string = "";
  public exited = false;
  // Whether the headless terminal has been torn down. Not the same thing as
  // `exited`: a PTY whose process died on its own still holds the buffer the
  // agent painted its last output into, and that is exactly what a snapshot
  // wants. Only `kill` ends the buffer.
  private disposed = false;
  public isActive = false;
  private exitCode: number | null = null;
  private activityTimeout: Timer | null = null;
  private onExitCallback?: (code: number) => void;
  // The process exited before anything listened for it (see `onExit`).
  private exitUnheard = false;
  private onTitleChangeCallback?: () => void;
  private onActivityChangeCallback?: (ptyId: string, active: boolean) => void;
  public hasNotification = false;
  private onNotificationCallback?: (ptyId: string, title: string, body: string) => void;
  private pendingOsc99: Map<string, { title: string; body: string }> = new Map();
  private decoder = new TextDecoder();

  constructor(id: string, command: string[], cols: number, rows: number, options: PtyOptions = {}) {
    if (command.length === 0) throw new Error("Pty needs a command to run");
    this.id = id;
    this.createdAt = Date.now();
    this.size = { cols, rows };

    // Create xterm-headless instance
    this.terminal = new Terminal({
      cols: this.size.cols,
      rows: this.size.rows,
      scrollback: 10000,
      allowProposedApi: true,
      // No renderer here, so this paints nothing; it is what the DECRQSS
      // answer below reports for ` q` (cursor style), and the browser's
      // terminal (`frontend/Terminal.tsx`) is built with the same value. A
      // program that saves the cursor style and restores it on exit — tmux,
      // neovim — would otherwise put back a steady cursor where the user had
      // a blinking one.
      cursorBlink: true,
    });
    // Kitty placeholder diacritics are zero-width here, as in every viewer
    // (kitty-protocol.ts), so a large placement's cells line up on both.
    installPlaceholderWidths(this.terminal);
    this.serializeAddon = new SerializeAddon();
    this.terminal.loadAddon(this.serializeAddon);
    // Images (TASK-98): lifted out of the output below before either side
    // parses it, boxed into cells here, and asked about — Primary DA,
    // XTSMGRAPHICS, XTWINOPS are what a program sends to learn whether and
    // how big it may draw — so those answers come from here too, in the
    // built-in Primary DA's place. Its replies take the same road into the
    // PTY as the terminal's own, below.
    this.images = new InlineImages(this.terminal, (reply) => this.write(reply));

    this.terminal.onTitleChange((title) => {
      this.title = title;
      this.onTitleChangeCallback?.();
    });

    // What the headless terminal says back — Primary/Secondary DA, a cursor
    // position report, DECRQM, DECRQSS — goes straight into the PTY. A program
    // asking its terminal something is asking *this* one: it holds the PTY's
    // real grid and modes, and it is there whether or not anyone is attached.
    // Without this the query is consumed and never answered, and a program
    // that waits for the answer before drawing never draws: fish opens with a
    // burst of probes ending in a Primary DA and sits on that DA forever, so
    // a fish user's shell tab — spawned before its tab attaches — never
    // reached a prompt, and an agent started on boot or resume was in the
    // same window. An attached browser's xterm.js also answers, but only the
    // queries it saw arrive; a restore replays the painted screen, in which
    // queries do not appear. The client side silences its own answers to
    // this set (frontend/utils/terminal-queries.ts) so one PTY gets one
    // reply, not one per viewer plus this.
    //
    // Registered before the spawn below but only ever fired after it: a
    // reply is produced by parsing the process's own output.
    this.terminal.onData((reply) => this.write(reply));

    // The one answer that is also a question. A Secondary DA request is
    // `CSI > c` (at most one parameter) and xterm's reply is `CSI > 0;276;0 c`,
    // which xterm's own handler, guarding only on a non-zero first parameter,
    // reads as another request. Nothing loops as long as the reply goes into
    // the program, but a tty that reflects its input — `stty -echoctl` with
    // echo on, a raw-mode `cat`, a nested pty forwarding what it does not
    // recognise — feeds the reply back through the parser, and the answer to
    // one query became an unbounded stream of them. A reply carries three
    // parameters and a request never more than one, so that is the guard:
    // returning true here takes the built-in's place for the reflected form.
    this.terminal.parser.registerCsiHandler({ prefix: ">", final: "c" }, (params) => params.length > 1);

    // XTVERSION: which terminal this is. xterm.js does not answer it, and a
    // program that picks features by name (Claude Code draws its image
    // thumbnails only for names it knows, TASK-171) is told what the PTY's
    // owner chose, by default this daemon.
    const terminalName = options.terminalName ?? TERMINAL_NAME;
    this.terminal.parser.registerCsiHandler({ prefix: ">", final: "q" }, (params) => {
      if ((params[0] ?? 0) !== 0) return false;
      this.write(`\x1bP>|${terminalName}\x1b\\`);
      return true;
    });

    // OSC 777: notify;title;body
    this.terminal.parser.registerOscHandler(777, (data: string) => {
      const parts = data.split(";");
      if (parts.length >= 2 && parts[0] === "notify") {
        const title = parts[1] || "";
        const body = parts.slice(2).join(";");
        this.emitNotification(title, body);
      }
      return true;
    });

    // OSC 9: message (iTerm2/ConEmu style)
    // ConEmu sub-commands: "1;msg" = notification, "4;st;pr" = progress indicator
    // iTerm2: plain text = notification
    this.terminal.parser.registerOscHandler(9, (data: string) => {
      const semiIdx = data.indexOf(";");
      if (semiIdx !== -1) {
        const sub = data.substring(0, semiIdx);
        if (sub === "1") {
          // ConEmu notification sub-command
          const msg = data.substring(semiIdx + 1);
          this.emitNotification(msg || "Notification", "");
        }
        // Ignore other sub-commands (4=progress, 2=tab title, 3=cwd, etc.)
      } else if (data) {
        // Plain text: iTerm2-style notification
        this.emitNotification(data, "");
      }
      return true;
    });

    // OSC 99: Kitty desktop notification protocol (basic support)
    this.terminal.parser.registerOscHandler(99, (data: string) => {
      const semiIdx = data.indexOf(";");
      if (semiIdx === -1) return true;
      const metaStr = data.substring(0, semiIdx);
      const payload = data.substring(semiIdx + 1);

      const meta: Record<string, string> = {};
      if (metaStr) {
        for (const part of metaStr.split(":")) {
          const eqIdx = part.indexOf("=");
          if (eqIdx !== -1) {
            meta[part[0]!] = part.substring(eqIdx + 1);
          }
        }
      }

      const id = meta.i || "_default";
      const payloadType = meta.p || "title";
      const done = meta.d !== "0";

      let pending = this.pendingOsc99.get(id) || { title: "", body: "" };
      if (payloadType === "title") pending.title = payload;
      else if (payloadType === "body") pending.body = payload;

      if (done) {
        this.pendingOsc99.delete(id);
        this.emitNotification(pending.title || "Notification", pending.body);
      } else {
        this.pendingOsc99.set(id, pending);
      }
      return true;
    });

    // Spawn PTY
    this.proc = Bun.spawn(command, {
      cwd: options.cwd || undefined,
      env: { ...process.env, ...terminalEnv(process.env), ...options.env },
      terminal: {
        cols: this.size.cols,
        rows: this.size.rows,
        data: (_terminal, data) => {
          // Convert Uint8Array to string (stream: true buffers incomplete multi-byte sequences)
          const str = this.decoder.decode(data, { stream: true });
          // An image in the output reaches the two sides as two different
          // things (inline-images.ts); everything else reaches both as it is.
          const { headless, clients } = this.images.stream.push(str);
          // Write to headless terminal (authoritative state)
          if (headless) this.terminal.write(headless);
          // Broadcast to all connected clients
          if (clients) this.broadcast({ type: "data", ptyId: this.id, data: clients });
          // Track activity — but not off a chunk that only asks the terminal
          // something or posts a notification, which neither raises the edge
          // nor holds it up (query-output.ts). The notification still reaches
          // `onNotification`: that is the OSC handlers' work, fed by the
          // headless write above, not this path.
          if (isOnlyChatter(str)) return;
          if (!this.isActive) {
            this.isActive = true;
            this.onActivityChangeCallback?.(this.id, true);
          }
          if (this.activityTimeout) clearTimeout(this.activityTimeout);
          this.activityTimeout = setTimeout(() => {
            this.isActive = false;
            this.onActivityChangeCallback?.(this.id, false);
          }, 300);
        },
      },
      onExit: (_proc, exitCode) => {
        this.exited = true;
        this.exitCode = exitCode ?? 0;
        // The same falling edge `kill` sends, for the same reason: a process
        // that dies on its own inside the 300ms debounce window leaves a
        // pending timeout that will fire against a dead PTY, and nothing after
        // it can ever produce another activity message — so the sidebar keeps a
        // live dot on a task whose agent has exited.
        if (this.activityTimeout) clearTimeout(this.activityTimeout);
        if (this.isActive) {
          this.isActive = false;
          this.onActivityChangeCallback?.(this.id, false);
        }
        if (this.onExitCallback) this.onExitCallback(this.exitCode);
        else this.exitUnheard = true;
        this.broadcast({ type: "exit", ptyId: this.id, code: this.exitCode });
      },
    });
  }

  onExit(callback: (code: number) => void): void {
    this.onExitCallback = callback;
    // Bun runs `onExit` synchronously inside `Bun.spawn` when the child is
    // already gone by the time spawn finishes (TASK-151): about one `true` in
    // three hundred. That exit lands in the constructor, before any caller
    // could have registered here, and dropped, it left a task whose agent died
    // at once never marked `exited` (stuck at `starting`, or `unknown` once the
    // hook grace ran out). So an exit nobody heard is held for the first
    // listener — on a microtask, not inline, so the caller
    // finishes wiring the PTY first, exactly as it does for a process that
    // exits a moment after the spawn returns. Delivered to whichever listener
    // is current when it lands, as a live exit is: a listener replaced in that
    // gap is not the one the exit is for.
    if (this.exitUnheard) {
      this.exitUnheard = false;
      const code = this.exitCode ?? 0;
      queueMicrotask(() => this.onExitCallback?.(code));
    }
  }

  onTitleChange(callback: () => void): void {
    this.onTitleChangeCallback = callback;
  }

  onActivityChange(callback: (ptyId: string, active: boolean) => void): void {
    this.onActivityChangeCallback = callback;
  }

  onNotification(callback: (ptyId: string, title: string, body: string) => void): void {
    this.onNotificationCallback = callback;
  }

  acknowledge(): void {
    this.hasNotification = false;
  }

  private emitNotification(title: string, body: string): void {
    this.hasNotification = true;
    this.onNotificationCallback?.(this.id, title, body);
  }

  /** The screen and its scrollback as the ANSI a terminal would replay to get
   * back here — what a reattaching client is restored from, and what the idle
   * harvester writes to disk (TASK-14, docs/v2-architecture.md §5.1).
   *
   * Empty once the terminal is gone rather than throwing. Harvesting is
   * snapshot-then-kill, so a serialize that lands on the far side of a dispose
   * is an ordering hazard the caller cannot see coming — and it would throw out
   * of a background interval, taking the rest of the tick's tasks with it.
   * Answering "" makes that hazard inert instead of fatal. */
  serialize(): string {
    if (this.disposed) return "";
    return this.images.serialize(this.serializeAddon);
  }

  /** Whether `serialize` still has a terminal behind it. The empty string above
   * is a safe answer for a client being restored — it repaints nothing — but a
   * ruinous one for anything that *stores* it: writing "" over a good snapshot
   * destroys the last screen this PTY ever painted, which is precisely what the
   * snapshot exists to keep. A caller that persists the answer asks this
   * first, and treats a torn-down terminal as nothing to write rather than as
   * an empty screen. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  addClient(client: ClientInfo): void {
    // Serialize BEFORE adding to broadcast list
    const serialized = this.serialize();
    const buffer = this.terminal.buffer.active;
    const cursor = { x: buffer.cursorX, y: buffer.cursorY };
    const cursorHidden = (this.terminal as any)._core.coreService.isCursorHidden as boolean;
    const mouseEncoding = (this.terminal as any)._core.coreMouseService.activeEncoding as string;

    // Send restore with serialized content (for scrollback history)
    this.send(client, {
      type: "restore",
      ptyId: this.id,
      data: serialized,
      size: this.size,
      cursor,
      cursorHidden,
      mouseEncoding,
    });
    // `attached` is not sent from here: it names the task this terminal
    // belongs to, and a Pty has no notion of one. TaskManager sends it once
    // the attachment is recorded.

    // If session already exited, inform the new client
    if (this.exited) {
      this.send(client, { type: "exit", ptyId: this.id, code: this.exitCode ?? 0 });
    }

    // Add client to broadcast list
    this.clients.set(this.connectionKey(client.id), client);

    // Recalculate terminal size
    this.recalculateSize();

  }

  removeClient(clientId: string): void {
    this.clients.delete(this.connectionKey(clientId));
    this.recalculateSize();
  }

  private connectionKey(clientId: string): string {
    return `${clientId}:${this.id}`;
  }

  // A null cols/rows pair clears this client's measurement rather than being
  // rejected as garbage: a terminal whose tab was just hidden must stop
  // constraining negotiation, but stays attached and keeps receiving output.
  // Anything else unparseable is still ignored outright (sanitizeSize).
  updateClientSize(clientId: string, cols: number | null, rows: number | null): void {
    const client = this.clients.get(this.connectionKey(clientId));
    if (!client) return;
    if (cols === null || rows === null) {
      if (client.size === null) return;
      client.size = null;
      this.recalculateSize();
      return;
    }
    const size = sanitizeSize(cols, rows);
    if (size) {
      client.size = size;
      this.recalculateSize();
    }
  }

  write(data: string): void {
    if (this.exited) return;
    this.proc.terminal?.write(data);
  }

  kill(): void {
    if (this.activityTimeout) clearTimeout(this.activityTimeout);
    // Announce the activity drop instead of just clearing the flag. Activity is
    // edge-triggered on the wire: a client turns its dot on when `active:true`
    // arrives and off only when a later `active:false` does. Killing a PTY
    // inside the 300ms debounce window — a resume-ladder rung that prints its
    // error and is torn down immediately after — cancels the timeout that would
    // have sent the falling edge, and no further output can ever produce one,
    // so the sidebar keeps a live dot on a task with no process behind it for
    // the rest of the daemon's life.
    const wasActive = this.isActive;
    this.isActive = false;
    if (wasActive) this.onActivityChangeCallback?.(this.id, false);
    if (!this.exited) {
      this.proc.terminal?.close();
      this.proc.kill();
    }
    // Guarded because kill is safe to ask for twice — the resume ladder
    // discards a rung that a client is also detaching from — and disposing an
    // already-disposed terminal is not.
    if (!this.disposed) {
      this.disposed = true;
      this.images.dispose();
      this.terminal.dispose();
    }
  }

  /** The terminal's own program's pid, or null once it has exited: the root a
   * task's process tree is read down from (TASK-138.1). */
  get pid(): number | null {
    return this.exited ? null : this.proc.pid;
  }

  async getCwd(): Promise<string | undefined> {
    if (this.exited) return undefined;
    const shellPid = this.proc.pid;
    // Prefer the cwd of the terminal's foreground process group. A program like
    // `claude --worktree` chdir's into a git worktree while the session shell
    // stays put, so the foreground process's cwd is what the user perceives as
    // "where they are". Fall back to the shell's own cwd.
    const fgPid = await this.getForegroundPid(shellPid);
    if (fgPid && fgPid !== shellPid) {
      const fgCwd = await this.cwdForPid(fgPid);
      if (fgCwd) return fgCwd;
    }
    return this.cwdForPid(shellPid);
  }

  /** Whether something other than the terminal's own program holds the
   * foreground — a command the user left running in a shell tab, an editor, a
   * build (docs/v2-architecture.md §5.5). What the idle harvester asks before
   * it kills a task's terminals.
   *
   * An answer it could not get is `true`. `getForegroundPid` reports "ps
   * failed", "ps was killed on the timeout" and "ps said something
   * unparseable" as the same undefined, and every one of those means we do not
   * know what is running in there — §9's risk 3 is "when in doubt, do not
   * harvest", and could-not-tell is doubt. Reading it the other way would make
   * a wedged mount or a missing `ps` into a reason to kill the user's work,
   * which is the one failure this whole guard exists to prevent.
   *
   * A process that has already exited holds nothing, and is the one case where
   * "no foreground" is knowledge rather than a guess. */
  async hasForegroundProcess(): Promise<boolean> {
    if (this.exited) return false;
    const shellPid = this.proc.pid;
    const fgPid = await this.getForegroundPid(shellPid);
    if (fgPid === undefined) return true;
    return fgPid !== shellPid;
  }

  // Run a helper and hand back what it printed, or "" for anything that went
  // wrong — a non-zero exit, or a tool that is not installed, which makes
  // Bun.spawn throw before there is a process at all. Every caller below reads
  // an absent answer out of an empty string, so failures stay indistinguishable
  // from "could not tell", and getCwd() resolves to undefined rather than
  // rejecting the way its callers assume it never does.
  //
  // Bun.spawn rather than Bun.spawnSync, and this is the whole point of the
  // helper: `ps` and `lsof` are slow enough to notice, and spawnSync blocks the
  // daemon's single event loop for their whole duration. Since TaskManager
  // refreshes the cwd on every client attach, that turned each terminal tab
  // switch into a stall in which no PTY output reached any client and every
  // HTTP route sat waiting. Bun.$ would do this too, but it is banned here
  // (CLAUDE.md) for deadlocking on large output.
  //
  // Bounded, for the same reason gitSpawn is: `lsof` on a wedged mount does not
  // return, and getCwd() now sits in front of every diff, file and git request
  // (TASK-41), not just an attach. Without the kill a single stalled helper is
  // a request that never answers — and the throttle only stops the *next* one
  // starting for a few seconds, so the stalled processes pile up rather than
  // being replaced. Giving up reads as "could not tell", which every caller
  // already handles.
  //
  // The spawn, the bound and the kill are `captureCommand`'s (lib/processes),
  // shared with the Processes section; this only folds its null into "".
  private async runCapture(command: string[]): Promise<string> {
    // What a helper printed before the timeout killed it still counts: the
    // answer here is one line, and these lookups have always read it that way.
    return (await captureCommand(command, { keepKilledOutput: true })) ?? "";
  }

  // The terminal's foreground process group id (== its leader's pid). When no
  // program is running this equals the shell's own group, so callers fall back
  // to the shell cwd.
  private async getForegroundPid(shellPid: number): Promise<number | undefined> {
    const output = await this.runCapture(["ps", "-o", "tpgid=", "-p", String(shellPid)]);
    const tpgid = parseInt(output.trim(), 10);
    if (Number.isFinite(tpgid) && tpgid > 0) return tpgid;
    return undefined;
  }

  private async cwdForPid(pid: number): Promise<string | undefined> {
    if (process.platform === "darwin") {
      const output = await this.runCapture(["lsof", "-a", "-d", "cwd", "-Fn", "-p", String(pid)]);
      for (const line of output.split("\n")) {
        if (line.startsWith("n")) return line.slice(1);
      }
    } else {
      // No process at all on linux: /proc/<pid>/cwd is a symlink, and reading
      // it is a syscall. Spawning `readlink` to do it costs a fork and an exec
      // per lookup for an answer the kernel will hand over directly.
      try {
        const cwd = await readlink(`/proc/${pid}/cwd`);
        if (cwd) return cwd;
      } catch {
        // The process is gone, or /proc is not mounted. Either way: unknown.
      }
    }
    return undefined;
  }

  getClientCount(): number {
    return this.clients.size;
  }

  getSize(): { cols: number; rows: number } {
    return { ...this.size };
  }

  getPreviewHTML(theme?: Record<string, string>): string {
    const core = (this.terminal as any)._core;
    let prevThemeService: any;

    if (theme) {
      this.terminal.options.theme = theme;

      // The headless terminal has no _themeService, so the serialize addon
      // falls back to DEFAULT_ANSI_COLORS. Inject a fake one so the addon
      // picks up the theme's ANSI colors.
      prevThemeService = core._themeService;
      const ansiKeys = [
        "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
        "brightBlack", "brightRed", "brightGreen", "brightYellow",
        "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
      ];
      const defaultAnsi = [
        "#2e3436", "#cc0000", "#4e9a06", "#c4a000", "#3465a4", "#75507b", "#06989a", "#d3d7cf",
        "#555753", "#ef2929", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec",
      ];
      const ansi: Array<{ css: string }> = ansiKeys.map((key, i) => ({
        css: (theme as any)[key] ?? defaultAnsi[i],
      }));
      // Fill remaining 240 extended colors (indices 16-255)
      const v = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
      for (let i = 0; i < 216; i++) {
        const r = v[(i / 36) % 6 | 0]!;
        const g = v[(i / 6) % 6 | 0]!;
        const b = v[i % 6]!;
        ansi.push({ css: `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}` });
      }
      for (let i = 0; i < 24; i++) {
        const c = 8 + i * 10;
        ansi.push({ css: `#${c.toString(16).padStart(2, "0")}${c.toString(16).padStart(2, "0")}${c.toString(16).padStart(2, "0")}` });
      }
      core._themeService = { colors: { ansi } };
    }

    const html = this.serializeAddon.serializeAsHTML({
      scrollback: 0,
      includeGlobalBackground: true,
    });

    if (theme) {
      core._themeService = prevThemeService;
    }
    return html;
  }

  private recalculateSize(): void {
    if (this.clients.size === 0 || this.exited) {
      return;
    }

    // Smallest-wins strategy. Clients that haven't measured their terminal
    // yet (size === null) don't constrain the size; if no client has
    // measured, keep the current size.
    let cols = Infinity;
    let rows = Infinity;

    for (const client of this.clients.values()) {
      if (!client.size) continue;
      cols = Math.min(cols, client.size.cols);
      rows = Math.min(rows, client.size.rows);
    }

    if (cols === Infinity || rows === Infinity) {
      return;
    }

    // Only resize if changed
    if (cols !== this.size.cols || rows !== this.size.rows) {
      this.size = { cols, rows };
      this.terminal.resize(cols, rows);
      this.proc.terminal?.resize(cols, rows);

      // Notify all clients of the new size
      this.broadcast({ type: "resize", ptyId: this.id, cols, rows });
    }
  }

  private send(client: ClientInfo, message: ServerMessage): void {
    sendFrame(client.ws, JSON.stringify(message));
  }

  private broadcast(message: ServerMessage): void {
    const data = JSON.stringify(message);
    for (const client of this.clients.values()) {
      sendFrame(client.ws, data);
    }
  }
}
