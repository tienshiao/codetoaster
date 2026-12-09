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
      "/api/ping": () => Response.json({ status: "ok", version: "stub" }),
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
 * is listening (or exits). `home` reuses one, database included, as a restart
 * would. */
async function runHub(
  peers: unknown,
  env: Record<string, string> = {},
  home: string = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-fed-")),
): Promise<{ base: string; out: string; proc: Bun.Subprocess } | { exitCode: number; out: string }> {
  if (!homes.includes(home)) homes.push(home);
  const peersFile = path.join(home, "peers.json");
  fs.writeFileSync(peersFile, typeof peers === "string" ? peers : JSON.stringify(peers));
  const proc = Bun.spawn(
    [process.execPath, CLI, "foreground", "--db", path.join(home, "test.db"), "--port", "0", "--peers", peersFile],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, HOME: home, ...env } },
  );
  procs.push(proc);
  const timer = setTimeout(() => proc.kill(), 15_000);
  const decoder = new TextDecoder();
  let out = "";
  try {
    for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
      out += decoder.decode(chunk, { stream: true });
      const match = out.match(/Server running at (http:\/\/[^/\s]+)/);
      if (match) return { base: match[1]!, out, proc };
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

  test("a shared file's entry for this machine is skipped, not refused", async () => {
    const stub = startPeer();
    const hub = await runHub({
      name: "hub",
      peers: [
        { name: "hub", url: "http://100.64.0.1:4000" },
        { name: "studio", url: stub.url },
      ],
    });
    if (!("base" in hub)) throw new Error(`hub did not start:\n${hub.out}`);
    expect(await (await fetch(`${hub.base}/api/machines`)).json()).toEqual({ self: "hub", peers: [{ name: "studio" }] });
  }, 30_000);

  /** A fake `tailscale` CLI in `home`, whose tailnet is this machine and, when
   * `studio` says so, one machine at 127.0.0.1 — where the stub answers
   * /api/ping. Call it again to change what the next sweep reads. */
  function fakeTailscale(home: string, studio: "online" | "offline" | "gone"): string {
    const statusFile = path.join(home, "status.json");
    const me = 7_000_001;
    fs.writeFileSync(
      statusFile,
      JSON.stringify({
        BackendState: "Running",
        Self: { DNSName: "hub.example.ts.net.", TailscaleIPs: ["100.64.0.1"], Online: true, UserID: me },
        Peer:
          studio === "gone"
            ? {}
            : {
                "nodekey:1": {
                  DNSName: "studio.example.ts.net.",
                  TailscaleIPs: ["127.0.0.1"],
                  Online: studio === "online",
                  UserID: me,
                },
              },
      }),
    );
    const bin = path.join(home, "tailscale");
    fs.writeFileSync(bin, `#!/bin/sh\ncat '${statusFile}'\n`);
    fs.chmodSync(bin, 0o755);
    return bin;
  }

  test("finds a peer on Tailscale, lists it and proxies to it", async () => {
    const stub = startPeer();
    // The port is the stub's: left to default, it would be the hub's own, and
    // the hub would find itself.
    const port = Number(new URL(stub.url).port);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-ts-"));
    homes.push(home);
    const bin = fakeTailscale(home, "online");

    const hub = await runHub({ name: "hub", tailscale: { port } }, { CODETOASTER_TAILSCALE_BIN: bin });
    if (!("base" in hub)) throw new Error(`hub did not start:\n${hub.out}`);
    expect(hub.out).toMatch(/Federating as "hub" from .*peers\.json; discovering peers on Tailscale/);

    const machines = async () => (await fetch(`${hub.base}/api/machines`)).json();
    expect(await waitFor(async () => (await machines()).peers.length === 1)).toBe(true);
    expect(await machines()).toEqual({ self: "hub", peers: [{ name: "studio" }] });
    expect(await (await fetch(`${hub.base}/api/m/studio/tasks`)).json()).toEqual([{ id: "on-the-peer" }]);
  }, 30_000);

  test("a peer found before a restart is listed at once after it, asleep or not, until it leaves the tailnet", async () => {
    const stub = startPeer();
    const port = Number(new URL(stub.url).port);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-ts-"));
    homes.push(home);
    const env = { CODETOASTER_TAILSCALE_BIN: fakeTailscale(home, "online") };
    const peers = { name: "hub", tailscale: { port } };
    const machines = async (base: string) => (await fetch(`${base}/api/machines`)).json();

    const first = await runHub(peers, env, home);
    if (!("base" in first)) throw new Error(`hub did not start:\n${first.out}`);
    expect(await waitFor(async () => (await machines(first.base)).peers.length === 1)).toBe(true);
    first.proc.kill();
    await first.proc.exited;

    // Discovery off: the kept peer is not listed, and is not deleted either.
    const off = await runHub({ name: "hub" }, env, home);
    if (!("base" in off)) throw new Error(`hub did not start:\n${off.out}`);
    expect(await machines(off.base)).toEqual({ self: "hub", peers: [] });
    off.proc.kill();
    await off.proc.exited;

    // Asleep now, so no sweep could find it: listed from the first request
    // on, because it was kept.
    fakeTailscale(home, "offline");
    const second = await runHub(peers, env, home);
    if (!("base" in second)) throw new Error(`hub did not start:\n${second.out}`);
    expect(second.out).toContain("Listing 1 peer found on Tailscale before: studio");
    expect(await machines(second.base)).toEqual({ self: "hub", peers: [{ name: "studio" }] });
    second.proc.kill();
    await second.proc.exited;

    // Gone from the tailnet: still listed at boot. Forgetting it takes
    // several sweeps in a row (FORGET_AFTER_SWEEPS, 30s apart), which the
    // discovery unit tests cover rather than this one waiting them out.
    fakeTailscale(home, "gone");
    const third = await runHub(peers, env, home);
    if (!("base" in third)) throw new Error(`hub did not start:\n${third.out}`);
    expect(third.out).toContain("Listing 1 peer found on Tailscale before: studio");
    expect(await machines(third.base)).toEqual({ self: "hub", peers: [{ name: "studio" }] });
  }, 30_000);

  test("a peers file that does not parse fails the start, naming it", async () => {
    const hub = await runHub({ peers: [{ name: "studio", url: "studio:4000" }] });
    if (!("exitCode" in hub)) throw new Error(`hub started on ${hub.base} with a bad peers file`);
    expect(hub.exitCode).not.toBe(0);
    expect(hub.out).toMatch(/Peers in .*peers\.json: peer "studio": "url" must be/);
  }, 30_000);
});
