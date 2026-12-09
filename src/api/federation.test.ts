import { test, expect, describe, afterEach, beforeEach } from "bun:test";
import { connect } from "node:net";
import type { Server } from "bun";
import { compressRoute, compressRoutes } from "./compress";
import { federationProxyRoutes, machinesRoutes } from "./federation";
import { guardApiRoutes, resetOriginGuard } from "./origin";
import { LiveFederation, type FederationConfig } from "../lib/federation/peers";
import { waitFor } from "../../test/wait";

// The hub's HTTP half against a real Bun.serve mounting the routes the way
// server.ts does — machines inside the compressed, guarded table, the proxy
// guarded but not compressed — and a stub peer that is a Bun.serve of its own.
// The stub rather than a second CodeToaster because the task manager and the
// origin guard are module singletons; `federation.e2e.test.ts` runs the real
// daemon.

let hub: Server<unknown> | undefined;
let peer: Server<unknown> | undefined;
let seen: { method: string; url: string; headers: Record<string, string>; body: string } | undefined;

beforeEach(() => resetOriginGuard());
afterEach(() => {
  hub?.stop(true);
  peer?.stop(true);
  hub = peer = undefined;
  seen = undefined;
  resetOriginGuard();
});

function startPeer(): Server<unknown> {
  const record = async (req: Request) => {
    seen = {
      method: req.method,
      url: req.url,
      headers: Object.fromEntries(req.headers),
      body: req.method === "GET" || req.method === "HEAD" ? "" : await req.text(),
    };
  };
  peer = Bun.serve({
    port: 0,
    routes: {
      "/api/tasks": {
        async GET(req) {
          await record(req);
          return Response.json([{ id: "t1" }], { headers: { "x-peer": "yes" } });
        },
        async POST(req) {
          await record(req);
          return Response.json({ created: JSON.parse(seen!.body) }, { status: 201 });
        },
      },
      "/api/conflict": async (req) => {
        await record(req);
        return Response.json({ error: "stale" }, { status: 409 });
      },
      "/api/full": () => Response.json({ error: "disk full" }, { status: 507 }),
      // The peer's real routes go through compressRoutes; so does this one.
      "/api/big": compressRoute({
        GET: () => Response.json({ lines: Array.from({ length: 500 }, (_, i) => `line ${i} of a long file`) }),
      }),
      "/api/echo-bytes": async (req) => {
        const body = new Uint8Array(await req.arrayBuffer());
        return Response.json({ length: body.byteLength, last: body[body.byteLength - 1] });
      },
      "/api/redirect": () => new Response(null, { status: 302, headers: { location: "/elsewhere" } }),
    },
    fetch: (req) => Response.json({ error: `peer has no ${new URL(req.url).pathname}` }, { status: 404 }),
  });
  return peer;
}

function startHub(config: FederationConfig): string {
  hub = Bun.serve({
    port: 0,
    routes: {
      ...compressRoutes(guardApiRoutes({ ...machinesRoutes(config) })),
      ...guardApiRoutes(federationProxyRoutes(config)),
    },
    fetch: () => new Response("hub fallthrough", { status: 404 }),
  });
  return `http://127.0.0.1:${hub.port}`;
}

function federation(peerUrl: string): FederationConfig {
  return { name: "laptop", peers: [{ name: "studio", url: peerUrl }] };
}

/** One request over a raw socket, because `fetch` normalizes dot-segments
 * away before they are ever sent — a traversal test written with it would
 * pass whatever the proxy did. */
function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const sock = connect(port, "127.0.0.1");
    let out = "";
    sock.on("data", (d) => (out += d));
    sock.on("error", reject);
    sock.on("end", () => {
      const [head, ...rest] = out.split("\r\n\r\n");
      resolve({ status: Number(head!.split(" ")[1]), body: rest.join("\r\n\r\n") });
    });
    sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
  });
}

describe("GET /api/machines", () => {
  test("names this machine and its peers, and not their addresses", async () => {
    const base = startHub({
      name: "laptop",
      peers: [
        { name: "studio", url: "http://100.64.0.7:4000" },
        { name: "build", url: "https://build.example.ts.net" },
      ],
    });
    const res = await fetch(`${base}/api/machines`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ self: "laptop", peers: [{ name: "studio" }, { name: "build" }] });
    expect(text).not.toContain("100.64.0.7");
  });

  test("with federation off, there is only this machine", async () => {
    const base = startHub({ name: "laptop", peers: [] });
    expect(await (await fetch(`${base}/api/machines`)).json()).toEqual({ self: "laptop", peers: [] });
  });

  test("is behind the origin guard", async () => {
    const base = startHub({ name: "laptop", peers: [] });
    const res = await fetch(`${base}/api/machines`, { headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });

  test("answers the list as it is now, with a peer discovery added after the start", async () => {
    const live = new LiveFederation({ name: "laptop", peers: [{ name: "studio", url: "http://100.64.0.7:4000" }] });
    const base = startHub(live);
    expect(await (await fetch(`${base}/api/machines`)).json()).toEqual({ self: "laptop", peers: [{ name: "studio" }] });
    live.merge([{ name: "air", url: "http://100.64.0.8:4000" }]);
    expect(await (await fetch(`${base}/api/machines`)).json()).toEqual({
      self: "laptop",
      peers: [{ name: "studio" }, { name: "air" }],
    });
  });
});

describe("/api/m/:machine/*", () => {
  test("forwards a GET with its query to the peer's /api, and passes the answer back", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const res = await fetch(`${base}/api/m/studio/tasks?archived=1&q=a%20b`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-peer")).toBe("yes");
    expect(await res.json()).toEqual([{ id: "t1" }]);
    expect(seen!.method).toBe("GET");
    expect(seen!.url).toBe(`http://127.0.0.1:${p.port}/api/tasks?archived=1&q=a%20b`);
    // Host is the peer's own, which is what its origin guard checks.
    expect(seen!.headers.host).toBe(`127.0.0.1:${p.port}`);
  });

  test("forwards a POST body", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const res = await fetch(`${base}/api/m/studio/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "fix it" }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ created: { title: "fix it" } });
    expect(seen!.headers["content-type"]).toBe("application/json");
  });

  test("a large binary body arrives intact", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const body = new Uint8Array(3 * 1024 * 1024).fill(7);
    body[body.length - 1] = 42;
    const res = await fetch(`${base}/api/m/studio/echo-bytes`, { method: "PUT", body });
    expect(await res.json()).toEqual({ length: body.length, last: 42 });
  });

  test("a request body reaches the peer as it is sent, not once it is whole", async () => {
    const chunks: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    peer = Bun.serve({
      port: 0,
      routes: {
        "/api/upload": {
          async POST(req) {
            const decoder = new TextDecoder();
            for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
              chunks.push(decoder.decode(chunk));
            }
            return Response.json({ got: chunks.join("") });
          },
        },
      },
    });
    const base = startHub(federation(`http://127.0.0.1:${peer.port}`));
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode("first;"));
        // Held until the peer has the first chunk: a hub that buffered the
        // whole body would never forward it, and this would time out.
        await gate;
        controller.enqueue(encoder.encode("second"));
        controller.close();
      },
    });
    const pending = fetch(`${base}/api/m/studio/upload`, { method: "POST", body, duplex: "half" } as RequestInit);
    expect(await waitFor(() => chunks.join("").includes("first;"))).toBe(true);
    release();
    const res = await pending;
    expect(await res.json()).toEqual({ got: "first;second" });
  });

  test("a response body reaches the caller as the peer writes it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const big = new Uint8Array(4 * 1024 * 1024).fill(97);
    peer = Bun.serve({
      port: 0,
      routes: {
        "/api/stream": () =>
          new Response(
            new ReadableStream<Uint8Array>({
              async start(controller) {
                controller.enqueue(new TextEncoder().encode("head;"));
                await gate;
                controller.enqueue(big);
                controller.close();
              },
            }),
            { headers: { "content-type": "application/octet-stream" } },
          ),
      },
    });
    const base = startHub(federation(`http://127.0.0.1:${peer.port}`));
    const res = await fetch(`${base}/api/m/studio/stream`);
    const reader = res.body!.getReader();
    // The first chunk arrives while the peer is still holding the rest.
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("head;");
    release();
    let total = first.value!.byteLength;
    for (let next = await reader.read(); !next.done; next = await reader.read()) total += next.value.byteLength;
    expect(total).toBe("head;".length + big.byteLength);
  });

  test("passes the peer's error statuses through untouched", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const conflict = await fetch(`${base}/api/m/studio/conflict`, { method: "DELETE" });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "stale" });
    expect(seen!.method).toBe("DELETE");
    const full = await fetch(`${base}/api/m/studio/full`, { method: "PATCH", body: "{}" });
    expect(full.status).toBe(507);
    const missing = await fetch(`${base}/api/m/studio/nope`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "peer has no /api/nope" });
  });

  test("a peer's redirect reaches the caller rather than being followed", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const res = await fetch(`${base}/api/m/studio/redirect`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/elsewhere");
  });

  test("a compressed peer answer arrives encoded as the peer chose, and decodes", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    // Read without decoding, to see what was actually on the wire.
    const raw = await fetch(`${base}/api/m/studio/big`, {
      headers: { "accept-encoding": "gzip" },
      decompress: false,
    } as RequestInit);
    expect(raw.headers.get("content-encoding")).toBe("gzip");
    const encoded = new Uint8Array(await raw.arrayBuffer());
    expect(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(encoded))).lines).toHaveLength(500);

    // And as a browser would: decoded, and whole.
    const decoded = await fetch(`${base}/api/m/studio/big`, { headers: { "accept-encoding": "br, gzip" } });
    expect((await decoded.json()).lines[499]).toBe("line 499 of a long file");
  });

  test("a caller that asked for no coding gets none", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const raw = await fetch(`${base}/api/m/studio/big`, { decompress: false } as RequestInit);
    expect(raw.headers.get("content-encoding")).toBeNull();
    expect((await raw.json()).lines).toHaveLength(500);
  });

  test("the browser's origin, fetch metadata and cookies do not reach the peer", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    // Same-origin to the hub, so its guard passes and the peer-side absence
    // is the proxy's doing.
    const res = await fetch(`${base}/api/m/studio/tasks`, {
      headers: {
        origin: base,
        referer: `${base}/t/some-task`,
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
        cookie: "session=hub",
        "x-custom": "kept",
      },
    });
    expect(res.status).toBe(200);
    const headers = seen!.headers;
    expect(headers.origin).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(Object.keys(headers).filter((h) => h.startsWith("sec-fetch-"))).toEqual([]);
    expect(headers["x-custom"]).toBe("kept");
  });

  test("reaches a peer added while the hub runs, and follows it when it moves", async () => {
    const p = startPeer();
    const live = new LiveFederation({ name: "laptop", peers: [] });
    const base = startHub(live);
    expect((await fetch(`${base}/api/m/studio/tasks`)).status).toBe(404);
    live.merge([{ name: "studio", url: `http://127.0.0.1:${p.port}` }]);
    const res = await fetch(`${base}/api/m/studio/tasks`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: "t1" }]);
    // Moved to an address nothing answers at: the hub follows the list.
    const gone = Bun.serve({ port: 0, fetch: () => new Response() });
    const goneUrl = `http://127.0.0.1:${gone.port}`;
    gone.stop(true);
    live.merge([{ name: "studio", url: goneUrl }]);
    expect((await fetch(`${base}/api/m/studio/tasks`)).status).toBe(502);
  });

  test("an unknown machine is a 404", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const res = await fetch(`${base}/api/m/nowhere/tasks`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Unknown machine "nowhere"' });
    expect(seen).toBeUndefined();
  });

  test("a path that walks out of /api is refused", async () => {
    const p = startPeer();
    startHub(federation(`http://127.0.0.1:${p.port}`));
    const port = hub!.port!;
    for (const path of [
      // Normalized by Bun after the route matched, out of this peer's prefix.
      "/api/m/studio/../tasks",
      "/api/m/studio/%2e%2e/tasks",
      "/api/m/studio/a/%2E%2E/%2E%2E/%2E%2E/tasks",
      // Left alone by normalization, and only a dot-segment once decoded.
      "/api/m/studio/..%2f..%2fetc",
      "/api/m/studio/%2e%2e%5ctasks",
    ]) {
      const res = await rawGet(port, path);
      expect({ path, status: res.status }).toEqual({ path, status: 400 });
    }
    expect(seen).toBeUndefined();
  });

  test("a peer that is not there is a 502 naming it", async () => {
    // A port that was just listening and is not now.
    const gone = Bun.serve({ port: 0, fetch: () => new Response() });
    const url = `http://127.0.0.1:${gone.port}`;
    gone.stop(true);
    const base = startHub(federation(url));
    const res = await fetch(`${base}/api/m/studio/tasks`);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toStartWith('Machine "studio" is unreachable');
  });

  test("a cross-origin request is refused by the hub before anything is forwarded", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const viaOrigin = await fetch(`${base}/api/m/studio/tasks`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "text/plain" },
      body: "{}",
    });
    expect(viaOrigin.status).toBe(403);
    // An <img> on another page: no Origin, but fetch metadata says so.
    const viaImage = await fetch(`${base}/api/m/studio/tasks`, { headers: { "sec-fetch-site": "cross-site" } });
    expect(viaImage.status).toBe(403);
    expect(seen).toBeUndefined();
  });

  test("HEAD is forwarded and keeps the peer's headers", async () => {
    const p = startPeer();
    const base = startHub(federation(`http://127.0.0.1:${p.port}`));
    const res = await fetch(`${base}/api/m/studio/tasks`, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-peer")).toBe("yes");
    expect(seen!.method).toBe("HEAD");
  });
});
