import type { Database } from "bun:sqlite";
import type { Peer } from "./peers";

/**
 * Where the peers Tailscale discovery found are kept across restarts
 * (TASK-159.5), so a daemon coming back up lists them before its first sweep
 * has had a chance to — and lists one that is asleep at the time at all.
 *
 * An interface, not the database itself, so discovery's own tests can hand in
 * a list and leave the process-wide database alone.
 */

/** A found peer, with what the tailnet said of its machine: a peer listed in
 * peers.json wins over a found one by being the same machine, which the file
 * may name by its MagicDNS name or any of its addresses, so telling the two
 * apart after a restart needs more than the URL. */
export interface FoundPeer extends Peer {
  /** Its MagicDNS name without the trailing dot, lower-cased. */
  dnsName: string;
  /** Every tailnet address it had when found, v6 included, lower-cased. */
  addresses: string[];
}

export interface DiscoveredPeerStore {
  /** Every peer kept, in no promised order. */
  load(): FoundPeer[];
  /** Keep this peer, replacing any kept under its name. */
  save(peer: FoundPeer): void;
  /** Drop the peer of this name, if one is kept. */
  forget(name: string): void;
}

interface Row {
  name: string;
  url: string;
  dns_name: string;
  addresses: string;
}

/** The store over the daemon's database (`discovered_peers`, migration 011).
 * `now` stamps `found_at`, which nothing reads yet; it is there for whoever
 * next wants to know how stale a row is. */
export function dbDiscoveredPeerStore(database: Database, now: () => number = Date.now): DiscoveredPeerStore {
  return {
    load() {
      const rows = database.query("SELECT name, url, dns_name, addresses FROM discovered_peers ORDER BY name").all() as Row[];
      return rows.map((row) => ({
        name: row.name,
        url: row.url,
        dnsName: row.dns_name,
        addresses: parseAddresses(row.addresses),
      }));
    },
    save(peer) {
      database.run(
        `INSERT INTO discovered_peers (name, url, dns_name, addresses, found_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET url = excluded.url, dns_name = excluded.dns_name,
           addresses = excluded.addresses, found_at = excluded.found_at`,
        [peer.name, peer.url, peer.dnsName, JSON.stringify(peer.addresses), now()],
      );
    },
    forget(name) {
      database.run("DELETE FROM discovered_peers WHERE name = ?", [name]);
    },
  };
}

/** A row's addresses, or none when the column holds something else: a row
 * edited by hand should cost only the address match, not the start. */
function parseAddresses(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((a): a is string => typeof a === "string") : [];
  } catch {
    return [];
  }
}
