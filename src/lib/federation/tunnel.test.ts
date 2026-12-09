import { test, expect, describe, afterEach, beforeEach } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { crossOriginRefusal, isSameOriginRequest, resetOriginGuard } from "../../api/origin";
import { LiveFederation, type FederationConfig } from "./peers";
import {
  TUNNEL_OVERFLOW,
  TUNNEL_PEER_UNREACHABLE,
  TerminalTunnel,
  peerTerminalUrl,
  terminalTunnelFor,
  type BrowserEnd,
} from "./tunnel";
import { waitFor } from "../../../test/wait";

// The terminal tunnel against real sockets: a hub whose `/terminal` handling
// is server.ts's (same-origin check, then `terminalTunnelFor`, then the
// tunnel's three handlers), and a stub peer echoing what it is sent. That the
// real daemon is wired this way, and registers no client for a tunnel, is
// `federation.e2e.test.ts`'s job.

interface PeerLog {
  upgrades: Record<string, string>[];
  received: (string | number[])[];
  opened: number;
  closed: { code: number; reason: string }[];
  sockets: ServerWebSocket<unknown>[];
}

let hub: Server<{ tunnel?: TerminalTunnel }> | undefined;
let peer: Server<unknown> | undefined;
let log: PeerLog;
const clients: WebSocket[] = [];

beforeEach(() => {
  resetOriginGuard();
  log = { upgrades: [], received: [], opened: 0, closed: [], sockets: [] };
});
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  hub?.stop(true);
  peer?.stop(true);
  hub = peer = undefined;
  resetOriginGuard();
});

function startPeer(): string {
  peer = Bun.serve({
    port: 0,
    fetch(req, srv) {
      log.upgrades.push(Object.fromEntries(req.headers));
      if (new URL(req.url).pathname !== "/terminal") return new Response("no", { status: 404 });
      if (srv.upgrade(req, { data: undefined })) return;
      return new Response("upgrade failed", { status: 400 });
    },
    websocket: {
      open(ws) {
        log.opened++;
        log.sockets.push(ws);
        ws.send(JSON.stringify({ type: "hello-from-peer" }));
      },
      message(ws, message) {
        if (typeof message === "string") {
          log.received.push(message);
          ws.send(`echo:${message}`);
        } else {
          log.received.push([...message]);
          ws.send(new Uint8Array([...message].reverse()));
        }
      },
      close(_ws, code, reason) {
        log.closed.push({ code, reason });
      },
    },
  });
  return `http://127.0.0.1:${peer.port}`;
}

function startHub(config: FederationConfig): string {
  hub = Bun.serve<{ tunnel?: TerminalTunnel }>({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname !== "/terminal") return new Response("Not found", { status: 404 });
      if (!isSameOriginRequest(req)) return crossOriginRefusal();
      const tunnel = terminalTunnelFor(url, config);
      if (tunnel instanceof Response) return tunnel;
      if (srv.upgrade(req, { data: { tunnel } })) return;
      return new Response("WebSocket upgrade failed", { status: 400 });
    },
    websocket: {
      open(ws) {
        ws.data.tunnel?.open(ws);
      },
      message(ws, message) {
        ws.data.tunnel?.fromBrowser(message);
      },
      close(ws) {
        ws.data.tunnel?.browserClosed();
      },
    },
  });
  return `ws://127.0.0.1:${hub.port}`;
}

function federation(peerUrl: string): FederationConfig {
  return { name: "laptop", peers: [{ name: "studio", url: peerUrl }] };
}

/** A browser on the hub's socket, recording what it hears. */
function browser(url: string, onOpen?: (ws: WebSocket) => void) {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  clients.push(ws);
  const frames: (string | number[])[] = [];
  let closed: { code: number; reason: string } | undefined;
  ws.addEventListener("open", () => onOpen?.(ws));
  ws.addEventListener("message", (e) => {
    frames.push(typeof e.data === "string" ? e.data : [...new Uint8Array(e.data as ArrayBuffer)]);
  });
  ws.addEventListener("close", (e) => (closed = { code: e.code, reason: e.reason }));
  return { ws, frames, closed: () => closed };
}

/** A stand-in browser end for driving the class directly, where the test
 * needs to act before the upstream can possibly have opened. */
function fakeBrowser() {
  const sent: (string | Uint8Array)[] = [];
  const closes: { code?: number; reason?: string }[] = [];
  const end: BrowserEnd = {
    send: (data) => sent.push(data),
    close: (code, reason) => closes.push({ code, reason }),
  };
  return { end, sent, closes };
}

test("a peer's ws URL follows its scheme", () => {
  expect(peerTerminalUrl("http://100.64.0.7:4000")).toBe("ws://100.64.0.7:4000/terminal");
  expect(peerTerminalUrl("https://studio.example.ts.net")).toBe("wss://studio.example.ts.net/terminal");
});

describe("terminalTunnelFor", () => {
  const config = federation("http://127.0.0.1:1");
  test("no machine is the local socket", () => {
    expect(terminalTunnelFor(new URL("http://h/terminal"), config)).toBeUndefined();
  });
  test("a peer's name is a tunnel to it", () => {
    const tunnel = terminalTunnelFor(new URL("http://h/terminal?machine=studio"), config);
    expect(tunnel).toBeInstanceOf(TerminalTunnel);
    expect((tunnel as TerminalTunnel).machine).toBe("studio");
  });
  test("a peer added while the hub runs is a tunnel on the next upgrade", () => {
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const url = new URL("http://h/terminal?machine=air");
    expect((terminalTunnelFor(url, live) as Response).status).toBe(404);
    live.merge([{ name: "air", url: "http://127.0.0.1:1" }]);
    expect(terminalTunnelFor(url, live)).toBeInstanceOf(TerminalTunnel);
  });
  test("any other name, empty included, is a 404", async () => {
    for (const q of ["machine=nowhere", "machine=", "machine=laptop"]) {
      const res = terminalTunnelFor(new URL(`http://h/terminal?${q}`), config);
      expect(res).toBeInstanceOf(Response);
      expect((res as Response).status).toBe(404);
    }
  });
});

describe("/terminal?machine=", () => {
  test("carries frames both ways, text and binary, with no Origin to the peer", async () => {
    const hubUrl = startHub(federation(startPeer()));
    const b = browser(`${hubUrl}/terminal?machine=studio`);
    expect(await waitFor(() => b.frames.length === 1)).toBe(true);
    expect(b.frames[0]).toBe(JSON.stringify({ type: "hello-from-peer" }));

    b.ws.send(JSON.stringify({ type: "attach", sessionId: "s1" }));
    b.ws.send(new Uint8Array([1, 2, 3]));
    expect(await waitFor(() => b.frames.length === 3)).toBe(true);
    expect(b.frames[1]).toBe(`echo:${JSON.stringify({ type: "attach", sessionId: "s1" })}`);
    expect(b.frames[2]).toEqual([3, 2, 1]);
    expect(log.received).toEqual([JSON.stringify({ type: "attach", sessionId: "s1" }), [1, 2, 3]]);

    // The peer's guard admits a request with no Origin and no fetch metadata.
    expect(log.upgrades[0]!.origin).toBeUndefined();
    expect(Object.keys(log.upgrades[0]!).filter((h) => h.startsWith("sec-fetch-"))).toEqual([]);
    expect(log.upgrades[0]!.host).toBe(`127.0.0.1:${peer!.port}`);
  });

  test("frames sent the moment the browser's socket opens are delivered in order", async () => {
    const hubUrl = startHub(federation(startPeer()));
    browser(`${hubUrl}/terminal?machine=studio`, (ws) => {
      for (let i = 0; i < 5; i++) ws.send(`f${i}`);
    });
    expect(await waitFor(() => log.received.length === 5)).toBe(true);
    expect(log.received).toEqual(["f0", "f1", "f2", "f3", "f4"]);
  });

  test("the browser leaving closes the peer's socket", async () => {
    const hubUrl = startHub(federation(startPeer()));
    const b = browser(`${hubUrl}/terminal?machine=studio`);
    expect(await waitFor(() => b.frames.length === 1)).toBe(true);
    b.ws.close();
    expect(await waitFor(() => log.closed.length === 1)).toBe(true);
  });

  test("the peer closing with a code of its own passes that code through", async () => {
    const hubUrl = startHub(federation(startPeer()));
    const b = browser(`${hubUrl}/terminal?machine=studio`);
    expect(await waitFor(() => log.sockets.length === 1)).toBe(true);
    log.sockets[0]!.close(4000, "bye");
    expect(await waitFor(() => b.closed() !== undefined)).toBe(true);
    expect(b.closed()).toEqual({ code: 4000, reason: "bye" });
  });

  test("the peer going away closes the browser's socket, naming the machine", async () => {
    const hubUrl = startHub(federation(startPeer()));
    const b = browser(`${hubUrl}/terminal?machine=studio`);
    expect(await waitFor(() => b.frames.length === 1)).toBe(true);
    peer!.stop(true);
    expect(await waitFor(() => b.closed() !== undefined)).toBe(true);
    expect(b.closed()!.code).toBe(TUNNEL_PEER_UNREACHABLE);
    expect(b.closed()!.reason).toContain("studio");
  });

  test("a peer that is not there closes the browser's socket as unreachable", async () => {
    const gone = Bun.serve({ port: 0, fetch: () => new Response() });
    const url = `http://127.0.0.1:${gone.port}`;
    gone.stop(true);
    const hubUrl = startHub(federation(url));
    const b = browser(`${hubUrl}/terminal?machine=studio`);
    expect(await waitFor(() => b.closed() !== undefined)).toBe(true);
    expect(b.closed()).toEqual({ code: TUNNEL_PEER_UNREACHABLE, reason: "peer studio unreachable" });
  });

  test("an unknown machine is refused before the upgrade", async () => {
    const hubUrl = startHub(federation(startPeer())).replace("ws:", "http:");
    const res = await fetch(`${hubUrl}/terminal?machine=nowhere`);
    expect(res.status).toBe(404);
    expect(log.upgrades).toEqual([]);
  });

  test("a cross-origin upgrade is refused before the machine is even looked at", async () => {
    const hubUrl = startHub(federation(startPeer())).replace("ws:", "http:");
    for (const machine of ["studio", "nowhere"]) {
      const res = await fetch(`${hubUrl}/terminal?machine=${machine}`, {
        headers: { origin: "https://evil.example", upgrade: "websocket", connection: "Upgrade" },
      });
      expect(res.status).toBe(403);
    }
    expect(log.upgrades).toEqual([]);
  });
});

describe("TerminalTunnel", () => {
  test("frames from before the upstream opened are queued and then sent", async () => {
    const tunnel = new TerminalTunnel("studio", startPeer());
    const b = fakeBrowser();
    tunnel.open(b.end);
    // Synchronously after open: the upstream cannot have connected yet.
    tunnel.fromBrowser("one");
    tunnel.fromBrowser(new Uint8Array([9]));
    expect(await waitFor(() => log.received.length === 2)).toBe(true);
    expect(log.received).toEqual(["one", [9]]);
    tunnel.browserClosed();
  });

  test("a browser that floods a peer still connecting is cut off", () => {
    const tunnel = new TerminalTunnel("studio", startPeer());
    const b = fakeBrowser();
    tunnel.open(b.end);
    for (let i = 0; i < 300; i++) tunnel.fromBrowser("x");
    expect(b.closes).toEqual([{ code: TUNNEL_OVERFLOW, reason: "peer studio has not answered yet" }]);
  });

  test("a browser that leaves before the peer answers leaves nothing open", async () => {
    const tunnel = new TerminalTunnel("studio", startPeer());
    const b = fakeBrowser();
    tunnel.open(b.end);
    tunnel.fromBrowser("never sent");
    tunnel.browserClosed();
    // Whether or not the peer ever saw the connection, it does not stay.
    expect(await waitFor(() => log.opened === log.closed.length)).toBe(true);
    expect(log.received).toEqual([]);
    // The browser closed itself; nothing is sent to or closed on it.
    expect(b.closes).toEqual([]);
    expect(b.sent).toEqual([]);
  });

  test("a peer that never answers the upgrade times out as unreachable", async () => {
    // Accepts TCP and then says nothing, the way a wedged daemon would.
    const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    try {
      const tunnel = new TerminalTunnel("studio", `http://127.0.0.1:${silent.port}`, 100);
      const b = fakeBrowser();
      tunnel.open(b.end);
      expect(await waitFor(() => b.closes.length === 1)).toBe(true);
      expect(b.closes[0]).toEqual({ code: TUNNEL_PEER_UNREACHABLE, reason: "peer studio unreachable" });
    } finally {
      silent.stop(true);
    }
  });
});
