import { sendFrame } from "../xtmux/socket";
import { findPeer, type FederationConfig } from "./peers";

/**
 * Federation's terminal half (TASK-159.3): a browser socket on the hub spliced
 * to the peer's own `/terminal`.
 *
 * Frames go through as they are, both ways. The hub does not read them, so a
 * tunnel socket is never one of the hub's clients: it is not registered with
 * the TaskManager, gets no `tasks` snapshot or load feed from here, and its
 * `attach` and `input` reach the peer's terminals, never this machine's.
 *
 * The upstream carries no Origin, so the peer's guard admits it the way it
 * admits the CLI; the hub's guard has already judged the browser by then. Its
 * Host comes from the peer's configured URL, which the peer must answer to (an
 * IP, `localhost`, or a name given to it with `--allowed-host`).
 */

/** The peer could not be reached, or dropped the connection without a code of
 * its own to say why. In the 4000s so a browser can tell it from the hub
 * itself going away. */
export const TUNNEL_PEER_UNREACHABLE = 4502;
/** The browser sent more than the tunnel will hold while the peer was still
 * answering the upgrade. */
export const TUNNEL_OVERFLOW = 4503;

/** What may queue before the upstream opens. A browser sends `attach` and a
 * `resize` or two at that point, so a few dozen frames is generous; the cap is
 * there so a peer that never answers cannot make the hub hold keystrokes
 * forever. */
const MAX_PENDING_FRAMES = 256;
const MAX_PENDING_BYTES = 1024 * 1024;
/** A peer address with nothing behind it can sit in TCP connect for over a
 * minute; the browser should hear sooner that the machine is not there. */
const CONNECT_TIMEOUT_MS = 10_000;

/** The browser end: the hub's `ServerWebSocket`, or a test's stand-in. */
export interface BrowserEnd {
  send(data: string | Uint8Array, compress?: boolean): unknown;
  close(code?: number, reason?: string): void;
}

export function peerTerminalUrl(peerUrl: string): string {
  const url = new URL("/terminal", peerUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export class TerminalTunnel {
  private browser: BrowserEnd | undefined;
  private upstream: WebSocket | undefined;
  private pending: (string | Uint8Array<ArrayBuffer>)[] = [];
  private pendingBytes = 0;
  private opened = false;
  private done = false;
  private connectTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly machine: string,
    private readonly peerUrl: string,
    private readonly connectTimeoutMs: number = CONNECT_TIMEOUT_MS,
  ) {}

  /** The browser's socket is open: dial the peer. */
  open(browser: BrowserEnd): void {
    if (this.done) return;
    this.browser = browser;
    let upstream: WebSocket;
    try {
      upstream = new WebSocket(peerTerminalUrl(this.peerUrl));
    } catch {
      this.finish(TUNNEL_PEER_UNREACHABLE, this.unreachable());
      return;
    }
    this.upstream = upstream;
    upstream.binaryType = "arraybuffer";
    this.connectTimer = setTimeout(() => this.finish(TUNNEL_PEER_UNREACHABLE, this.unreachable()), this.connectTimeoutMs);

    upstream.addEventListener("open", () => {
      clearTimeout(this.connectTimer);
      if (this.done) return;
      this.opened = true;
      for (const frame of this.pending) upstream.send(frame);
      this.pending = [];
      this.pendingBytes = 0;
    });
    upstream.addEventListener("message", (event: MessageEvent) => {
      if (this.done) return;
      const data = event.data;
      // Text through `sendFrame`, so it is compressed like the hub's own
      // frames; the terminal protocol is all text, binary only passes through.
      if (typeof data === "string") sendFrame(browser, data);
      else browser.send(new Uint8Array(data as ArrayBuffer), true);
    });
    // `error` is always followed by `close`, which is where the browser hears.
    upstream.addEventListener("close", (event: CloseEvent) => {
      this.upstream = undefined;
      // A code in the application range is the peer saying something, and
      // passes through. The rest are about the hop between hub and peer — 1006
      // and 1005 cannot even be sent — so the browser is told which machine
      // went rather than a code that reads like the hub went.
      if (event.code >= 3000 && event.code <= 4999) this.finish(event.code, event.reason);
      else if (event.code === 1000 && this.opened) this.finish(1000, event.reason);
      else this.finish(TUNNEL_PEER_UNREACHABLE, this.opened ? `peer ${this.machine} disconnected` : this.unreachable());
    });
  }

  /** A frame from the browser, for the peer. */
  fromBrowser(message: string | Uint8Array<ArrayBuffer>): void {
    if (this.done) return;
    const upstream = this.upstream;
    if (this.opened && upstream?.readyState === WebSocket.OPEN) {
      upstream.send(message);
      return;
    }
    // Copied: Bun may reuse the buffer it handed the message handler once that
    // handler returns, and this one is kept past it.
    const frame = typeof message === "string" ? message : new Uint8Array(message);
    this.pending.push(frame);
    this.pendingBytes += typeof frame === "string" ? frame.length : frame.byteLength;
    if (this.pending.length > MAX_PENDING_FRAMES || this.pendingBytes > MAX_PENDING_BYTES) {
      this.finish(TUNNEL_OVERFLOW, `peer ${this.machine} has not answered yet`);
    }
  }

  /** The browser's socket closed: the peer's goes with it, connected or not. */
  browserClosed(): void {
    this.browser = undefined;
    this.finish(1000, "");
  }

  private unreachable(): string {
    return `peer ${this.machine} unreachable`;
  }

  /** Close both ends once. Re-entered from either side's close event, which is
   * why it is guarded: closing the browser fires `browserClosed`, and closing
   * the upstream fires its `close` listener. */
  private finish(code: number, reason: string): void {
    if (this.done) return;
    this.done = true;
    clearTimeout(this.connectTimer);
    this.pending = [];
    this.pendingBytes = 0;
    const upstream = this.upstream;
    this.upstream = undefined;
    if (upstream && upstream.readyState !== WebSocket.CLOSED && upstream.readyState !== WebSocket.CLOSING) {
      upstream.close(1000);
    }
    const browser = this.browser;
    this.browser = undefined;
    browser?.close(code, reason);
  }
}

/** What `/terminal` does with a `machine` parameter: nothing when there is
 * none (the local socket), a tunnel for a configured peer, and a 404 for any
 * other name — including an empty one, which is a broken link and not a
 * request for this machine. Looked up per upgrade, so a peer discovery adds
 * while the daemon runs can be tunnelled to at once. */
export function terminalTunnelFor(url: URL, config: FederationConfig): TerminalTunnel | Response | undefined {
  const machine = url.searchParams.get("machine");
  if (machine === null) return undefined;
  const peer = findPeer(config, machine);
  if (!peer) return Response.json({ error: `Unknown machine ${JSON.stringify(machine)}` }, { status: 404 });
  return new TerminalTunnel(peer.name, peer.url);
}
