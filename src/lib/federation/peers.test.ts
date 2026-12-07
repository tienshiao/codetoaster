import { test, expect, describe, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { defaultMachineName, findPeer, loadFederation } from "./peers";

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
    ["a peer named like this machine", { name: "desk", peers: [{ name: "DESK", url: "http://a" }] }, /this machine's own name/],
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
