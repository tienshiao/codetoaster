import { serve } from "bun";
import index from "./frontend/index.html";
import { taskManager } from "./lib/tasks/manager";
import { Harvester } from "./lib/tasks/harvester";
import type { WebSocketData } from "./lib/xtmux/types";
import { handleClientMessage } from "./lib/xtmux/client-messages";
import { terminalSocketCompression } from "./lib/xtmux/socket";
import { compressRoute, compressRoutes } from "./api/compress";
import { spaRoutes } from "./api/spa";
import { removePidFile } from "./cli/daemon";
import { formatDuration } from "./cli/duration";
import { taskRoutes } from "./api/tasks";
import { subagentRoutes } from "./api/subagents";
import { uploadRoutes } from "./api/uploads";
import { uploadsDir } from "./lib/uploads";
import { profileRoutes } from "./api/profiles";
import { hookRoutes } from "./api/hooks";
import { diffRoutes } from "./api/diff";
import { directoryRoutes } from "./api/directories";
import { fileRoutes } from "./api/files";
import { backlogRoutes } from "./api/backlog";
import { gitRoutes } from "./api/git";
import { worktreeRoutes } from "./api/worktrees";
import { highlightRoutes } from "./api/highlight";
import { symbolRoutes } from "./api/symbols";
import { diagnosticsRoutes } from "./api/diagnostics";
import { MemorySampler } from "./lib/diagnostics";
import { LoadSampler, wireLoadSampler } from "./lib/system-load";
import { DiskSampler } from "./lib/disk-space";
import { routeError } from "./lib/disk-full";
import { expandTilde } from "./lib/tilde";
import { dirname } from "node:path";
import { watchPool } from "./lib/tasks/watch-pool";
import { cacheStats as highlightCacheStats } from "./lib/highlight/cache";
import { startSymbolSweep, symbolStoreStats } from "./lib/symbols/store";
import { getDatabase, initDatabase } from "./lib/db";
import { loadProfiles, profilesPath } from "./lib/agent/profiles";
import { LiveFederation, loadFederation, peersPath, wireMachinesBroadcast } from "./lib/federation/peers";
import { TailscaleDiscovery, restoreFoundPeers } from "./lib/federation/discovery";
import { dbDiscoveredPeerStore } from "./lib/federation/discovered-store";
import { terminalTunnelFor } from "./lib/federation/tunnel";
import { federationProxyRoutes, machinesRoutes } from "./api/federation";
import {
  configureOriginGuard,
  crossOriginRefusal,
  guardApiRoutes,
  guardRoute,
  isSameOriginRequest,
} from "./api/origin";

let clientIdCounter = 0;
const startTime = Date.now();
const spaPath = `/${crypto.randomUUID()}`;

function generateClientId(): string {
  return `client-${++clientIdCounter}-${Date.now()}`;
}

/** Where a daemon bound to `hostname` can actually be reached.
 *
 * A wildcard is an instruction to listen everywhere, not an address to connect
 * to, so it resolves to loopback. A concrete bind is reachable at exactly the
 * name the user gave and *only* there — which is the whole reason this exists:
 * `--host 192.168.1.20` makes `http://localhost:<port>` refuse the connection,
 * and anything that assumed loopback (the CLI, the hook reporter) would call a
 * healthy daemon dead. */
export function reachableOrigin(hostname: string | undefined, port: number): string {
  const wildcard = !hostname || hostname === "0.0.0.0" || hostname === "::";
  const host = wildcard ? "localhost" : hostname;
  const bracketed = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${bracketed}:${port}`;
}

/** A harvester window as a line of log. `0` is not a duration a reader should
 * have to interpret — it is the tier being switched off — so it is said that
 * way rather than printed as a number. */
function describeWindow(ms: number): string {
  return ms <= 0 ? "disabled" : formatDuration(ms);
}

export interface ServerOptions {
  port?: number;
  dbPath?: string;
  /** What to bind. Loopback by default: the daemon spawns agents in the user's
   * repositories with no authentication in front of it, so being reachable
   * from the network is something to opt into, not out of. */
  hostname?: string;
  /** Host names the UI may be reached by, beyond the ones that cannot be
   * repointed. Needed when the bind is a wildcard and the user browses to a
   * name: `--host 0.0.0.0` says "be reachable", not which name to expect. */
  allowedHosts?: string[];
  /** How long a task may sit idle before it is harvested, and how long a
   * suspended task keeps its checkout (§5.5, §5.6). `undefined` leaves the
   * harvester on its own defaults; `0` turns that tier off.
   *
   * Per daemon rather than per project, because both guards are about this
   * machine — its memory and its disk — rather than about any one repository.
   * A laptop with 16GB and a build server with 256 want different numbers for
   * the same set of projects. */
  harvestAfterMs?: number;
  evictAfterMs?: number;
  /** How long an attachment nobody's prompt names is kept (§5.5, TASK-94).
   * Per daemon for the same reason as the two above: it is a question about
   * this machine's disk. */
  uploadsAfterMs?: number;
  /** How long a symbol index nobody asks for is kept in memory (TASK-142).
   * `0` keeps it until the count cap or its directory going pushes it out. */
  symbolsAfterMs?: number;
  /** Where to read federation's peers from (TASK-159.1), in place of
   * `~/.codetoaster/peers.json`. A path rather than the parsed config so it
   * survives the respawn under `start` like every other option here. */
  peersPath?: string;
}

export function startServer(options?: ServerOptions) {
  const PORT = options?.port ?? parseInt(process.env.PORT || "4000", 10);
  const HOSTNAME = options?.hostname ?? "127.0.0.1";

  // Initialize database
  const dbPath = options?.dbPath ?? `${process.env.HOME ?? "."}/.codetoaster/data.db`;
  initDatabase(dbPath);
  // Resolved once, beside the database, and handed to everything that writes
  // to it or collects from it: the staging root is scoped to the database
  // because the collector judges a directory by this database's prompts, and a
  // second daemon on another `--db` over the same root would take the first
  // one's attachments (lib/uploads.ts).
  const uploadsRoot = uploadsDir(dbPath);
  // Before anything can create a task, and before `loadProjects` for no reason
  // beyond that. A throw here travels out of `startServer` and fails the
  // daemon's start naming the file and the profile — which is the point: a
  // malformed profiles.json is a typo in a file the user just edited, and
  // saying so now beats a 500 on their first task, or a task quietly running
  // claude when it was told to run something else (TASK-89).
  const profiles = loadProfiles();
  taskManager.setProfiles(profiles);
  if (profiles.userDefined.length > 0) {
    const n = profiles.userDefined.length;
    console.log(`Loaded ${n} agent profile${n === 1 ? "" : "s"} from ${profilesPath()}`);
  }
  // Beside the profiles and for the same reason: a peers.json that does not
  // parse fails the start, naming the file, rather than leaving a machine
  // missing from the sidebar with nothing to say why.
  //
  // The requested port is what an entry for this machine in a shared file
  // names (TASK-159.5). `--port 0` has none yet, and then only the entry's
  // name can say it is this machine.
  const federationPath = options?.peersPath ?? peersPath();
  const federation = new LiveFederation(
    loadFederation(federationPath, undefined, options?.peersPath !== undefined, { port: PORT }),
  );
  wireMachinesBroadcast(federation, taskManager);
  if (federation.peers.length > 0 || federation.tailscale) {
    const n = federation.peers.length;
    const listed =
      n > 0
        ? ` with ${n} peer${n === 1 ? "" : "s"} from ${federationPath}: ` +
          federation.peers.map((p) => `${p.name} (${p.url})`).join(", ")
        : ` from ${federationPath}`;
    console.log(
      `Federating as "${federation.name}"${listed}` +
        (federation.tailscale ? `; discovering ${n > 0 ? "more " : ""}peers on Tailscale` : ""),
    );
  }
  // The peers discovery found before this restart, back in the list before
  // anything is served (TASK-159.5): a browser reconnecting now takes the list
  // as complete, and would drop its tabs on any machine missing from it until
  // the first sweep re-found it — or for good, if it is asleep. After the line
  // above, which is about the file. With discovery off the rows are left alone,
  // neither listed nor deleted, for when it is turned back on.
  const foundPeers = federation.tailscale ? dbDiscoveredPeerStore(getDatabase()) : undefined;
  if (foundPeers) {
    const restored = restoreFoundPeers(federation, foundPeers);
    if (restored.length > 0) {
      console.log(
        `Listing ${restored.length} peer${restored.length === 1 ? "" : "s"} found on Tailscale before: ` +
          restored.map((p) => `${p.name} (${p.url})`).join(", "),
      );
    }
  }
  // Started once the daemon is listening, below.
  let discovery: TailscaleDiscovery | undefined;
  taskManager.loadProjects();
  // Every `live` row is a lie at boot: the PTYs died with the previous daemon
  // (§5.5). Suspending them is the whole of what a restart needs.
  const suspended = taskManager.reconcileOnBoot();
  if (suspended > 0) {
    console.log(`Suspended ${suspended} task${suspended === 1 ? "" : "s"} left live by the previous run`);
  }
  // §5.6's retention sweep, and the only thing that ever expires a WIP ref.
  // Once at boot rather than on the harvester's tick: the window is thirty
  // days, so a daemon that stays up for one has nothing to find, and a sweep
  // that walks archived rows on a thirty-second timer would be pure noise.
  // Fired rather than awaited — it runs git against every archived task's
  // repository, and the daemon must be answering requests long before that
  // finishes — and it never rejects.
  void taskManager.expireArchivedWip().then((expired) => {
    if (expired > 0) {
      console.log(`Expired ${expired} archived snapshot${expired === 1 ? "" : "s"} past retention`);
    }
  });
  // §5.6's two-way reconciliation (TASK-32): the checkouts on disk against the
  // rows that claim them. Fired rather than awaited for the same reason as the
  // sweep above — it runs git once per repository — and it never rejects.
  //
  // What it removes is logged because it is the one thing here that deletes
  // something the user did not ask it to. A clean checkout with no task holds
  // nothing, which is why removing it is safe; the log is what makes it
  // accountable rather than silent.
  void taskManager.reconcileWorktreesOnBoot().then(({ removed, unclaimed }) => {
    for (const dir of removed) console.log(`Removed orphaned worktree ${dir}`);
    if (unclaimed.length > 0) {
      console.log(
        `Left ${unclaimed.length} unclaimed worktree${unclaimed.length === 1 ? "" : "s"} in place`,
      );
    }
  });
  // After the reconciliation, so the first tick walks what is actually running
  // rather than the rows the previous daemon left behind — every one of which
  // is live, idle-looking and long past any timeout. On its own defaults of
  // thirty minutes and seven days twice over (§5.5, §5.6) unless the daemon was told
  // otherwise, which it can be now that a suspended task shows in the sidebar
  // and comes back on a click.
  const harvester = new Harvester(taskManager, {
    harvestAfterMs: options?.harvestAfterMs,
    evictAfterMs: options?.evictAfterMs,
    uploadsAfterMs: options?.uploadsAfterMs,
    uploadsRoot,
  });
  // Logged only when something was overridden, and every value together: what a
  // user checking their launchd unit needs is confirmation that the daemon read
  // what they wrote, and the other tiers' numbers are the context that makes it
  // legible. Silent on the defaults, because they are documented.
  if (
    options?.harvestAfterMs !== undefined ||
    options?.evictAfterMs !== undefined ||
    options?.uploadsAfterMs !== undefined
  ) {
    console.log(
      `Harvest after ${describeWindow(harvester.harvestAfter)}, ` +
        `evict after ${describeWindow(harvester.evictAfter)}, ` +
        `drop unused attachments after ${describeWindow(harvester.uploadsAfter)}`,
    );
  }
  harvester.start();

  // Once a minute for the life of the daemon (TASK-134): cheap — a syscall and
  // `process.memoryUsage()` — and what leaves a "passed 4 GB at …" line in the
  // log for the next time the footprint runs away.
  const memorySampler = new MemorySampler();
  memorySampler.start(60_000);

  // Machine-wide load for the side rail (TASK-149): one sampler whatever the
  // number of clients, from boot so a page load is handed history, and each
  // tick serialized once and pushed down the socket every client already has.
  // Memory rides along from the platform's reader, and free space is read for
  // every volume holding the data directory or a project (TASK-157), the list
  // taken afresh each tick so a project added or removed is followed. Read in
  // the background (a hung mount must not stall the daemon), and primed now
  // so the first tick has something to say.
  const dataDir = dirname(dbPath);
  const diskSampler = new DiskSampler(() => [
    { path: dataDir, label: "CodeToaster data" },
    ...taskManager.getProjects().map((p) => ({ path: expandTilde(p.initialPath), label: p.name })),
  ]);
  diskSampler.read();
  const loadSampler = new LoadSampler({ disk: () => diskSampler.read() });
  const loadSocket = wireLoadSampler(loadSampler, taskManager);
  loadSampler.start();

  const stopSymbolSweep = startSymbolSweep({ idleMs: options?.symbolsAfterMs });
  if (options?.symbolsAfterMs !== undefined) {
    console.log(`Drop unused symbol indexes after ${describeWindow(options.symbolsAfterMs)}`);
  }

  // Read lazily, not computed here: `--port 0` means the real port does not
  // exist until `serve()` has returned.
  const selfOrigin = (): string => reachableOrigin(HOSTNAME, server.port ?? PORT);
  // One condition for both: Bun's dev server (HMR) and the bundle rewrite are
  // mutually exclusive, since dev assets live under `/_bun/` and rehash on
  // every edit.
  const production = process.env.NODE_ENV === "production";

  const server = serve<WebSocketData>({
    port: PORT,
    hostname: HOSTNAME,
    routes: {
      // The hidden HTML import, the catch-all serving its page, and in
      // production the compressed JS and CSS bundles (TASK-150).
      ...spaRoutes({ index, spaPath, selfOrigin, production }),

      "/api/tasks/:id/preview": compressRoute(guardRoute({
        GET(req: Request & { params: { id: string } }) {
          const session = taskManager.primaryPty(req.params.id);
          if (!session) {
            return new Response("Task has no live terminal", { status: 404 });
          }
          const url = new URL(req.url);
          const themeParam = url.searchParams.get("theme");
          let theme: Record<string, string> | undefined;
          try { theme = themeParam ? JSON.parse(themeParam) : undefined; } catch {};
          return new Response(session.getPreviewHTML(theme), {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        },
      })),

      // Guarded as one table, so a route added to any of them is guarded by
      // construction rather than by someone remembering (TASK-42). Compressed
      // the same way and for the same reason (TASK-147), outside the guard so
      // the origin check still runs first.
      ...compressRoutes(guardApiRoutes({
        ...taskRoutes,
        ...subagentRoutes,
        ...uploadRoutes(uploadsRoot),
        ...profileRoutes,
        ...hookRoutes,
        ...diffRoutes,
        ...fileRoutes,
        ...directoryRoutes,
        ...backlogRoutes,
        ...gitRoutes,
        ...worktreeRoutes,
        ...highlightRoutes,
        ...symbolRoutes,
        ...machinesRoutes(federation),
        ...diagnosticsRoutes({
          sampler: memorySampler,
          startedAt: startTime,
          counts: () => {
            const watch = watchPool.stats();
            const highlight = highlightCacheStats();
            const symbols = symbolStoreStats();
            return {
              ...taskManager.diagnosticCounts(),
              watchStreams: watch.streams,
              watchSubscriptions: watch.subscriptions,
              highlightCacheEntries: highlight.entries,
              highlightCacheChars: highlight.chars,
              symbolIndexes: symbols.indexes,
              symbolCommitIndexes: symbols.commitIndexes,
              symbolIndexFiles: symbols.files,
              symbolIndexEntries: symbols.entries,
            };
          },
        }),
      })),

      // Guarded, because the proxy drops the browser's Origin before the peer
      // sees it and that is only safe once this daemon has judged it. Not
      // compressed: a peer's body is already encoded for this browser, or plain
      // because it asked for plain, and compressing would buffer a stream.
      ...guardApiRoutes(federationProxyRoutes(federation)),

      "/api/ping": guardRoute({
        GET() {
          const version = typeof __VERSION__ !== "undefined" ? __VERSION__ : "dev";
          const gitHash = typeof __GIT_HASH__ !== "undefined" ? __GIT_HASH__ : "";
          return Response.json({
            status: "ok",
            version: version + (gitHash ? ` (${gitHash})` : ""),
            pid: process.pid,
            uptime: Math.floor((Date.now() - startTime) / 1000),
            sessions: taskManager.listTasks().length,
          });
        },
      }),

      "/api/connections": compressRoute(guardRoute({
        GET() {
          return Response.json(taskManager.getConnections());
        },
      })),

      "/api/shutdown": guardRoute({
        POST() {
          // Before the wait, not inside it: the exit is 100ms away so that this
          // response can be written, and a tick that starts in that window
          // would be halfway through snapshotting a task when the process goes.
          //
          // Disarming the interval says nothing about the tick already walking
          // the tasks, though, and that one is the hazard: it awaits a snapshot,
          // which writes `scrollback.tmp` and renames it over the real file, so
          // an exit landing between the two leaves the staging file behind for
          // as long as the task exists. So the drain is awaited, and the 100ms
          // runs alongside it rather than after it.
          const drained = harvester.stop();
          taskManager.stopWatchers();
          memorySampler.stop();
          loadSampler.stop();
          discovery?.stop();
          stopSymbolSweep();
          setTimeout(() => {
            // `finally`, so a tick that somehow rejected still lets the daemon
            // go: the pid file has to come off whatever the sweep did.
            void drained.finally(() => {
              // The bound port, not the requested one: `--port 0` resolves late,
              // and `cmdForeground` writes the pid file under what the listener
              // actually got. Removing `daemon-0.json` would leave the real one
              // behind, so the next `codetoaster start` sees a pid file for a
              // daemon that has just exited.
              removePidFile(server.port ?? PORT);
              process.exit(0);
            });
          }, 100);
          return Response.json({ status: "shutting down" });
        },
      }),
    },

    websocket: {
      // Negotiated with any client that offers it; frames are compressed only
      // because every send asks to be (lib/xtmux/socket.ts).
      perMessageDeflate: terminalSocketCompression,

      // A tunnel socket belongs to a peer (TASK-159.3): its frames go there
      // untouched, and it is never registered here, so it gets none of this
      // daemon's tasks, terminals or load feed.
      open(ws) {
        if (ws.data.tunnel) return ws.data.tunnel.open(ws);
        taskManager.registerClient(ws.data.clientId, ws);
        loadSocket.onOpen(ws);
      },

      message(ws, message) {
        if (ws.data.tunnel) return ws.data.tunnel.fromBrowser(message);
        handleClientMessage(taskManager, ws, message);
      },

      close(ws) {
        if (ws.data.tunnel) return ws.data.tunnel.browserClosed();
        // Unregister first: detaching now broadcasts the shrunken viewer count
        // for every task this client held, and the client it is about is the
        // one whose socket has just gone.
        taskManager.unregisterClient(ws.data.clientId);
        taskManager.detachClient(ws.data.clientId);
      },
    },

    fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === "/terminal") {
        // The same check the API gets. Without it the socket is a way round
        // the guard rather than a thing behind it: it takes `attach` and
        // `input` for any terminal, and `kill` for any task.
        if (!isSameOriginRequest(req)) return crossOriginRefusal();
        // `?machine=<peer>` asks for that peer's socket through this one.
        const tunnel = terminalTunnelFor(url, federation);
        if (tunnel instanceof Response) return tunnel;
        const upgraded = server.upgrade(req, {
          data: { clientId: generateClientId(), tunnel },
        });
        if (upgraded) return;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      return new Response("Not found", { status: 404 });
    },

    // A route whose write hit a full disk answers 507 (TASK-158).
    error: routeError,

    development: !production && {
      hmr: true,
      console: true,
    },
  });

  // Taken from the listener rather than from the requested port, and set the
  // moment it exists: `--port 0` asks the OS to pick one, and an agent told to
  // report to port 0 has nowhere to send its hooks (§4.2). Still before any
  // task can be created — nothing can reach the create route until serve()
  // has returned.
  taskManager.setPort(server.port ?? PORT, selfOrigin());
  // The guard needs to know what we actually answer to before it can tell a
  // Host header naming this daemon from one naming somewhere an attacker
  // controls. Same reason as the line above for doing it here: `--port 0`
  // means the port is not knowable until now.
  configureOriginGuard({
    port: server.port ?? PORT,
    hostname: HOSTNAME,
    allowedHosts: options?.allowedHosts,
  });

  // Tailscale discovery (TASK-159.5), once the daemon is listening: its first
  // sweep runs a CLI and pings the tailnet, which the start must not wait on,
  // and the other daemons' port defaults to this one's, which `--port 0` only
  // knows now.
  if (federation.tailscale) {
    discovery = new TailscaleDiscovery(federation, {
      port: federation.tailscale.port ?? server.port ?? PORT,
      store: foundPeers,
    });
    discovery.start();
  }

  return server;
}
