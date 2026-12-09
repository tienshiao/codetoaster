import { test, expect, describe, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { LiveFederation, defaultMachineName, findPeer, loadFederation } from "./peers";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function file(contents: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-peers-"));
  dirs.push(dir);
  const p = path.join(dir, "peers.json");
  fs.writeFileSync(p, typeof contents === "string" ? contents : JSON.stringify(contents));
  return p;
}

describe("defaultMachineName", () => {
  test("drops the mDNS suffix macOS reports", () => {
    expect(defaultMachineName("studio.local")).toBe("studio");
    expect(defaultMachineName("Studio.LOCAL")).toBe("Studio");
    expect(defaultMachineName("build-box")).toBe("build-box");
  });
});

describe("loadFederation", () => {
  test("no file is federation off, named after the host", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-peers-"));
    dirs.push(dir);
    expect(loadFederation(path.join(dir, "peers.json"), "laptop.local")).toEqual({
      name: "laptop",
      peers: [],
    });
  });

  test("reads the name and the peers, keeping only each URL's origin", () => {
    const config = loadFederation(
      file({
        name: "laptop",
        peers: [
          { name: "studio", url: "http://100.64.0.7:4000/" },
          { name: "build_box.2", url: "https://build.example.ts.net" },
        ],
      }),
      "ignored",
    );
    expect(config).toEqual({
      name: "laptop",
      peers: [
        { name: "studio", url: "http://100.64.0.7:4000" },
        { name: "build_box.2", url: "https://build.example.ts.net" },
      ],
    });
    expect(findPeer(config, "studio")?.url).toBe("http://100.64.0.7:4000");
    expect(findPeer(config, "Studio")).toBeUndefined();
  });

  test("a file with only a name is federation off under that name", () => {
    expect(loadFederation(file({ name: "  desk  " }), "host")).toEqual({ name: "desk", peers: [] });
  });

  test("the name defaults to the host when the file does not give one", () => {
    expect(loadFederation(file({ peers: [] }), "mini.local").name).toBe("mini");
  });

  const refusals: Array<[string, unknown, RegExp]> = [
    ["unparseable JSON", "{ peers: ", /Could not parse peers in .*peers\.json/],
    ["an array", [], /must be an object/],
    ["an unknown key", { peer: [] }, /unknown key "peer"/],
    ["a non-string name", { name: 7 }, /"name" must be a non-empty string/],
    ["peers not an array", { peers: {} }, /"peers" must be an array/],
    ["peers null", { peers: null }, /"peers" must be an array/],
    ["a peer that is not an object", { peers: ["studio"] }, /peer 1 must be an object/],
    ["a peer with an unknown key", { peers: [{ name: "a", url: "http://a", host: "x" }] }, /unknown key "host"/],
    ["a peer with no name", { peers: [{ url: "http://a" }] }, /peer 1 needs a "name"/],
    ["a peer name with a slash", { peers: [{ name: "a/b", url: "http://a" }] }, /peer 1 needs a "name"/],
    ["a peer name with a space", { peers: [{ name: "a b", url: "http://a" }] }, /peer 1 needs a "name"/],
    ["an overlong peer name", { peers: [{ name: "a".repeat(64), url: "http://a" }] }, /longer than 63/],
    [
      "two peers of one name, whatever the case",
      { peers: [{ name: "studio", url: "http://a" }, { name: "Studio", url: "http://b" }] },
      /"Studio" is listed twice/,
    ],
    ["a URL that is not one", { peers: [{ name: "a", url: "studio:4000" }] }, /"url" must be an http\(s\) origin/],
    ["a ws URL", { peers: [{ name: "a", url: "ws://a:4000" }] }, /"url" must be an http\(s\) origin/],
    ["a URL with a path", { peers: [{ name: "a", url: "http://a:4000/api" }] }, /"url" must be/],
    ["a URL with a query", { peers: [{ name: "a", url: "http://a:4000/?x=1" }] }, /"url" must be/],
    ["a URL with credentials", { peers: [{ name: "a", url: "http://u:p@a:4000" }] }, /"url" must be/],
    ["a URL that is not a string", { peers: [{ name: "a", url: 4000 }] }, /"url" must be/],
    // `/api/m/../tasks` is this machine's `/api/tasks` once any URL parser
    // has folded the dot-segment, so such a peer's requests would land here.
    ["a peer named ..", { peers: [{ name: "..", url: "http://a:4000" }] }, /cannot be "\." or "\.\."/],
    ["a peer named .", { peers: [{ name: ".", url: "http://a:4000" }] }, /cannot be "\." or "\.\."/],
    ["tailscale as a string", { tailscale: "yes" }, /"tailscale" must be true or an object/],
    ["tailscale null", { tailscale: null }, /"tailscale" must be true or an object/],
    ["tailscale with an unknown key", { tailscale: { prot: 4000 } }, /"tailscale" has unknown key "prot"/],
    ["a tailscale port that is not a number", { tailscale: { port: "4000" } }, /"port" must be a whole number/],
    ["a tailscale port out of range", { tailscale: { port: 70000 } }, /"port" must be a whole number/],
    ["a fractional tailscale port", { tailscale: { port: 40.5 } }, /"port" must be a whole number/],
  ];
  for (const [what, contents, message] of refusals) {
    test(`refuses ${what}, naming the file`, () => {
      const p = file(contents);
      expect(() => loadFederation(p, "host")).toThrow(message);
      expect(() => loadFederation(p, "host")).toThrow(p);
    });
  }

  test("refuses a file it cannot read, rather than running without it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-peers-"));
    dirs.push(dir);
    // A directory where the file should be: EISDIR, not ENOENT.
    expect(() => loadFederation(dir, "host")).toThrow(`Could not read peers from ${dir}`);
  });

  test("a named path that is missing is refused; only the default may be absent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-peers-"));
    dirs.push(dir);
    const missing = path.join(dir, "peers.jsno");
    expect(() => loadFederation(missing, "host", true)).toThrow(`Could not read peers from ${missing}`);
    expect(loadFederation(missing, "host")).toEqual({ name: "host", peers: [] });
  });
});

// One file listing every machine, copied to each (TASK-159.5). The addresses
// are handed in, so what counts as "this machine" does not depend on the host
// running the test.
describe("a peers file shared by every machine", () => {
  const desk = { name: "desk", url: "http://100.64.0.1:4000" };
  const air = { name: "air", url: "http://100.64.0.2:4000" };
  const pro = { name: "pro", url: "http://100.64.0.3:4000" };
  const all = [desk, air, pro];
  const on = (address: string, port = 4000) => ({ port, addresses: ["127.0.0.1", "::1", address] });

  test("the entry named like this machine is skipped, whatever the case", () => {
    expect(loadFederation(file({ name: "AIR", peers: all }), "host", false, on("10.0.0.9"))).toEqual({
      name: "AIR",
      peers: [desk, pro],
    });
    // The host name is this machine's name when the file gives none.
    expect(loadFederation(file({ peers: all }), "air.local", false, {})).toEqual({
      name: "air",
      peers: [desk, pro],
    });
  });

  test("the entry at one of this machine's addresses and its port is skipped, and names it", () => {
    // No top-level name and a host name nobody listed: the address says which
    // entry is this machine, and that entry's name becomes this machine's.
    expect(loadFederation(file({ peers: all }), "MacBook-Pro-7.local", false, on("100.64.0.3"))).toEqual({
      name: "pro",
      peers: [desk, air],
    });
  });

  test("a file's own name wins over the name of the entry its address matched", () => {
    const config = loadFederation(file({ name: "pro", peers: all }), "x", false, on("100.64.0.3"));
    expect(config).toEqual({ name: "pro", peers: [desk, air] });
  });

  test("loopback counts as this machine's address", () => {
    const peers = [{ name: "self", url: "http://127.0.0.1:4000" }, desk];
    expect(loadFederation(file({ peers }), "x", false, on("10.0.0.9")).peers).toEqual([desk]);
    const v6 = [{ name: "self", url: "http://[::1]:4000" }, desk];
    expect(loadFederation(file({ peers: v6 }), "x", false, on("10.0.0.9")).peers).toEqual([desk]);
  });

  test("this machine's address at another port is another daemon, and stays a peer", () => {
    const peers = [{ name: "second", url: "http://127.0.0.1:4001" }];
    expect(loadFederation(file({ peers }), "x", false, on("10.0.0.9")).peers).toEqual(peers);
  });

  test("a URL with no port is at its scheme's default", () => {
    const peers = [{ name: "front", url: "http://100.64.0.1" }];
    expect(loadFederation(file({ peers }), "x", false, on("100.64.0.1", 80))).toEqual({ name: "front", peers: [] });
    expect(loadFederation(file({ peers }), "x", false, on("100.64.0.1", 4000)).peers).toEqual(peers);
  });

  test("a host name is never matched by address, only by name", () => {
    const peers = [{ name: "box", url: "http://localhost:4000" }];
    expect(loadFederation(file({ peers }), "x", false, on("10.0.0.9")).peers).toEqual(peers);
  });

  test("with no port (or port 0) matching by address is off", () => {
    const peers = [{ name: "self", url: "http://127.0.0.1:4000" }];
    expect(loadFederation(file({ peers }), "x", false, { addresses: ["127.0.0.1"] }).peers).toEqual(peers);
    expect(loadFederation(file({ peers }), "x", false, { port: 0, addresses: ["127.0.0.1"] }).peers).toEqual(peers);
  });

  test("every entry is checked before this machine's is set aside", () => {
    // A typo in the entry that is skipped still fails the start, so a shared
    // file fails the same way on every machine.
    const p = file({ name: "desk", peers: [{ name: "desk", url: "desk:4000" }] });
    expect(() => loadFederation(p, "x")).toThrow(/peer "desk": "url" must be/);
  });

  const refusals: Array<[string, unknown, string, RegExp]> = [
    [
      "two entries at this machine's address and port",
      { peers: [{ name: "a", url: "http://127.0.0.1:4000" }, { name: "b", url: "http://100.64.0.3:4000" }] },
      "100.64.0.3",
      /peer "a" \(http:\/\/127\.0\.0\.1:4000\) and peer "b" .* only one entry can be this machine/,
    ],
    [
      "one entry by name and another by address",
      { name: "desk", peers: [{ name: "desk", url: "http://100.64.0.1:4000" }, { name: "pro", url: "http://100.64.0.3:4000" }] },
      "100.64.0.3",
      /peer "desk" .* and peer "pro" .* are both this machine \("desk"\)/,
    ],
  ];
  for (const [what, contents, address, message] of refusals) {
    test(`refuses ${what}, naming the file`, () => {
      const p = file(contents);
      expect(() => loadFederation(p, "host", false, on(address))).toThrow(message);
      expect(() => loadFederation(p, "host", false, on(address))).toThrow(p);
    });
  }
});

describe("the tailscale option", () => {
  test("true turns discovery on at this daemon's port", () => {
    expect(loadFederation(file({ tailscale: true }), "desk")).toEqual({
      name: "desk",
      peers: [],
      tailscale: {},
      nameFromHost: true,
    });
  });

  test("with discovery on, only a name from the host may be replaced by the Tailscale one", () => {
    expect(loadFederation(file({ name: "desk", tailscale: true }), "host").nameFromHost).toBeUndefined();
    const byAddress = { port: 4000, addresses: ["100.64.0.1"] };
    const shared = { tailscale: true, peers: [{ name: "desk", url: "http://100.64.0.1:4000" }] };
    expect(loadFederation(file(shared), "host", false, byAddress).nameFromHost).toBeUndefined();
    expect(loadFederation(file({ peers: [] }), "host").nameFromHost).toBeUndefined();
  });

  test("an object can name the port the others listen on", () => {
    expect(loadFederation(file({ tailscale: { port: 4100 } }), "desk").tailscale).toEqual({ port: 4100 });
    expect(loadFederation(file({ tailscale: {} }), "desk").tailscale).toEqual({});
  });

  test("false, or no key, is off", () => {
    expect(loadFederation(file({ tailscale: false }), "desk").tailscale).toBeUndefined();
    expect(loadFederation(file({ peers: [] }), "desk").tailscale).toBeUndefined();
  });
});

describe("LiveFederation", () => {
  test("merges found peers, moves a re-addressed one, and tells listeners once per change", () => {
    const live = new LiveFederation({ name: "desk", peers: [{ name: "air", url: "http://100.64.0.2:4000" }] });
    let changes = 0;
    const off = live.onChange(() => changes++);
    const before = live.peers;

    expect(
      live.merge([
        { name: "pro", url: "http://100.64.0.3:4000" },
        { name: "mini", url: "http://100.64.0.4:4000" },
      ]),
    ).toEqual({
      added: [
        { name: "pro", url: "http://100.64.0.3:4000" },
        { name: "mini", url: "http://100.64.0.4:4000" },
      ],
      moved: [],
    });
    expect(changes).toBe(1);
    // Replaced, not changed in place: a reader holding the old list keeps it.
    expect(before).toEqual([{ name: "air", url: "http://100.64.0.2:4000" }]);
    expect(findPeer(live, "pro")?.url).toBe("http://100.64.0.3:4000");

    expect(live.merge([{ name: "pro", url: "http://100.64.0.3:4000" }])).toEqual({ added: [], moved: [] });
    expect(changes).toBe(1);

    expect(live.merge([{ name: "pro", url: "http://100.64.0.9:4000" }]).moved).toHaveLength(1);
    expect(findPeer(live, "pro")?.url).toBe("http://100.64.0.9:4000");
    expect(live.peers.map((p) => p.name)).toEqual(["air", "pro", "mini"]);
    expect(changes).toBe(2);

    off();
    live.merge([{ name: "new", url: "http://100.64.0.5:4000" }]);
    expect(changes).toBe(2);
  });

  test("remembers which peers the file listed, apart from those merged in later", () => {
    const live = new LiveFederation({ name: "desk", peers: [{ name: "air", url: "http://100.64.0.2:4000" }] });
    live.merge([{ name: "pro", url: "http://100.64.0.3:4000" }]);
    expect(live.staticPeers).toEqual([{ name: "air", url: "http://100.64.0.2:4000" }]);
  });

  test("removes found peers, never a listed one, and tells listeners once, only on a change", () => {
    const live = new LiveFederation({ name: "desk", peers: [{ name: "air", url: "http://100.64.0.2:4000" }] });
    live.merge([
      { name: "pro", url: "http://100.64.0.3:4000" },
      { name: "mini", url: "http://100.64.0.4:4000" },
      { name: "max", url: "http://100.64.0.5:4000" },
    ]);
    let changes = 0;
    live.onChange(() => changes++);
    const before = live.peers;

    expect(live.remove(["pro", "air", "max", "nobody"])).toEqual([
      { name: "pro", url: "http://100.64.0.3:4000" },
      { name: "max", url: "http://100.64.0.5:4000" },
    ]);
    expect(live.peers.map((p) => p.name)).toEqual(["air", "mini"]);
    expect(changes).toBe(1);
    // Replaced, not changed in place, as a merge is.
    expect(before.map((p) => p.name)).toEqual(["air", "pro", "mini", "max"]);

    // Nothing that can go: no change, nobody told.
    expect(live.remove(["air", "nobody"])).toEqual([]);
    expect(live.remove([])).toEqual([]);
    expect(changes).toBe(1);
  });
});
