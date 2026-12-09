import { test, expect, describe, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { applyMigrations } from "../db";
import { TaskManager } from "../tasks/manager";
import { terminalSocketCompression } from "../xtmux/socket";
import type { ServerMessage, WebSocketData } from "../xtmux/types";
import {
  MAC_APP_CLI,
  TailscaleDiscovery,
  discoveryCandidates,
  probePing,
  readTailscaleStatus,
  restoreFoundPeers,
  spawnTailscaleStatus,
  tailscaleBinary,
  type RunStatus,
  type StatusRun,
  type TailnetNode,
} from "./discovery";
import { dbDiscoveredPeerStore, type DiscoveredPeerStore, type FoundPeer } from "./discovered-store";
import { LiveFederation, wireMachinesBroadcast, type Peer } from "./peers";
import { waitFor } from "../../../test/wait";

// Tailscale discovery (TASK-159.5). No test here runs the real Tailscale: the
// CLI is a fake (an injected runner, or a script named by
// CODETOASTER_TAILSCALE_BIN), and the "tailnet" is 127.0.0.1 with a stub
// daemon on a port of its own.

const servers: Server<unknown>[] = [];
const dirs: string[] = [];
const sweeps: TailscaleDiscovery[] = [];
const savedBin = process.env.CODETOASTER_TAILSCALE_BIN;

afterEach(() => {
  for (const d of sweeps.splice(0)) d.stop();
  for (const s of servers.splice(0)) s.stop(true);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  if (savedBin === undefined) delete process.env.CODETOASTER_TAILSCALE_BIN;
  else process.env.CODETOASTER_TAILSCALE_BIN = savedBin;
});

/** The `UserID` of whoever owns this machine in the fixtures. */
const ME = 7_000_001;

/** One `Peer` entry of `tailscale status --json`, with the fields discovery
 * reads and a few it does not. Owned by `ME` unless `extra` says otherwise. */
function node(dnsName: string, ips: string[], extra: Record<string, unknown> = {}) {
  return {
    ID: `n-${dnsName}`,
    HostName: "localhost",
    DNSName: dnsName,
    OS: "linux",
    UserID: ME,
    TailscaleIPs: ips,
    Online: true,
    Active: false,
    ...extra,
  };
}

function status(peers: Record<string, unknown> | null, backend = "Running", self: Record<string, unknown> = {}): string {
  return JSON.stringify({
    Version: "1.0.0",
    BackendState: backend,
    Self: node("this-one.example.ts.net.", ["100.64.0.1", "fd7a:115c:a1e0::1"], self),
    MagicDNSSuffix: "example.ts.net",
    Peer: peers,
  });
}

describe("readTailscaleStatus", () => {
  test("keeps online peers of this tailnet with an IPv4, named by their MagicDNS label", () => {
    const reading = readTailscaleStatus(
      status({
        "nodekey:b": node("Studio.example.ts.net.", ["fd7a:115c:a1e0::2", "100.64.0.2"]),
        "nodekey:a": node("air.example.ts.net.", ["100.64.0.3"]),
        "nodekey:c": node("asleep.example.ts.net.", ["100.64.0.4"], { Online: false }),
        "nodekey:d": node("theirs.other.ts.net.", ["100.64.0.5"], { ShareeNode: true }),
        "nodekey:e": node("v6only.example.ts.net.", ["fd7a:115c:a1e0::6"]),
        "nodekey:f": node("no-ips.example.ts.net.", [] as string[]),
        "nodekey:g": node("", ["100.64.0.7"]),
        "nodekey:h": node("bad+name.example.ts.net.", ["100.64.0.8"]),
        "nodekey:i": node("not-an-ip.example.ts.net.", ["100.64.0.999"]),
        "nodekey:j": "not a node",
      }),
    );
    expect(reading).toEqual({
      ok: true,
      nodes: [
        { name: "air", dnsName: "air.example.ts.net", ipv4: "100.64.0.3", addresses: ["100.64.0.3"] },
        {
          name: "studio",
          dnsName: "studio.example.ts.net",
          ipv4: "100.64.0.2",
          addresses: ["fd7a:115c:a1e0::2", "100.64.0.2"],
        },
      ],
      // Every node with a usable name, the offline, the shared-in and those
      // with no IPv4 included: what a found peer must be missing from to be
      // forgotten.
      onTailnet: ["air", "asleep", "no-ips", "not-an-ip", "studio", "theirs", "v6only"],
      selfName: "this-one",
    });
  });

  test("never this machine, which is Self and not a Peer, but read for its own name", () => {
    const reading = readTailscaleStatus(status({}));
    expect(reading).toEqual({ ok: true, nodes: [], onTailnet: [], selfName: "this-one" });
  });

  test("a Self whose label would not pass as a peer's name gives none", () => {
    const text = JSON.stringify({ BackendState: "Running", Self: node("bad+name.example.ts.net.", ["100.64.0.1"]) });
    expect(readTailscaleStatus(text)).toEqual({ ok: true, nodes: [], onTailnet: [] });
  });

  test("an empty tailnet may print Peer as null or leave it out", () => {
    expect(readTailscaleStatus(status(null))).toEqual({ ok: true, nodes: [], onTailnet: [], selfName: "this-one" });
    expect(readTailscaleStatus(JSON.stringify({ BackendState: "Running" }))).toEqual({
      ok: true,
      nodes: [],
      onTailnet: [],
    });
  });

  describe("only this user's own machines", () => {
    const names = (text: string) => {
      const reading = readTailscaleStatus(text);
      if (!reading.ok) throw new Error(reading.reason);
      return { nodes: reading.nodes.map((n) => n.name), onTailnet: reading.onTailnet };
    };
    const tailnet = {
      mine: node("mine.example.ts.net.", ["100.64.0.2"]),
      coworker: node("coworker.example.ts.net.", ["100.64.0.3"], { UserID: 7_000_002 }),
      tagged: node("build-box.example.ts.net.", ["100.64.0.4"], { UserID: 9_000_000 }),
      unowned: node("unowned.example.ts.net.", ["100.64.0.5"], { UserID: undefined }),
      stringly: node("stringly.example.ts.net.", ["100.64.0.6"], { UserID: String(ME) }),
    };

    test("a node of the user Self belongs to is kept, anyone else's is not, but all are on the tailnet", () => {
      expect(names(status(tailnet))).toEqual({
        nodes: ["mine"],
        onTailnet: ["build-box", "coworker", "mine", "stringly", "unowned"],
      });
    });

    test("a tagged Self finds the machines tagged like it, and nobody's own", () => {
      expect(names(status(tailnet, "Running", { UserID: 9_000_000 })).nodes).toEqual(["build-box"]);
    });

    test("a Self with no numeric UserID cannot tell whose a node is, and takes none", () => {
      expect(names(status(tailnet, "Running", { UserID: undefined })).nodes).toEqual([]);
      expect(names(status(tailnet, "Running", { UserID: String(ME) })).nodes).toEqual([]);
    });
  });

  test("a stopped or logged-out Tailscale is a reason, not an empty tailnet", () => {
    expect(readTailscaleStatus(status({}, "Stopped"))).toEqual({
      ok: false,
      reason: "Tailscale is not running (its state is Stopped)",
    });
    expect(readTailscaleStatus(status({}, "NeedsLogin"))).toMatchObject({ ok: false });
  });

  test("output that is not a status is a reason", () => {
    expect(readTailscaleStatus("{ nope")).toMatchObject({ ok: false, reason: expect.stringContaining("not JSON") });
    expect(readTailscaleStatus("[]")).toMatchObject({ ok: false });
    expect(readTailscaleStatus(JSON.stringify({ BackendState: "Running", Peer: [] }))).toMatchObject({ ok: false });
  });
});

describe("discoveryCandidates", () => {
  const nodes: TailnetNode[] = [
    { name: "air", dnsName: "air.example.ts.net", ipv4: "100.64.0.3", addresses: ["100.64.0.3", "fd7a::3"] },
    { name: "desk", dnsName: "desk.example.ts.net", ipv4: "100.64.0.4", addresses: ["100.64.0.4"] },
    { name: "studio", dnsName: "studio.example.ts.net", ipv4: "100.64.0.2", addresses: ["100.64.0.2"] },
  ];
  const names = (peers: Peer[]) => peers.map((p) => p.name);

  test("each node is a peer at its IPv4 and the daemon port", () => {
    expect(discoveryCandidates(nodes, { selfName: "laptop", staticPeers: [], port: 4000 })).toEqual([
      { name: "air", url: "http://100.64.0.3:4000" },
      { name: "desk", url: "http://100.64.0.4:4000" },
      { name: "studio", url: "http://100.64.0.2:4000" },
    ]);
  });

  test("not one named like this machine", () => {
    expect(names(discoveryCandidates(nodes, { selfName: "DESK", staticPeers: [], port: 4000 }))).toEqual(["air", "studio"]);
  });

  test("a listed peer wins by name, whatever its address", () => {
    const staticPeers = [{ name: "Studio", url: "http://10.0.0.5:4000" }];
    expect(names(discoveryCandidates(nodes, { selfName: "x", staticPeers, port: 4000 }))).toEqual(["air", "desk"]);
  });

  test("a listed peer that is the same machine under another name wins too", () => {
    for (const url of [
      "http://100.64.0.3:4000",
      "http://air.example.ts.net:4000",
      "http://air:4000",
      "http://[fd7a::3]:4000",
    ]) {
      const staticPeers = [{ name: "laptop-2", url }];
      expect({ url, found: names(discoveryCandidates(nodes, { selfName: "x", staticPeers, port: 4000 })) }).toEqual({
        url,
        found: ["desk", "studio"],
      });
    }
  });

  test("the same machine at another port is another daemon", () => {
    const staticPeers = [{ name: "laptop-2", url: "http://100.64.0.3:4100" }];
    expect(names(discoveryCandidates(nodes, { selfName: "x", staticPeers, port: 4000 }))).toEqual([
      "air",
      "desk",
      "studio",
    ]);
  });
});

describe("tailscaleBinary", () => {
  const nowhere = () => null;
  test("the override first, then PATH, then the Mac app's copy", () => {
    expect(tailscaleBinary({ CODETOASTER_TAILSCALE_BIN: "/fake/ts" }, () => "/usr/bin/tailscale", () => true)).toBe(
      "/fake/ts",
    );
    expect(tailscaleBinary({}, () => "/usr/bin/tailscale", () => true)).toBe("/usr/bin/tailscale");
    expect(tailscaleBinary({}, nowhere, (p) => p === MAC_APP_CLI)).toBe(MAC_APP_CLI);
    expect(tailscaleBinary({}, nowhere, () => false)).toBeUndefined();
  });
});

/** A fake `tailscale` that prints `stdout` and exits with `code`, after
 * `delay` seconds when given. Named by CODETOASTER_TAILSCALE_BIN. */
function fakeCli(stdout: string, code = 0, delay = 0): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-ts-"));
  dirs.push(dir);
  const out = path.join(dir, "status.json");
  fs.writeFileSync(out, stdout);
  const bin = path.join(dir, "tailscale");
  const wait = delay > 0 ? `sleep ${delay}\n` : "";
  fs.writeFileSync(bin, `#!/bin/sh\n${wait}[ "$1 $2" = "status --json" ] || exit 64\ncat '${out}'\nexit ${code}\n`);
  fs.chmodSync(bin, 0o755);
  process.env.CODETOASTER_TAILSCALE_BIN = bin;
  return bin;
}

describe("spawnTailscaleStatus", () => {
  const signal = () => new AbortController().signal;

  test("hands back what the CLI printed and its exit code", async () => {
    const json = status({});
    fakeCli(json);
    expect(await spawnTailscaleStatus()(signal())).toEqual({ kind: "exited", code: 0, stdout: json });
    fakeCli("", 1);
    expect(await spawnTailscaleStatus()(signal())).toEqual({ kind: "exited", code: 1, stdout: "" });
  });

  test("a CLI that is not there is missing, naming where it looked", async () => {
    process.env.CODETOASTER_TAILSCALE_BIN = "/nonexistent/tailscale";
    expect(await spawnTailscaleStatus()(signal())).toEqual({
      kind: "missing",
      looked: "CODETOASTER_TAILSCALE_BIN (/nonexistent/tailscale)",
    });
  });

  test("a CLI that does not answer in time is killed", async () => {
    fakeCli("{}", 0, 3);
    expect(await spawnTailscaleStatus(100)(signal())).toEqual({ kind: "killed" });
  });

  test("a CLI still running when discovery stops is killed", async () => {
    fakeCli("{}", 0, 3);
    const abort = new AbortController();
    const pending = spawnTailscaleStatus()(abort.signal);
    abort.abort();
    expect(await pending).toEqual({ kind: "killed" });
  });
});

/** A stand-in daemon: `/api/ping` answers with `ping`. */
function stubDaemon(
  ping: (req: Request) => Response | Promise<Response> = () => Response.json({ status: "ok", version: "old" }),
): string {
  const server = Bun.serve({ port: 0, routes: { "/api/ping": ping }, fetch: () => new Response("no", { status: 404 }) });
  servers.push(server as Server<unknown>);
  return `http://127.0.0.1:${server.port}`;
}

describe("probePing", () => {
  const signal = () => new AbortController().signal;

  test("a daemon answering status ok is one", async () => {
    let origin: string | null = "unset";
    const url = stubDaemon((req) => {
      origin = req.headers.get("origin");
      return Response.json({ status: "ok", version: "1.0" });
    });
    expect(await probePing(url, signal())).toBe(true);
    // No Origin, so a peer's guard admits it as it admits the CLI.
    expect(origin).toBeNull();
  });

  test("anything else is not", async () => {
    expect(await probePing(stubDaemon(() => new Response("no", { status: 404 })), signal())).toBe(false);
    expect(await probePing(stubDaemon(() => new Response("<html>")), signal())).toBe(false);
    expect(await probePing(stubDaemon(() => Response.json({ status: "down" })), signal())).toBe(false);
    expect(await probePing(stubDaemon(() => Response.redirect("/elsewhere", 302)), signal())).toBe(false);
    const gone = Bun.serve({ port: 0, fetch: () => new Response() });
    const url = `http://127.0.0.1:${gone.port}`;
    gone.stop(true);
    expect(await probePing(url, signal())).toBe(false);
  });

  test("one that never answers is given up on", async () => {
    const url = stubDaemon(() => new Promise<Response>(() => {}));
    expect(await probePing(url, signal(), 100)).toBe(false);
  });
});

/** A runner whose answer the test sets, counting its calls. */
function scriptedRun(first: StatusRun) {
  let next = first;
  let calls = 0;
  const run: RunStatus = async () => {
    calls++;
    return next;
  };
  return {
    run,
    set: (r: StatusRun) => (next = r),
    calls: () => calls,
  };
}

const ok = (peers: Record<string, unknown>): StatusRun => ({ kind: "exited", code: 0, stdout: status(peers) });

function discovery(
  live: LiveFederation,
  run: RunStatus,
  options: {
    port?: number;
    probe?: (url: string) => Promise<boolean>;
    intervalMs?: number;
    store?: DiscoveredPeerStore;
    forgetAfterSweeps?: number;
  } = {},
) {
  const lines: string[] = [];
  const d = new TailscaleDiscovery(live, {
    port: options.port ?? 4000,
    run,
    probe: options.probe ?? (async () => true),
    intervalMs: options.intervalMs ?? 60_000,
    log: (line) => lines.push(line),
    store: options.store,
    // One missing reading forgets, so the tests of what forgets read simply;
    // the grace itself has a test of its own.
    forgetAfterSweeps: options.forgetAfterSweeps ?? 1,
  });
  sweeps.push(d);
  return { d, lines };
}

describe("TailscaleDiscovery", () => {
  test("a name taken from the host becomes this machine's Tailscale name, and listeners hear of it", async () => {
    const live = new LiveFederation({ name: "Tiens-MacBook-Pro", peers: [], nameFromHost: true });
    let changes = 0;
    live.onChange(() => changes++);
    const { d, lines } = discovery(live, scriptedRun(ok({})).run);
    await d.sweep();
    expect(live.name).toBe("this-one");
    expect(changes).toBe(1);
    expect(lines).toEqual([`Federating as "this-one", this machine's Tailscale name (was "Tiens-MacBook-Pro")`]);
    // Said once: the next sweep finds it already so named.
    await d.sweep();
    expect(changes).toBe(1);
    expect(lines).toHaveLength(1);
  });

  test("a name the file gave stands", async () => {
    const live = new LiveFederation({ name: "desk", peers: [] });
    const { d, lines } = discovery(live, scriptedRun(ok({})).run);
    await d.sweep();
    expect(live.name).toBe("desk");
    expect(lines).toEqual([]);
  });

  test("a Tailscale name a listed peer already has is not taken", async () => {
    const live = new LiveFederation({
      name: "host",
      peers: [{ name: "this-one", url: "http://100.64.0.2:4000" }],
      nameFromHost: true,
    });
    const { d } = discovery(live, scriptedRun(ok({})).run);
    await d.sweep();
    expect(live.name).toBe("host");
  });

  test("a machine answering /api/ping on the tailnet becomes a peer, reachable at its IP", async () => {
    const url = stubDaemon();
    const port = Number(new URL(url).port);
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d, lines } = discovery(live, scriptedRun(ok({ k: node("studio.example.ts.net.", ["127.0.0.1"]) })).run, {
      port,
      probe: (u) => probePing(u, new AbortController().signal),
    });
    await d.sweep();
    expect(live.peers).toEqual([{ name: "studio", url }]);
    expect(lines).toEqual([`Found peer "studio" on Tailscale at ${url}`]);
  });

  test("a machine that does not answer is not a peer, and is asked again next sweep", async () => {
    const asked: string[] = [];
    let answering = false;
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d, lines } = discovery(live, scriptedRun(ok({ k: node("phone.example.ts.net.", ["100.64.0.9"]) })).run, {
      probe: async (u) => {
        asked.push(u);
        return answering;
      },
    });
    await d.sweep();
    expect(live.peers).toEqual([]);
    // A miss is not logged: most of a tailnet is phones and printers.
    expect(lines).toEqual([]);
    answering = true;
    await d.sweep();
    expect(live.peers).toEqual([{ name: "phone", url: "http://100.64.0.9:4000" }]);
    expect(asked).toEqual(["http://100.64.0.9:4000", "http://100.64.0.9:4000"]);
  });

  test("a peer already found is not pinged again, and stays when it goes offline", async () => {
    const asked: string[] = [];
    const script = scriptedRun(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"]) }));
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d } = discovery(live, script.run, { probe: async (u) => (asked.push(u), true) });
    await d.sweep();
    await d.sweep();
    expect(asked).toHaveLength(1);
    script.set(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"], { Online: false }) }));
    await d.sweep();
    expect(live.peers).toEqual([{ name: "studio", url: "http://100.64.0.2:4000" }]);
  });

  test("a peer whose IP changed is pinged there and moved", async () => {
    const script = scriptedRun(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"]) }));
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d, lines } = discovery(live, script.run);
    await d.sweep();
    script.set(ok({ k: node("studio.example.ts.net.", ["100.64.0.20"]) }));
    await d.sweep();
    expect(live.peers).toEqual([{ name: "studio", url: "http://100.64.0.20:4000" }]);
    expect(lines.at(-1)).toBe('Peer "studio" moved to http://100.64.0.20:4000');
  });

  test("listed peers win, and are never moved by what is found", async () => {
    const listed = { name: "studio", url: "http://studio.example.ts.net:4000" };
    const live = new LiveFederation({ name: "laptop", peers: [listed] });
    const script = scriptedRun(
      ok({
        a: node("studio.example.ts.net.", ["100.64.0.2"]),
        b: node("laptop.example.ts.net.", ["100.64.0.3"]),
        c: node("air.example.ts.net.", ["100.64.0.4"]),
      }),
    );
    const { d } = discovery(live, script.run);
    await d.sweep();
    expect(live.peers).toEqual([listed, { name: "air", url: "http://100.64.0.4:4000" }]);
  });

  test("a reason it cannot run is logged once, again when it changes, and recovery is said", async () => {
    const script = scriptedRun({ kind: "missing", looked: "PATH or /Applications/Tailscale.app" });
    const live = new LiveFederation({ name: "laptop", peers: [{ name: "listed", url: "http://100.64.0.2:4000" }] });
    const { d, lines } = discovery(live, script.run);
    await d.sweep();
    await d.sweep();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith("Tailscale discovery is idle: no tailscale CLI was found");
    script.set({ kind: "exited", code: 1, stdout: "" });
    await d.sweep();
    await d.sweep();
    script.set({ kind: "exited", code: 0, stdout: status({}, "Stopped") });
    await d.sweep();
    script.set({ kind: "exited", code: 0, stdout: "not json" });
    await d.sweep();
    script.set({ kind: "killed" });
    await d.sweep();
    expect(lines.slice(1).map((l) => l.replace(/\. Listed peers.*/, ""))).toEqual([
      "Tailscale discovery is idle: `tailscale status` exited with code 1",
      "Tailscale discovery is idle: Tailscale is not running (its state is Stopped)",
      "Tailscale discovery is idle: `tailscale status --json` printed something that is not JSON",
      "Tailscale discovery is idle: `tailscale status` did not answer in time",
    ]);
    script.set(ok({}));
    await d.sweep();
    expect(lines.at(-1)).toBe("Tailscale discovery is running again");
    // And the listed peer was never touched.
    expect(live.peers).toEqual([{ name: "listed", url: "http://100.64.0.2:4000" }]);
    script.set({ kind: "killed" });
    await d.sweep();
    expect(lines.at(-1)).toStartWith("Tailscale discovery is idle: `tailscale status` did not answer in time");
  });

  test("a runner that throws is a reason, not a crash", async () => {
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d, lines } = discovery(live, async () => {
      throw new Error("boom");
    });
    await d.sweep();
    expect(lines[0]).toStartWith("Tailscale discovery is idle: tailscale status failed: boom");
  });

  test("a sweep under way is joined, not doubled", async () => {
    let release!: (r: StatusRun) => void;
    let calls = 0;
    const run: RunStatus = () => {
      calls++;
      return new Promise((resolve) => (release = resolve));
    };
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d } = discovery(live, run);
    const first = d.sweep();
    const second = d.sweep();
    expect(second).toBe(first);
    release(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"]) }));
    await first;
    expect(calls).toBe(1);
    expect(live.peers).toHaveLength(1);
  });

  test("start sweeps at once and on the interval; stop ends it, and a sweep cut off changes nothing", async () => {
    const script = scriptedRun(ok({}));
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d } = discovery(live, script.run, { intervalMs: 20 });
    d.start();
    expect(script.calls()).toBe(1);
    expect(await waitFor(() => script.calls() >= 3)).toBe(true);

    d.stop();
    const after = script.calls();
    // Stopped: a sweep asked for now does not run the CLI.
    await d.sweep();
    expect(script.calls()).toBe(after);
  });

  test("a sweep whose pings are out when it stops is cut off and adds nothing", async () => {
    let answer: ((yes: boolean) => void) | undefined;
    let signal: AbortSignal | undefined;
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const d = new TailscaleDiscovery(live, {
      port: 4000,
      run: scriptedRun(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"]) })).run,
      probe: (_url, s) => {
        signal = s;
        return new Promise<boolean>((resolve) => (answer = resolve));
      },
      log: () => {},
    });
    sweeps.push(d);
    const sweep = d.sweep();
    expect(await waitFor(() => answer !== undefined)).toBe(true);
    d.stop();
    expect(signal!.aborted).toBe(true);
    answer!(true);
    await sweep;
    expect(live.peers).toEqual([]);
  });
});

/** A store over a list, for the tests that are about discovery's use of one
 * rather than the database. `failing` makes every write throw. */
function memoryStore(initial: FoundPeer[] = [], failing = false) {
  const rows = new Map(initial.map((p) => [p.name, { ...p }]));
  const store: DiscoveredPeerStore = {
    load: () => [...rows.values()].map((p) => ({ ...p })),
    save(peer) {
      if (failing) throw new Error("disk full");
      rows.set(peer.name, { ...peer });
    },
    forget(name) {
      if (failing) throw new Error("disk full");
      rows.delete(name);
    },
  };
  return { store, rows: () => [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

const studioRow: FoundPeer = {
  name: "studio",
  url: "http://100.64.0.2:4000",
  dnsName: "studio.example.ts.net",
  addresses: ["100.64.0.2", "fd7a::2"],
};

describe("dbDiscoveredPeerStore", () => {
  test("keeps, replaces and forgets peers in the database, across a reopen", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-found-"));
    dirs.push(dir);
    const file = path.join(dir, "data.db");
    let clock = 1_000;
    const db = new Database(file);
    applyMigrations(db);
    const store = dbDiscoveredPeerStore(db, () => clock);
    store.save(studioRow);
    store.save({ name: "air", url: "http://100.64.0.3:4000", dnsName: "air.example.ts.net", addresses: ["100.64.0.3"] });
    clock = 2_000;
    // Upserted by name: a peer that moved is one row at its new address.
    store.save({ ...studioRow, url: "http://100.64.0.20:4000", addresses: ["100.64.0.20"] });
    expect(store.load()).toEqual([
      { name: "air", url: "http://100.64.0.3:4000", dnsName: "air.example.ts.net", addresses: ["100.64.0.3"] },
      { ...studioRow, url: "http://100.64.0.20:4000", addresses: ["100.64.0.20"] },
    ]);
    expect(db.query("SELECT name, found_at FROM discovered_peers ORDER BY name").all()).toEqual([
      { name: "air", found_at: 1_000 },
      { name: "studio", found_at: 2_000 },
    ]);
    store.forget("air");
    store.forget("nobody");
    db.close();

    const reopened = new Database(file);
    expect(dbDiscoveredPeerStore(reopened).load().map((p) => p.name)).toEqual(["studio"]);
    reopened.close();
  });

  test("a row whose addresses are not a JSON array loads with none", () => {
    const db = new Database(":memory:");
    applyMigrations(db);
    db.run(
      "INSERT INTO discovered_peers (name, url, dns_name, addresses, found_at) VALUES ('x', 'http://100.64.0.9:4000', '', 'nope', 1)",
    );
    expect(dbDiscoveredPeerStore(db).load()).toEqual([
      { name: "x", url: "http://100.64.0.9:4000", dnsName: "", addresses: [] },
    ]);
  });
});

describe("restoreFoundPeers", () => {
  test("lists what was found before, as found peers rather than listed ones, telling listeners once", () => {
    const live = new LiveFederation({ name: "laptop", peers: [{ name: "listed", url: "http://10.0.0.1:4000" }] });
    let changes = 0;
    live.onChange(() => changes++);
    const air: FoundPeer = { name: "air", url: "http://100.64.0.3:4100", dnsName: "air.example.ts.net", addresses: [] };
    const restored = restoreFoundPeers(live, memoryStore([studioRow, air]).store);
    expect(restored).toEqual([
      { name: "studio", url: "http://100.64.0.2:4000" },
      { name: "air", url: "http://100.64.0.3:4100" },
    ]);
    expect(live.peers.map((p) => p.name)).toEqual(["listed", "studio", "air"]);
    expect(live.staticPeers).toEqual([{ name: "listed", url: "http://10.0.0.1:4000" }]);
    expect(changes).toBe(1);
  });

  test("a peer listed in the file since wins, by name or by being the same machine", () => {
    for (const url of [
      "http://100.64.0.2:4000",
      "http://studio.example.ts.net:4000",
      "http://studio:4000",
      "http://[fd7a::2]:4000",
    ]) {
      const live = new LiveFederation({ name: "laptop", peers: [{ name: "mac-studio", url }] });
      expect({ url, restored: restoreFoundPeers(live, memoryStore([studioRow]).store) }).toEqual({ url, restored: [] });
    }
    const byName = new LiveFederation({ name: "laptop", peers: [{ name: "Studio", url: "http://10.0.0.5:4000" }] });
    expect(restoreFoundPeers(byName, memoryStore([studioRow]).store)).toEqual([]);
    // The same machine at another port is another daemon.
    const elsewhere = new LiveFederation({ name: "laptop", peers: [{ name: "other", url: "http://100.64.0.2:4100" }] });
    expect(restoreFoundPeers(elsewhere, memoryStore([studioRow]).store)).toHaveLength(1);
  });

  test("not one named like this machine, and not a row that would not pass as a peer", () => {
    const live = new LiveFederation({ name: "Studio", peers: [] });
    const rows: FoundPeer[] = [
      studioRow,
      { name: "bad+name", url: "http://100.64.0.4:4000", dnsName: "", addresses: [] },
      { name: "pathy", url: "http://100.64.0.5:4000/x", dnsName: "", addresses: [] },
      { name: "named", url: "http://named.example.ts.net:4000", dnsName: "", addresses: [] },
      { name: "ok", url: "http://100.64.0.6:4000", dnsName: "", addresses: [] },
    ];
    expect(restoreFoundPeers(live, memoryStore(rows).store)).toEqual([{ name: "ok", url: "http://100.64.0.6:4000" }]);
  });

  test("a restored peer is not pinged again, and is moved and forgotten like any found one", async () => {
    const asked: string[] = [];
    const { store, rows } = memoryStore([studioRow]);
    const live = new LiveFederation({ name: "laptop", peers: [] });
    restoreFoundPeers(live, store);
    const script = scriptedRun(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"], { Online: false }) }));
    const { d } = discovery(live, script.run, { store, probe: async (u) => (asked.push(u), true) });
    await d.sweep();
    expect(live.peers).toEqual([{ name: "studio", url: "http://100.64.0.2:4000" }]);
    script.set(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"]) }));
    await d.sweep();
    expect(asked).toEqual([]);
    script.set(ok({ k: node("studio.example.ts.net.", ["100.64.0.20"]) }));
    await d.sweep();
    expect(live.peers).toEqual([{ name: "studio", url: "http://100.64.0.20:4000" }]);
    expect(rows().map((r) => r.url)).toEqual(["http://100.64.0.20:4000"]);
    script.set(ok({}));
    await d.sweep();
    expect(live.peers).toEqual([]);
    expect(rows()).toEqual([]);
  });
});

describe("TailscaleDiscovery and its store", () => {
  test("a peer found or moved is kept, with its DNS name and addresses", async () => {
    const { store, rows } = memoryStore();
    const script = scriptedRun(ok({ k: node("Studio.example.ts.net.", ["fd7a::2", "100.64.0.2"]) }));
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d } = discovery(live, script.run, { store });
    await d.sweep();
    expect(rows()).toEqual([
      { name: "studio", url: "http://100.64.0.2:4000", dnsName: "studio.example.ts.net", addresses: ["fd7a::2", "100.64.0.2"] },
    ]);
    script.set(ok({ k: node("studio.example.ts.net.", ["100.64.0.20"]) }));
    await d.sweep();
    expect(rows()).toEqual([
      { name: "studio", url: "http://100.64.0.20:4000", dnsName: "studio.example.ts.net", addresses: ["100.64.0.20"] },
    ]);
  });

  test("a found peer is forgotten only once no node of its name is on the tailnet at all", async () => {
    const { store, rows } = memoryStore();
    const listed = { name: "desk", url: "http://100.64.0.8:4000" };
    const script = scriptedRun(
      ok({ a: node("studio.example.ts.net.", ["100.64.0.2"]), b: node("air.example.ts.net.", ["100.64.0.3"]) }),
    );
    const live = new LiveFederation({ name: "laptop", peers: [listed] });
    let changes = 0;
    live.onChange(() => changes++);
    const { d, lines } = discovery(live, script.run, { store });
    await d.sweep();
    expect(live.peers.map((p) => p.name)).toEqual(["desk", "air", "studio"]);
    expect(changes).toBe(1);

    // Offline, or handed to someone else: still on the tailnet, still a peer.
    script.set(
      ok({
        a: node("studio.example.ts.net.", ["100.64.0.2"], { Online: false }),
        b: node("air.example.ts.net.", ["100.64.0.3"], { UserID: 1 }),
      }),
    );
    await d.sweep();
    // A reading that failed says nothing about who is on the tailnet.
    for (const failed of [
      { kind: "killed" } as const,
      { kind: "exited", code: 1, stdout: "" } as const,
      { kind: "exited", code: 0, stdout: status({}, "Stopped") } as const,
    ]) {
      script.set(failed);
      await d.sweep();
    }
    expect(live.peers.map((p) => p.name)).toEqual(["desk", "air", "studio"]);
    expect(rows().map((r) => r.name)).toEqual(["air", "studio"]);
    expect(changes).toBe(1);

    // Both gone from the tailnet, the listed one too: the found ones go, in
    // one change; the listed one stays, as the file says it should.
    script.set(ok({}));
    await d.sweep();
    expect(live.peers).toEqual([listed]);
    expect(rows()).toEqual([]);
    expect(changes).toBe(2);
    expect(lines.filter((l) => l.startsWith("Forgot"))).toEqual([
      'Forgot peer "air": no longer on the tailnet',
      'Forgot peer "studio": no longer on the tailnet',
    ]);
  });

  test("a peer is forgotten only after missing from several readings in a row, so one empty netmap forgets nothing", async () => {
    const { store, rows } = memoryStore();
    const present = ok({ k: node("studio.example.ts.net.", ["100.64.0.2"]) });
    const script = scriptedRun(present);
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d } = discovery(live, script.run, { store, forgetAfterSweeps: 3 });
    await d.sweep();
    // Two empty readings, then it is back: the count starts over.
    script.set(ok({}));
    await d.sweep();
    await d.sweep();
    script.set(present);
    await d.sweep();
    script.set(ok({}));
    await d.sweep();
    await d.sweep();
    expect(live.peers.map((p) => p.name)).toEqual(["studio"]);
    expect(rows().map((r) => r.name)).toEqual(["studio"]);
    // The third in a row forgets it.
    await d.sweep();
    expect(live.peers).toEqual([]);
    expect(rows()).toEqual([]);
  });

  test("a store that cannot be written to is logged, and the list in memory is right regardless", async () => {
    const { store } = memoryStore([], true);
    const script = scriptedRun(ok({ k: node("studio.example.ts.net.", ["100.64.0.2"]) }));
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const { d, lines } = discovery(live, script.run, { store });
    await d.sweep();
    expect(live.peers).toEqual([{ name: "studio", url: "http://100.64.0.2:4000" }]);
    script.set(ok({}));
    await d.sweep();
    expect(live.peers).toEqual([]);
    expect(lines.filter((l) => l.includes("could not"))).toEqual([
      'Tailscale discovery could not remember peer "studio" across restarts: disk full',
      'Tailscale discovery could not forget peer "studio" across restarts: disk full',
    ]);
  });
});

// Over a real Bun.serve with the real task manager's broadcast, wired the way
// `server.ts` wires it: a peer found is one `machines` frame to every client
// of this daemon's own socket.
describe("the machines frame", () => {
  const clients: WebSocket[] = [];
  afterEach(() => {
    for (const c of clients.splice(0)) c.close();
  });

  test("a local socket client is told when discovery changes the list", async () => {
    const db = new Database(":memory:");
    applyMigrations(db);
    const manager = new TaskManager(db);
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const unwire = wireMachinesBroadcast(live, manager);
    let n = 0;
    const server = Bun.serve<WebSocketData>({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req, { data: { clientId: `c${++n}` } })) return;
        return new Response("upgrade failed", { status: 400 });
      },
      websocket: {
        perMessageDeflate: terminalSocketCompression,
        open(ws) {
          manager.registerClient(ws.data.clientId, ws);
        },
        message() {},
        close(ws) {
          manager.unregisterClient(ws.data.clientId);
        },
      },
    });
    servers.push(server as unknown as Server<unknown>);

    const received: ServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/terminal`);
    clients.push(ws);
    ws.onmessage = (e) => received.push(JSON.parse(String(e.data)));
    expect(await waitFor(() => manager.getConnections().length === 1)).toBe(true);

    const { d } = discovery(
      live,
      scriptedRun(
        ok({ a: node("studio.example.ts.net.", ["100.64.0.2"]), b: node("air.example.ts.net.", ["100.64.0.3"]) }),
      ).run,
    );
    await d.sweep();
    expect(await waitFor(() => received.length >= 1)).toBe(true);
    // Two machines found in one sweep are one change.
    expect(received).toEqual([{ type: "machines" }]);

    // Nothing new, nothing sent; a move is a change.
    await d.sweep();
    live.merge([{ name: "air", url: "http://100.64.0.30:4000" }]);
    expect(await waitFor(() => received.length >= 2)).toBe(true);
    expect(received).toEqual([{ type: "machines" }, { type: "machines" }]);
    unwire();
  });
});
