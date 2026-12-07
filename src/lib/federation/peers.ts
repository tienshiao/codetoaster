import * as fs from "fs";
import * as os from "os";
import * as path from "path";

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
 * The URLs stay on the server. The browser is told names only, so a peer's
 * address is never something a page can read or choose.
 */

export interface Peer {
  /** What the browser calls it, and the only key it is looked up by. */
  name: string;
  /** Its origin, `http(s)://host[:port]` with nothing after it. */
  url: string;
}

export interface FederationConfig {
  /** This machine's display name. */
  name: string;
  peers: Peer[];
}

/** Letters, digits, `.`, `_` and `-`: a name that goes into a URL path and a
 * query string as it is, so nothing about it needs escaping on either side. */
const PEER_NAME = /^[A-Za-z0-9._-]+$/;
export const MAX_MACHINE_NAME = 63;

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
    if (key !== "name" && key !== "peers") fail(`unknown key ${JSON.stringify(key)}`);
  }

  let name = defaultMachineName(hostname);
  if (doc.name !== undefined) {
    if (typeof doc.name !== "string" || doc.name.trim() === "") fail(`"name" must be a non-empty string`);
    name = (doc.name as string).trim();
    if (name.length > MAX_MACHINE_NAME) fail(`"name" is longer than ${MAX_MACHINE_NAME} characters`);
  }

  // Only absent means none: a `null` is a file that said something, and
  // reading it as "no peers" is the silent standalone start this refuses.
  const rawPeers = doc.peers === undefined ? [] : doc.peers;
  if (!Array.isArray(rawPeers)) fail(`"peers" must be an array`);
  const peers: Peer[] = [];
  // Case-folded, so `Studio` and `studio` cannot both be configured and then
  // be told apart only by a capital letter in the sidebar.
  const seen = new Set<string>([name.toLowerCase()]);
  (rawPeers as unknown[]).forEach((entry, i) => {
    const where = `peer ${i + 1}`;
    if (!isObject(entry)) fail(`${where} must be an object with "name" and "url"`);
    const peer = entry as Record<string, unknown>;
    for (const key of Object.keys(peer)) {
      if (key !== "name" && key !== "url") fail(`${where} has unknown key ${JSON.stringify(key)}`);
    }
    if (typeof peer.name !== "string" || !PEER_NAME.test(peer.name)) {
      fail(`${where} needs a "name" of letters, digits, ".", "_" or "-"`);
    }
    // A path segment of its own in `/api/m/<name>/`, so a dot-segment would be
    // folded away by every URL parser on the way: `/api/m/../tasks/x` is this
    // machine's `/api/tasks/x`, and a peer named so would have its requests
    // land here.
    if (peer.name === "." || peer.name === "..") {
      fail(`peer ${JSON.stringify(peer.name)}: a name cannot be "." or ".."`);
    }
    const peerName = peer.name as string;
    if (peerName.length > MAX_MACHINE_NAME) {
      fail(`peer ${JSON.stringify(peerName)}: name is longer than ${MAX_MACHINE_NAME} characters`);
    }
    if (peerName.toLowerCase() === name.toLowerCase()) {
      fail(`peer ${JSON.stringify(peerName)} has this machine's own name`);
    }
    if (seen.has(peerName.toLowerCase())) fail(`peer ${JSON.stringify(peerName)} is listed twice`);
    seen.add(peerName.toLowerCase());
    const url = peerOrigin(peer.url);
    if (!url) {
      fail(
        `peer ${JSON.stringify(peerName)}: "url" must be an http(s) origin such as http://100.64.0.7:4000`,
      );
    }
    peers.push({ name: peerName, url: url! });
  });
  return { name, peers };
}

/** The origin a configured URL stands for, or undefined when it is anything
 * more than one. A path would be silently dropped by the proxy, which builds
 * every request from `/api/` up, so one is refused rather than ignored. */
function peerOrigin(value: unknown): string | undefined {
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
