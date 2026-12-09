// Federation's HTTP half (TASK-159.2): `/api/machines` says who is here, and
// `/api/m/<peer>/…` is a reverse proxy to that peer's own `/api/…`.
//
// The proxy is blind on purpose. It forwards method, path, query, headers and
// body, and passes back status, headers and body as the peer wrote them, so a
// peer runs unmodified code and a route added there works through the hub
// without the hub learning about it.

import { findPeer, type FederationConfig } from "../lib/federation/peers";

/** Hop-by-hop headers (RFC 9110 §7.6.1), which describe one connection and
 * must not be forwarded onto another. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Request headers that would make the peer refuse, or that describe the hub
 * rather than the caller.
 *
 * Origin and the `Sec-Fetch-*` family are the reason this list exists: the
 * peer's origin guard compares them to its own Host, and a browser's say
 * "the hub's page" — cross-site from where the peer stands — so forwarding them
 * gets every request refused. Dropped, the request reads to the peer like the
 * CLI's: no Origin, no fetch metadata, admitted. That is sound only because the
 * hub's own guard has already run on them; the proxy is mounted behind it.
 *
 * Host is the peer's, which `fetch` sets from the URL. Referer names a hub page,
 * and cookies are the hub's (the daemon sets none, but a browser may hold some
 * for the host from something else served there). Content-Length is left to
 * `fetch`, which streams the body and frames it itself. */
const DROPPED_REQUEST = new Set(["host", "origin", "referer", "cookie", "content-length"]);

function stripHopByHop(headers: Headers): void {
  // Anything the `Connection` header names is hop-by-hop for this one message.
  for (const token of (headers.get("connection") ?? "").split(",")) {
    const name = token.trim().toLowerCase();
    if (name) headers.delete(name);
  }
  for (const name of HOP_BY_HOP) headers.delete(name);
}

export function forwardedRequestHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  stripHopByHop(headers);
  for (const name of DROPPED_REQUEST) headers.delete(name);
  for (const name of [...headers.keys()]) {
    if (name.startsWith("sec-fetch-")) headers.delete(name);
  }
  return headers;
}

function forwardedResponseHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  stripHopByHop(headers);
  return headers;
}

function badPath(): Response {
  return Response.json({ error: "Path must stay under /api/" }, { status: 400 });
}

/** The peer URL a hub request stands for, or a refusal.
 *
 * Read off `req.url`, which Bun has already normalized — and normalized
 * *after* matching the route: `/api/m/studio/../../tasks` matches this route
 * with `machine` = `studio`, while `req.url` says `/api/tasks`. So the
 * normalized path has to still start with this peer's prefix, or a dot-segment
 * walked out of it. What normalization leaves alone (`..%2f`) is caught by
 * decoding each segment, and the built URL is checked last as the backstop. */
export function peerTarget(req: Request, peerName: string, peerUrl: string): URL | Response {
  const url = new URL(req.url);
  const prefix = `/api/m/${peerName}/`;
  if (!url.pathname.startsWith(prefix)) return badPath();
  const rest = url.pathname.slice(prefix.length);
  for (const segment of rest.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return Response.json({ error: "Malformed path" }, { status: 400 });
    }
    if (decoded.split(/[/\\]/).some((part) => part === ".." || part === ".")) return badPath();
  }
  const target = new URL(`/api/${rest}${url.search}`, peerUrl);
  if (target.origin !== peerUrl || !target.pathname.startsWith("/api/")) return badPath();
  return target;
}

type Fetch = (input: URL, init: RequestInit & { decompress?: boolean }) => Promise<Response>;

/** One handler for every method: the route is a tunnel, not an API. The peer
 * is looked up per request, so one discovery adds while the daemon runs is
 * reachable on the next. */
export function proxyHandler(config: FederationConfig, fetchImpl: Fetch = fetch as Fetch) {
  return async (req: Request & { params: { machine: string } }): Promise<Response> => {
    const peer = findPeer(config, req.params.machine);
    if (!peer) {
      return Response.json({ error: `Unknown machine ${JSON.stringify(req.params.machine)}` }, { status: 404 });
    }
    const target = peerTarget(req, peer.name, peer.url);
    if (target instanceof Response) return target;

    let res: Response;
    try {
      res = await fetchImpl(target, {
        method: req.method,
        headers: forwardedRequestHeaders(req.headers),
        // Streamed, so an upload is not held in the hub's memory on its way.
        body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        // Passed back as the peer wrote it. The browser's Accept-Encoding went
        // to the peer, so whatever coding it chose is one the browser can read,
        // and decoding here only to have the browser's answer re-encoded would
        // spend the hub's CPU on nothing. A caller that offered no coding gets
        // none: Bun adds no Accept-Encoding of its own with decompress off.
        decompress: false,
        // A 3xx is the peer's answer to the browser, not an instruction to us.
        redirect: "manual",
        // A browser that gives up cancels the upstream request with it.
        signal: req.signal,
        // Bun reads a streamed request body this way; the cast is because the
        // DOM's RequestInit does not know the field.
        ...({ duplex: "half" } as object),
      });
    } catch (e: unknown) {
      // Also where a browser that gave up lands (its signal aborted the
      // fetch); that 502 reaches nobody, so it needs no case of its own.
      const detail = e instanceof Error ? e.message : String(e);
      return Response.json(
        { error: `Machine ${JSON.stringify(peer.name)} is unreachable: ${detail}` },
        { status: 502 },
      );
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: forwardedResponseHeaders(res.headers),
    });
  };
}

const PROXIED_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;

/** The proxy route, for `guardApiRoutes` and *not* `compressRoutes`.
 *
 * Behind the guard because dropping Origin before forwarding is only safe once
 * this daemon has judged it. Outside compression because a peer's body is
 * either already encoded for this browser, or plain because the browser asked
 * for plain — and because `compressResponse` reads an eligible body whole
 * before sending it, which would turn a streamed answer into a buffered one. */
export function federationProxyRoutes(config: FederationConfig) {
  const handler = proxyHandler(config);
  const methods: Record<string, typeof handler> = {};
  for (const method of PROXIED_METHODS) methods[method] = handler;
  return { "/api/m/:machine/*": methods };
}

/** Who is here, by name. URLs stay on the server: the browser addresses a
 * peer only through this daemon, so it has no use for one.
 *
 * Built per request, because the list is not fixed: Tailscale discovery adds
 * to it while the daemon runs (TASK-159.5), and a browser told `machines`
 * comes back here to learn what changed. */
export function machinesRoutes(config: FederationConfig) {
  return {
    "/api/machines": {
      GET() {
        return Response.json({ self: config.name, peers: config.peers.map((peer) => ({ name: peer.name })) });
      },
    },
  };
}
