import { test, expect, describe, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { connect } from "node:net";
import type { Server } from "bun";
import { waitFor } from "../test/wait";

// Federation through the real daemon (TASK-159): `foreground --peers <file>`
// as its own process, and a stub peer in this one. The route and tunnel tests
// mount the same handlers on servers of their own; this is what proves
// server.ts mounts them — behind the guard, with `--peers` read — and that a
// tunnel socket is not one of the hub's clients.

const CLI = path.join(import.meta.dir, "index.ts");

const procs: Bun.Subprocess[] = [];
const homes: string[] = [];
let peer: Server<unknown> | undefined;
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  for (const proc of procs.splice(0)) {
    try { proc.kill(); } catch {}
    await proc.exited;
  }
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
  peer?.stop(true);
  peer = undefined;
});

function startPeer() {
  const received: string[] = [];
  peer = Bun.serve({
    port: 0,
    routes: {
      "/api/tasks": () => Response.json([{ id: "on-the-peer" }]),
    },
    fetch(req, srv) {
      if (new URL(req.url).pathname === "/terminal" && srv.upgrade(req, { data: undefined })) return;
      return new Response("no", { status: 404 });
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: "hello-from-peer" }));
      },
      message(_ws, message) {
        received.push(String(message));
      },
    },
  });
  return { url: `http://127.0.0.1:${peer.port}`, received };
}

/** The daemon in the foreground with a HOME of its own, read until it says it
 * is listening (or exits). */
async function runHub(peers: unknown): Promise<{ base: string; out: string } | { exitCode: number; out: string }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-fed-"));
  homes.push(home);
  const peersFile = path.join(home, "peers.json");
  fs.writeFileSync(peersFile, typeof peers === "string" ? peers : JSON.stringify(peers));
  const proc = Bun.spawn(
    [process.execPath, CLI, "foreground", "--db", path.join(home, "test.db"), "--port", "0", "--peers", peersFile],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, HOME: home } },
  );
  procs.push(proc);
  const timer = setTimeout(() => proc.kill(), 15_000);
  const decoder = new TextDecoder();
  let out = "";
  try {
    for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
      out += decoder.decode(chunk, { stream: true });
      const match = out.match(/Server running at (http:\/\/[^/\s]+)/);
      if (match) return { base: match[1]!, out };
    }
  } finally {
    clearTimeout(timer);
  }
  const exitCode = await proc.exited;
  return { exitCode, out: out + (await new Response(proc.stderr).text()) };
}

/** The status a WebSocket upgrade is answered with. Over a raw socket because
 * only an upgrade reaches `/terminal` at all — a plain GET is the SPA's — and
 * a WebSocket client reports any refusal as the same anonymous 1006. */
function upgradeStatus(port: number, target: string, origin?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const sock = connect(port, "127.0.0.1");
    let out = "";
    sock.on("data", (d) => {
      out += d;
      const status = out.match(/^HTTP\/1\.1 (\d+)/);
      if (status) {
        sock.destroy();
        resolve(Number(status[1]));
      }
    });
    sock.on("error", reject);
    sock.write(
      `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
        (origin ? `Origin: ${origin}\r\n` : "") +
        "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
    );
  });
}

function open(url: string) {
  const ws = new WebSocket(url);
  sockets.push(ws);
  const frames: string[] = [];
  ws.addEventListener("message", (e) => frames.push(String(e.data)));
  return { ws, frames, opened: new Promise((resolve) => ws.addEventListener("open", resolve)) };
}

describe("a hub with a peer", () => {
  test("lists it, proxies to it behind the guard, and tunnels its socket", async () => {
    const stub = startPeer();
    const hub = await runHub({ name: "hub", peers: [{ name: "studio", url: stub.url }] });
    if (!("base" in hub)) throw new Error(`hub did not start:\n${hub.out}`);
    const { base } = hub;
    expect(hub.out).toContain('Federating as "hub" with 1 peer');

    expect(await (await fetch(`${base}/api/machines`)).json()).toEqual({
      self: "hub",
      peers: [{ name: "studio" }],
    });
    expect(await (await fetch(`${base}/api/m/studio/tasks`)).json()).toEqual([{ id: "on-the-peer" }]);
    const refused = await fetch(`${base}/api/m/studio/tasks`, { headers: { origin: "https://evil.example" } });
    expect(refused.status).toBe(403);

    const wsBase = base.replace("http:", "ws:");
    const list = JSON.stringify({ type: "list" });
    const tunnel = open(`${wsBase}/terminal?machine=studio`);
    await tunnel.opened;
    tunnel.ws.send(list);
    // The hub's own handler would answer `list` with its task snapshot; through
    // the tunnel it reaches the peer instead, and nothing of the hub's — no
    // snapshot, no load history — comes back down.
    expect(await waitFor(() => stub.received.length === 1)).toBe(true);
    expect(stub.received).toEqual([list]);
    expect(await (await fetch(`${base}/api/connections`)).json()).toEqual([]);

    // The local socket, by contrast, is registered and answered — so the
    // silence above is the tunnel's, not a hub that sends nobody anything.
    const local = open(`${wsBase}/terminal`);
    await local.opened;
    local.ws.send(list);
    expect(await waitFor(() => local.frames.some((f) => JSON.parse(f).type === "tasks"))).toBe(true);
    expect(local.frames.some((f) => JSON.parse(f).type === "loadHistory")).toBe(true);
    expect((await (await fetch(`${base}/api/connections`)).json()).length).toBe(1);
    expect(tunnel.frames).toEqual([JSON.stringify({ type: "hello-from-peer" })]);

    // An upgrade for a machine nobody configured, and one from another page.
    const port = Number(new URL(base).port);
    expect(await upgradeStatus(port, "/terminal?machine=nowhere")).toBe(404);
    expect(await upgradeStatus(port, "/terminal?machine=studio", "https://evil.example")).toBe(403);
  }, 30_000);

  test("a peers file that does not parse fails the start, naming it", async () => {
    const hub = await runHub({ peers: [{ name: "studio", url: "studio:4000" }] });
    if (!("exitCode" in hub)) throw new Error(`hub started on ${hub.base} with a bad peers file`);
    expect(hub.exitCode).not.toBe(0);
    expect(hub.out).toMatch(/Peers in .*peers\.json: peer "studio": "url" must be/);
  }, 30_000);
});
