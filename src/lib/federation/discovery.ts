import * as fs from "fs";
import type { DiscoveredPeerStore, FoundPeer } from "./discovered-store";
import { effectivePort, peerNameProblem, peerOrigin, type LiveFederation, type Peer } from "./peers";

/**
 * Peers found on the tailnet rather than listed (TASK-159.5).
 *
 * With `"tailscale": true` in peers.json the daemon asks the local Tailscale
 * which other machines of this user's are online, knocks on each one's
 * `/api/ping` at the daemon port, and makes every machine that answers like a
 * CodeToaster a peer. A user whose machines all sit on one tailnet then lists
 * nothing at all, and a laptop that joins later shows up within one sweep.
 *
 * The peer is addressed by its tailnet IPv4, not its MagicDNS name: an IP
 * literal always passes the peer's origin guard, where a name would need that
 * peer started with `--allowed-host`.
 *
 * What is found stays, and is kept in the database so it stays across a
 * restart too (`restoreFoundPeers`). A machine that goes away is the browser's
 * to show as offline, as it does a listed peer that drops; taking it out of
 * the list would make its rows vanish mid-glance, only to return on the next
 * sweep when it wakes — and the browser, which takes the list as complete,
 * would throw away the tabs and links it had on that machine meanwhile. Only a
 * machine that has left the tailnet altogether is forgotten: that one is not
 * coming back under its name.
 */

/** Often enough that a laptop opened on the tailnet appears while the user is
 * still looking for it; rarely enough that the cost — one `tailscale status`,
 * and a ping to each online machine not already found — is nothing. */
export const DISCOVERY_INTERVAL_MS = 30_000;
/** Successful readings in a row a found peer must be missing from before it
 * is forgotten: a minute and a half at the default interval. */
export const FORGET_AFTER_SWEEPS = 3;
/** The CLI answers from tailscaled's memory in milliseconds; this is for one
 * that is wedged, so a sweep cannot hang the next forever. */
const STATUS_TIMEOUT_MS = 5_000;
/** A machine on the tailnet that is not running a daemon either refuses at
 * once or, behind a firewall, never answers; two seconds is generous for one
 * that is. */
const PROBE_TIMEOUT_MS = 2_000;

/** Where the Mac app keeps its CLI. The app does not put it on PATH, and a
 * daemon started by launchd has a short PATH anyway. */
export const MAC_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** One machine on the tailnet that could be a peer. */
export interface TailnetNode {
  /** The first label of its MagicDNS name, lower-cased: `studio` for
   * `Studio.example.ts.net.`. */
  name: string;
  /** Its MagicDNS name without the trailing dot, lower-cased. */
  dnsName: string;
  /** The tailnet IPv4 it is reached at. */
  ipv4: string;
  /** Every tailnet address it has, v6 included, lower-cased. */
  addresses: string[];
}

export type StatusReading =
  | {
      ok: true;
      nodes: TailnetNode[];
      /** The MagicDNS label of every other machine on the tailnet, online or
       * not, this user's or not, sorted: what a found peer has to be missing
       * from before it is forgotten. */
      onTailnet: string[];
      /** This machine's own MagicDNS label, when it is one a peer could be
       * called by: what every other machine discovering this one names it. */
      selfName?: string;
    }
  | { ok: false; reason: string };

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isIPv4(value: string): boolean {
  const m = IPV4.exec(value);
  return !!m && m.slice(1).every((part) => Number(part) <= 255);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The machines in `tailscale status --json` that may be peers, or why there
 * are none to be had.
 *
 * Only `Peer`: `Self` is this machine. Only those online, since an offline
 * one cannot answer a ping. Only those owned by the user `Self` is owned by,
 * the two `UserID`s equal: on a tailnet several people share, a coworker's
 * laptop answers a ping like any other, and adopting it would hand this
 * browser their tasks and terminals. A tagged machine is owned by the tailnet's
 * one tagged-devices user, so a tagged `Self` finds the other tagged machines
 * and nobody's own. A node or a `Self` with no numeric `UserID` cannot be shown
 * to be the user's, and is not taken. Never a `ShareeNode`, a machine shared in
 * from someone else's tailnet, for the same reason. And only a name that would
 * pass as a listed peer's — a node whose name breaks the rules is skipped, not
 * renamed, since a made-up name is one the user would not recognize.
 *
 * `onTailnet` is read before any of that, from every node: a found peer is
 * forgotten only once its machine is missing from the tailnet, and one that is
 * merely asleep, or no longer ours to knock on, is still there.
 */
export function readTailscaleStatus(text: string): StatusReading {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { ok: false, reason: "`tailscale status --json` printed something that is not JSON" };
  }
  if (!isObject(document)) {
    return { ok: false, reason: "`tailscale status --json` printed something that is not a status" };
  }
  if (document.BackendState !== "Running") {
    const state = typeof document.BackendState === "string" ? document.BackendState : "unknown";
    return { ok: false, reason: `Tailscale is not running (its state is ${state})` };
  }
  // An empty tailnet may print either; both mean nobody else is there.
  const peers = document.Peer ?? {};
  if (!isObject(peers)) {
    return { ok: false, reason: "`tailscale status --json` printed a Peer that is not a map" };
  }
  const self = isObject(document.Self) ? document.Self : undefined;
  const owner = typeof self?.UserID === "number" ? self.UserID : undefined;
  const nodes: TailnetNode[] = [];
  const onTailnet = new Set<string>();
  for (const entry of Object.values(peers)) {
    if (!isObject(entry) || typeof entry.DNSName !== "string") continue;
    const dnsName = entry.DNSName.replace(/\.$/, "").toLowerCase();
    const name = dnsLabel(dnsName);
    if (!name) continue;
    onTailnet.add(name);
    if (entry.Online !== true || entry.ShareeNode === true) continue;
    if (owner === undefined || entry.UserID !== owner) continue;
    const addresses = Array.isArray(entry.TailscaleIPs)
      ? entry.TailscaleIPs.filter((ip): ip is string => typeof ip === "string").map((ip) => ip.toLowerCase())
      : [];
    const ipv4 = addresses.find(isIPv4);
    if (!ipv4) continue;
    nodes.push({ name, dnsName, ipv4, addresses });
  }
  // By name, so what is found together is added, logged and listed in an
  // order that does not depend on how tailscaled happened to key its map.
  nodes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const selfName = self ? dnsLabel(self.DNSName) : undefined;
  return { ok: true, nodes, onTailnet: [...onTailnet].sort(), ...(selfName ? { selfName } : {}) };
}

/** The first label of a MagicDNS name, lowercased, when it passes as a peer
 * name; otherwise nothing. */
function dnsLabel(dnsName: unknown): string | undefined {
  if (typeof dnsName !== "string") return undefined;
  const name = dnsName.replace(/\.$/, "").toLowerCase().split(".")[0] ?? "";
  return name === "" || peerNameProblem(name) ? undefined : name;
}

export interface CandidateContext {
  /** This machine's name, which no peer may take. */
  selfName: string;
  /** The peers the file listed, which win over anything found. */
  staticPeers: readonly Peer[];
  /** The port other daemons listen on. */
  port: number;
}

/**
 * The peers the found machines would be, less those the file already covers.
 *
 * A listed peer wins by name, and also by being the same machine: one listed as
 * `http://studio.example.ts.net:4000` or by its tailnet IP is that node, under
 * whatever name the file gave it, and finding it again under its MagicDNS
 * label would put the one machine in the sidebar twice.
 */
export function discoveryCandidates(nodes: readonly TailnetNode[], context: CandidateContext): Peer[] {
  const self = context.selfName.toLowerCase();
  const listed = new Set(context.staticPeers.map((peer) => peer.name.toLowerCase()));
  const out: Peer[] = [];
  for (const node of nodes) {
    if (node.name === self || listed.has(node.name)) continue;
    if (context.staticPeers.some((peer) => isListedAs(peer, node, context.port))) continue;
    const url = peerOrigin(`http://${node.ipv4}:${context.port}`);
    if (url) out.push({ name: node.name, url });
  }
  return out;
}

/** Whether a listed peer is this node at this port. */
function isListedAs(peer: Peer, node: TailnetNode, port: number): boolean {
  const url = new URL(peer.url);
  if (effectivePort(url) !== port) return false;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return host === node.dnsName || host === node.name || node.addresses.includes(host);
}

/**
 * Put the peers found before the last restart back in the list, before the
 * daemon serves anything, and answer which were put back.
 *
 * Held to the rules a sweep's find is held to, through the same
 * `discoveryCandidates`: peers.json may have gained an entry for one of these
 * machines since (it wins, by name or by being the same machine), or this
 * machine may now go by one's name. Each is checked at the port it was found
 * at rather than the one discovery will use, since that is the daemon the row
 * is about; a sweep that finds it answering somewhere else moves it.
 *
 * Whatever is put back is shown offline until it answers, as a listed peer
 * is. A row passed over stays in the store: it is about a machine still on
 * the tailnet for all this knows, and is weighed again at the next boot.
 */
export function restoreFoundPeers(federation: LiveFederation, store: DiscoveredPeerStore): Peer[] {
  const restored: Peer[] = [];
  for (const row of store.load()) {
    // A row is checked as a file entry is, since a hand-edited database is
    // as possible as a hand-edited file, and a bad one is skipped rather than
    // failing the start over a cache.
    const url = peerOrigin(row.url);
    if (!url || peerNameProblem(row.name)) continue;
    const at = new URL(url);
    if (!isIPv4(at.hostname)) continue;
    const node: TailnetNode = {
      name: row.name.toLowerCase(),
      dnsName: row.dnsName.toLowerCase(),
      ipv4: at.hostname,
      addresses: [...new Set([at.hostname, ...row.addresses.map((a) => a.toLowerCase())])],
    };
    restored.push(
      ...discoveryCandidates([node], {
        selfName: federation.name,
        staticPeers: federation.staticPeers,
        port: effectivePort(at),
      }),
    );
  }
  return federation.merge(restored).added;
}

/** How one run of `tailscale status --json` went. */
export type StatusRun =
  | { kind: "missing"; looked: string }
  | { kind: "killed" }
  | { kind: "exited"; code: number; stdout: string };

export type RunStatus = (signal: AbortSignal) => Promise<StatusRun>;

/** Which CLI to run: `CODETOASTER_TAILSCALE_BIN` when set (so a test can
 * stand in a fake, and a user with it somewhere odd can point at it), else
 * `tailscale` on PATH, else the Mac app's own copy. */
export function tailscaleBinary(
  env: Record<string, string | undefined> = process.env,
  which: (command: string) => string | null = (command) => Bun.which(command),
  exists: (path: string) => boolean = fs.existsSync,
): string | undefined {
  const override = env.CODETOASTER_TAILSCALE_BIN;
  if (override) return override;
  return which("tailscale") ?? (exists(MAC_APP_CLI) ? MAC_APP_CLI : undefined);
}

/** `tailscale status --json` through `Bun.spawn` (never `Bun.$`, CLAUDE.md),
 * killed on the timeout or when discovery stops. Looked up afresh each run, so
 * installing Tailscale while the daemon is up is picked up by the next sweep. */
export function spawnTailscaleStatus(timeoutMs = STATUS_TIMEOUT_MS): RunStatus {
  return async (signal) => {
    const binary = tailscaleBinary();
    const looked = process.env.CODETOASTER_TAILSCALE_BIN
      ? `CODETOASTER_TAILSCALE_BIN (${process.env.CODETOASTER_TAILSCALE_BIN})`
      : `PATH or ${MAC_APP_CLI}`;
    if (!binary) return { kind: "missing", looked };
    let proc: Bun.Subprocess<"ignore", "pipe", "ignore">;
    try {
      proc = Bun.spawn([binary, "status", "--json"], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        timeout: timeoutMs,
        signal,
      });
    } catch {
      // Not there after all, or not executable: Bun.spawn throws before
      // there is a process.
      return { kind: "missing", looked };
    }
    // Read alongside the exit rather than after it, so a status larger than
    // the pipe's buffer cannot leave the CLI blocked writing it.
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text().catch(() => ""), proc.exited]);
    if (proc.signalCode !== null) return { kind: "killed" };
    return { kind: "exited", code, stdout };
  };
}

/** Whether `url` is a CodeToaster: its `/api/ping`, which every build has had,
 * answers `{ status: "ok" }`. Sent with no Origin, so the peer's guard admits
 * it as it would the CLI. */
export async function probePing(url: string, signal: AbortSignal, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/ping`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      // A redirect is something other than a daemon answering.
      redirect: "manual",
    });
    if (!res.ok) {
      await res.body?.cancel();
      return false;
    }
    const body: unknown = await res.json();
    return isObject(body) && body.status === "ok";
  } catch {
    return false;
  }
}

export interface DiscoveryOptions {
  /** The port the other daemons listen on. */
  port: number;
  /** Runs `tailscale status --json`. A test hands in a fake. */
  run?: RunStatus;
  /** Answers whether a URL is a CodeToaster. */
  probe?: (url: string, signal: AbortSignal) => Promise<boolean>;
  intervalMs?: number;
  /** See `FORGET_AFTER_SWEEPS`. */
  forgetAfterSweeps?: number;
  log?: (line: string) => void;
  /** Where what is found is kept across restarts. Absent keeps it in memory
   * only, which is what a test that is not about the store wants. */
  store?: DiscoveredPeerStore;
}

/**
 * The sweep, run once at once and then on an interval for the daemon's life.
 *
 * Never fatal: Tailscale not installed, logged out or wedged leaves discovery
 * idle and the listed peers working, and says so once — a line every thirty
 * seconds would bury the log of a daemon on a machine that simply has no
 * Tailscale, which is a reasonable place for a shared peers.json to land.
 */
export class TailscaleDiscovery {
  private readonly port: number;
  private readonly run: RunStatus;
  private readonly probe: (url: string, signal: AbortSignal) => Promise<boolean>;
  private readonly intervalMs: number;
  private readonly log: (line: string) => void;
  private readonly store: DiscoveredPeerStore | undefined;
  /** The listed peers, which discovery never adds, moves or forgets. */
  private readonly staticPeers: readonly Peer[];
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | undefined;
  private stopped = false;
  /** Kills the CLI and cancels the pings of a sweep still out when `stop`
   * is called. */
  private readonly abort = new AbortController();
  /** Why the last sweep could not run, so the same reason is logged once. */
  private problem: string | undefined;
  /** How many successful readings in a row each found peer has been missing
   * from; see `forgetGone`. */
  private readonly absent = new Map<string, number>();
  private readonly forgetAfter: number;

  constructor(
    private readonly federation: LiveFederation,
    options: DiscoveryOptions,
  ) {
    this.port = options.port;
    this.run = options.run ?? spawnTailscaleStatus();
    this.probe = options.probe ?? probePing;
    this.intervalMs = options.intervalMs ?? DISCOVERY_INTERVAL_MS;
    this.log = options.log ?? ((line) => console.log(line));
    this.store = options.store;
    this.forgetAfter = Math.max(1, options.forgetAfterSweeps ?? FORGET_AFTER_SWEEPS);
    // From the federation's own record of the file, not a copy of `peers`:
    // by now that holds the peers restored from the store as well.
    this.staticPeers = federation.staticPeers;
  }

  /** Sweeps now, without waiting for it, and every interval after; the timer
   * does not hold the process open. */
  start(): void {
    if (this.stopped || this.timer) return;
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), this.intervalMs);
    this.timer.unref?.();
  }

  /** For good: the timer goes, and a sweep under way is cut off and changes
   * nothing. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort.abort();
  }

  /** One sweep, or the one already under way: a slow CLI or a ping that is
   * timing out must not let a second sweep start on top of the first. */
  sweep(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.inFlight ??= this.once().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async once(): Promise<void> {
    let reading: StatusReading;
    try {
      reading = interpret(await this.run(this.abort.signal));
    } catch (e: unknown) {
      reading = { ok: false, reason: `tailscale status failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (this.stopped) return;
    if (!reading.ok) {
      if (reading.reason !== this.problem) {
        this.problem = reading.reason;
        this.log(`Tailscale discovery is idle: ${reading.reason}. Listed peers are unaffected; retrying every ${this.intervalMs / 1000}s`);
      }
      return;
    }
    if (this.problem !== undefined) {
      this.problem = undefined;
      this.log("Tailscale discovery is running again");
    }
    // Called what the other machines will call it. A name taken from the host
    // is only a guess — macOS says `Tiens-MacBook-Pro` where MagicDNS says
    // `tiens-macbook-pro`, or adds `-1` when two devices share a host name —
    // and a machine labelled one way in its own tab and another in its peers'
    // reads as two machines. A name the file gave is the user's, and stands.
    if (reading.selfName && this.federation.nameFromHost) {
      const before = this.federation.name;
      if (this.federation.rename(reading.selfName)) {
        this.log(`Federating as "${reading.selfName}", this machine's Tailscale name (was "${before}")`);
      }
    }

    this.forgetGone(reading.onTailnet);

    // Only those not already listed at that address: a machine found once is
    // not pinged again every sweep, and one whose IP changed is pinged at its
    // new one before the list is pointed there.
    const current = this.federation.peers;
    const candidates = discoveryCandidates(reading.nodes, {
      selfName: this.federation.name,
      staticPeers: this.staticPeers,
      port: this.port,
    }).filter((c) => !current.some((p) => p.name === c.name && p.url === c.url));
    const answered = await Promise.all(
      candidates.map((c) => this.probe(c.url, this.abort.signal).catch(() => false)),
    );
    if (this.stopped) return;
    const found = candidates.filter((_, i) => answered[i]);
    const { added, moved } = this.federation.merge(found);
    for (const peer of added) this.log(`Found peer "${peer.name}" on Tailscale at ${peer.url}`);
    for (const peer of moved) this.log(`Peer "${peer.name}" moved to ${peer.url}`);
    const nodes = new Map(reading.nodes.map((node) => [node.name, node]));
    for (const peer of [...added, ...moved]) {
      const node = nodes.get(peer.name);
      if (!node) continue;
      const kept: FoundPeer = { ...peer, dnsName: node.dnsName, addresses: node.addresses };
      this.keep(`remember peer "${peer.name}"`, (store) => store.save(kept));
    }
  }

  /** Forget every found peer whose machine has left the tailnet: no node of
   * its name at all, online or not. A listed peer is never forgotten, and
   * only a reading that succeeded gets here, so Tailscale being down or the
   * CLI failing forgets nothing. */
  private forgetGone(onTailnet: readonly string[]): void {
    const present = new Set(onTailnet);
    const listed = new Set(this.staticPeers.map((peer) => peer.name));
    // Missing from several readings in a row, not one: a tailscaled that has
    // just started, or a laptop just woken, can say Running before its netmap
    // has arrived, and one empty `Peer` map would otherwise forget every
    // machine found — and the layouts the browser keeps for their tasks.
    const gone: string[] = [];
    for (const peer of this.federation.peers) {
      if (listed.has(peer.name) || present.has(peer.name)) {
        this.absent.delete(peer.name);
        continue;
      }
      const misses = (this.absent.get(peer.name) ?? 0) + 1;
      this.absent.set(peer.name, misses);
      if (misses >= this.forgetAfter) gone.push(peer.name);
    }
    for (const name of this.absent.keys()) {
      if (!this.federation.peers.some((peer) => peer.name === name)) this.absent.delete(name);
    }
    if (gone.length === 0) return;
    for (const name of gone) this.absent.delete(name);
    for (const peer of this.federation.remove(gone)) {
      this.log(`Forgot peer "${peer.name}": no longer on the tailnet`);
      this.keep(`forget peer "${peer.name}"`, (store) => store.forget(peer.name));
    }
  }

  /** A write to the store, when there is one. A failure — a full disk
   * (TASK-158), a locked database — is logged and the sweep goes on: the list
   * in memory is already right, and a sweep that threw would be an unhandled
   * rejection out of the timer, where discovery promises never to be fatal. */
  private keep(what: string, write: (store: DiscoveredPeerStore) => void): void {
    if (!this.store) return;
    try {
      write(this.store);
    } catch (e: unknown) {
      this.log(`Tailscale discovery could not ${what} across restarts: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** A run of the CLI as a reading, or the reason it is not one. The reasons are
 * fixed sentences, with nothing that differs from one failing run to the next,
 * because the same reason is logged only once. */
function interpret(run: StatusRun): StatusReading {
  switch (run.kind) {
    case "missing":
      return { ok: false, reason: `no tailscale CLI was found (looked in ${run.looked})` };
    case "killed":
      return { ok: false, reason: "`tailscale status` did not answer in time" };
    case "exited":
      if (run.code !== 0) return { ok: false, reason: `\`tailscale status\` exited with code ${run.code}` };
      return readTailscaleStatus(run.stdout);
  }
}
