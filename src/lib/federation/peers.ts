import * as fs from "fs";
import { isIP } from "net";
import * as os from "os";
import * as path from "path";
import type { ServerMessage } from "../xtmux/types";

/**
 * Which other daemons this one reaches through to (TASK-159.1).
 *
 * Federation makes one daemon (the hub) a tunnel to others (its peers): the
 * browser asks the hub for `/api/m/<peer>/…` and `/terminal?machine=<peer>`,
 * and the hub forwards them without reading them. What it needs to know is
 * therefore only a name the browser may say and the address it stands for.
 *
 * The file is `~/.codetoaster/peers.json`:
 *
 *     { "name": "laptop", "peers": [{ "name": "studio", "url": "http://100.64.0.7:4000" }] }
 *
 * No file means no peers, which is federation off. Like profiles.json it is
 * read once at startup and a bad one fails the start: a typo in a peer's URL is
 * better reported now, naming the file, than as a machine that silently never
 * shows up in the sidebar.
 *
 * One file can serve every machine (TASK-159.5). An entry that is this machine
 * — by name, or by an address of its own at this daemon's port — is skipped
 * rather than refused, so the same list of all of them can be copied to each.
 * And `"tailscale": true` adds the peers Tailscale knows of as they answer
 * (`discovery.ts`), so the list can also be left out altogether.
 *
 * The URLs stay on the server. The browser is told names only, so a peer's
 * address is never something a page can read or choose.
 */

export interface Peer {
  /** What the browser calls it, and the only key it is looked up by. */
  name: string;
  /** Its origin, `http(s)://host[:port]` with nothing after it. */
  url: string;
}

/** `"tailscale"` in the file: find peers on the tailnet (TASK-159.5). */
export interface TailscaleOption {
  /** The port the other daemons listen on. Absent means this daemon's own,
   * which is only known once it is listening (`--port 0`), so it is resolved
   * by the server rather than here. */
  port?: number;
}

export interface FederationConfig {
  /** This machine's display name. */
  readonly name: string;
  /** Read afresh by every request: with Tailscale discovery the list grows
   * while the daemon runs (`LiveFederation`). */
  readonly peers: readonly Peer[];
  /** Present when the file turns Tailscale discovery on. */
  readonly tailscale?: TailscaleOption;
  /** The name is the host's rather than one the file gave, so discovery may
   * replace it with this machine's Tailscale name. */
  readonly nameFromHost?: boolean;
}

/** How this daemon can be told apart from its peers in a shared file. */
export interface SelfAddress {
  /** The port this daemon listens on. Absent, or 0 (the OS picks one after the
   * file has been read), turns matching by address off: an entry can then only
   * be this machine by its name. */
  port?: number;
  /** This machine's own IP addresses. Defaults to every interface's, loopback
   * included. */
  addresses?: readonly string[];
}

/** Letters, digits, `.`, `_` and `-`: a name that goes into a URL path and a
 * query string as it is, so nothing about it needs escaping on either side. */
const PEER_NAME = /^[A-Za-z0-9._-]+$/;
export const MAX_MACHINE_NAME = 63;

/** Why `name` cannot be a peer's name, or undefined when it can. Shared with
 * discovery, so a name taken from Tailscale is held to the rules a typed one
 * is. */
export function peerNameProblem(name: string): string | undefined {
  if (!PEER_NAME.test(name)) return `needs a "name" of letters, digits, ".", "_" or "-"`;
  // A path segment of its own in `/api/m/<name>/`, so a dot-segment would be
  // folded away by every URL parser on the way: `/api/m/../tasks/x` is this
  // machine's `/api/tasks/x`, and a peer named so would have its requests
  // land here.
  if (name === "." || name === "..") return `a name cannot be "." or ".."`;
  if (name.length > MAX_MACHINE_NAME) return `name is longer than ${MAX_MACHINE_NAME} characters`;
  return undefined;
}

/**
 * The peer list as the running daemon holds it: the file's peers, and those
 * discovery adds after them.
 *
 * One object handed to the proxy, the tunnel and `/api/machines`, each of which
 * reads `peers` per request, so a peer found at runtime is reachable on the
 * next one. The array is replaced rather than changed in place, so a reader
 * holding the old one finishes with a consistent list.
 */
export class LiveFederation implements FederationConfig {
  readonly tailscale?: TailscaleOption;
  readonly nameFromHost?: boolean;
  /** The peers the file listed. Taken here, from the config, rather than by
   * whoever asks later: peers restored from the database at boot are merged
   * before discovery exists, and a snapshot of `peers` taken then would count
   * them as listed — never moved, never forgotten. */
  readonly staticPeers: readonly Peer[];
  private currentName: string;
  private list: readonly Peer[];
  private readonly listeners = new Set<() => void>();

  constructor(config: FederationConfig) {
    this.currentName = config.name;
    this.tailscale = config.tailscale;
    this.nameFromHost = config.nameFromHost;
    this.staticPeers = config.peers.map((peer) => ({ ...peer }));
    this.list = [...config.peers];
  }

  get name(): string {
    return this.currentName;
  }

  get peers(): readonly Peer[] {
    return this.list;
  }

  /** Call this machine something else, telling the listeners. Refused — false
   * — when a peer already goes by it, since two machines of one name could no
   * longer be told apart; and a no-op when the name is the same. */
  rename(name: string): boolean {
    if (name === this.currentName) return false;
    if (this.list.some((peer) => peer.name.toLowerCase() === name.toLowerCase())) return false;
    this.currentName = name;
    for (const listener of [...this.listeners]) listener();
    return true;
  }

  /** Add each peer, or move one already listed under its name to its new
   * address. Answers which were which, and tells the listeners once, only when
   * something changed: several machines found together are one change. */
  merge(peers: readonly Peer[]): { added: Peer[]; moved: Peer[] } {
    const next = [...this.list];
    const added: Peer[] = [];
    const moved: Peer[] = [];
    for (const peer of peers) {
      const at = next.findIndex((p) => p.name === peer.name);
      if (at < 0) {
        next.push({ ...peer });
        added.push(peer);
      } else if (next[at]!.url !== peer.url) {
        next[at] = { ...peer };
        moved.push(peer);
      }
    }
    if (added.length > 0 || moved.length > 0) {
      this.list = next;
      for (const listener of [...this.listeners]) listener();
    }
    return { added, moved };
  }

  /** Take out the peers of these names, answering which went, and tell the
   * listeners once, only when one did. A listed peer is never taken out, by
   * whoever asks: the file is the user's word that the machine exists, and the
   * browser shows one that is away as offline. */
  remove(names: Iterable<string>): Peer[] {
    const wanted = new Set(names);
    const listed = new Set(this.staticPeers.map((peer) => peer.name));
    const removed = this.list.filter((peer) => wanted.has(peer.name) && !listed.has(peer.name));
    if (removed.length > 0) {
      this.list = this.list.filter((peer) => !removed.includes(peer));
      for (const listener of [...this.listeners]) listener();
    }
    return removed;
  }

  /** Called after every change to the list. Returns the unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** The one frame a change to the list sends. It carries nothing: a client
 * reads `/api/machines` again, as it does on every connect, so there is one
 * way to learn the list rather than two that could disagree. */
export const MACHINES_CHANGED: ServerMessage = { type: "machines" };

/**
 * Tell every browser on this daemon's own socket when the list changes — as
 * `server.ts` wires it and the socket test mounts it, so the test is not of a
 * copy. `clients` is the task manager, whose broadcast reaches registered
 * sockets only; a tunnel socket never registers, so a peer's browser is not
 * told about this daemon's list. Returns the unsubscribe.
 */
export function wireMachinesBroadcast(
  federation: LiveFederation,
  clients: { broadcastToAll(message: object): void },
): () => void {
  return federation.onChange(() => clients.broadcastToAll(MACHINES_CHANGED));
}

/** Every IP address of this machine's interfaces, loopback included: a file
 * that names this machine as `http://127.0.0.1:4000` is as much about it as one
 * that uses its tailnet address. */
export function localAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) out.push(entry.address.toLowerCase());
  }
  return out;
}

export function peersPath(): string {
  return path.join(os.homedir(), ".codetoaster", "peers.json");
}

/** The host name as people say it: macOS reports `studio.local`, and the
 * `.local` is mDNS plumbing rather than part of the name. */
export function defaultMachineName(hostname: string = os.hostname()): string {
  return hostname.replace(/\.local\.?$/i, "") || hostname;
}

/** Federation off: what a daemon with no peers.json runs on. */
export function standaloneFederation(hostname?: string): FederationConfig {
  return { name: defaultMachineName(hostname), peers: [] };
}

export function findPeer(config: FederationConfig, name: string): Peer | undefined {
  return config.peers.find((peer) => peer.name === name);
}

export function loadFederation(
  filePath: string = peersPath(),
  hostname: string = os.hostname(),
  /** The path was named (`--peers`), so its absence is a mistake to report
   * rather than federation off: a typo in it would otherwise start a hub
   * with no peers and nothing saying why. */
  required = false,
  self: SelfAddress = {},
): FederationConfig {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (e: unknown) {
    // Only a missing file at the default path means "no federation". Anything
    // else is a file the user meant to be read, and running without their
    // peers would hide it.
    if (!required && (e as NodeJS.ErrnoException)?.code === "ENOENT") {
      return standaloneFederation(hostname);
    }
    throw new Error(`Could not read peers from ${filePath}: ${messageOf(e)}`);
  }

  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (e: unknown) {
    throw new Error(`Could not parse peers in ${filePath}: ${messageOf(e)}`);
  }
  const fail = (problem: string): never => {
    throw new Error(`Peers in ${filePath}: ${problem}`);
  };
  if (!isObject(document)) fail(`the file must be an object with a "peers" array`);
  const doc = document as Record<string, unknown>;
  // Unknown keys are refused rather than ignored, so `"peer": […]` is a
  // message instead of a hub that quietly has none.
  for (const key of Object.keys(doc)) {
    if (key !== "name" && key !== "peers" && key !== "tailscale") fail(`unknown key ${JSON.stringify(key)}`);
  }

  let named: string | undefined;
  if (doc.name !== undefined) {
    if (typeof doc.name !== "string" || doc.name.trim() === "") fail(`"name" must be a non-empty string`);
    named = (doc.name as string).trim();
    if (named.length > MAX_MACHINE_NAME) fail(`"name" is longer than ${MAX_MACHINE_NAME} characters`);
  }

  const tailscale = tailscaleOption(doc.tailscale, fail);

  // Only absent means none: a `null` is a file that said something, and
  // reading it as "no peers" is the silent standalone start this refuses.
  const rawPeers = doc.peers === undefined ? [] : doc.peers;
  if (!Array.isArray(rawPeers)) fail(`"peers" must be an array`);
  // Every entry is checked in full, this machine's included, before any is
  // set aside: a shared file is the same file on every machine, and a typo in
  // it should fail every start rather than all but one.
  const entries: Peer[] = [];
  // Case-folded, so `Studio` and `studio` cannot both be configured and then
  // be told apart only by a capital letter in the sidebar.
  const seen = new Set<string>();
  (rawPeers as unknown[]).forEach((entry, i) => {
    const where = `peer ${i + 1}`;
    if (!isObject(entry)) fail(`${where} must be an object with "name" and "url"`);
    const peer = entry as Record<string, unknown>;
    for (const key of Object.keys(peer)) {
      if (key !== "name" && key !== "url") fail(`${where} has unknown key ${JSON.stringify(key)}`);
    }
    if (typeof peer.name !== "string") fail(`${where} needs a "name" of letters, digits, ".", "_" or "-"`);
    const peerName = peer.name as string;
    const problem = peerNameProblem(peerName);
    if (problem) fail(PEER_NAME.test(peerName) ? `peer ${JSON.stringify(peerName)}: ${problem}` : `${where} ${problem}`);
    if (seen.has(peerName.toLowerCase())) fail(`peer ${JSON.stringify(peerName)} is listed twice`);
    seen.add(peerName.toLowerCase());
    const url = peerOrigin(peer.url);
    if (!url) {
      fail(
        `peer ${JSON.stringify(peerName)}: "url" must be an http(s) origin such as http://100.64.0.7:4000`,
      );
    }
    entries.push({ name: peerName, url: url! });
  });

  // Which entry is this machine. By address first, because that is the one
  // that can name it: a file with no top-level "name" copied to every machine
  // has no other way to say which entry is which, and the host name may not be
  // what the others call it.
  const addresses = new Set((self.addresses ?? localAddresses()).map((a) => a.toLowerCase()));
  const byAddress = self.port ? entries.filter((peer) => isAddressOf(peer.url, addresses, self.port!)) : [];
  if (byAddress.length > 1) {
    fail(`${describeEntries(byAddress)} are all this machine's address and port; only one entry can be this machine`);
  }
  const name = named ?? byAddress[0]?.name ?? defaultMachineName(hostname);
  const isSelf = (peer: Peer) => byAddress.includes(peer) || peer.name.toLowerCase() === name.toLowerCase();
  const selves = entries.filter(isSelf);
  // Two entries for one machine means one of them is not what its author
  // thought it was — most likely the file's "name" and an entry's address
  // disagree about which machine this is — and guessing which to drop would
  // either hide a peer or point the sidebar at this machine as another.
  if (selves.length > 1) {
    fail(`${describeEntries(selves)} are both this machine ("${name}"); only one entry can be`);
  }
  return {
    name,
    peers: entries.filter((peer) => !isSelf(peer)),
    ...(tailscale ? { tailscale } : {}),
    // Only with discovery on, the one thing that can offer a better name.
    ...(tailscale && named === undefined && byAddress.length === 0 ? { nameFromHost: true } : {}),
  };
}

function describeEntries(peers: readonly Peer[]): string {
  return peers.map((peer) => `peer ${JSON.stringify(peer.name)} (${peer.url})`).join(" and ");
}

/** `"tailscale"`: `true`, or an object saying which port the others listen on.
 * `false` is accepted as off, so the key can be switched without deleting it. */
function tailscaleOption(value: unknown, fail: (problem: string) => never): TailscaleOption | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true) return {};
  const usage = `"tailscale" must be true or an object such as { "port": 4000 }`;
  if (!isObject(value)) fail(usage);
  const option = value as Record<string, unknown>;
  for (const key of Object.keys(option)) {
    if (key !== "port") fail(`"tailscale" has unknown key ${JSON.stringify(key)}`);
  }
  if (option.port === undefined) return {};
  const port = option.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`"tailscale" "port" must be a whole number from 1 to 65535`);
  }
  return { port: port as number };
}

/** Whether an origin is one of `addresses` at `port`. Only an IP literal can
 * be: a host name would need resolving, and a name that resolves here may not
 * resolve the same way on the machines the file is copied to. */
function isAddressOf(origin: string, addresses: ReadonlySet<string>, port: number): boolean {
  const url = new URL(origin);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  if (!isIP(host) || !addresses.has(host)) return false;
  return effectivePort(url) === port;
}

/** The port a URL connects to: an empty `port` is the scheme's default. */
export function effectivePort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/** The origin a configured URL stands for, or undefined when it is anything
 * more than one. A path would be silently dropped by the proxy, which builds
 * every request from `/api/` up, so one is refused rather than ignored. */
export function peerOrigin(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password || url.search || url.hash) return undefined;
  if (url.pathname !== "/") return undefined;
  return url.origin;
}

function isObject(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
