import { test, expect, describe } from "bun:test";
import * as os from "os";
import { readVolumes, type DiskCalls } from "./disk-space";

/** A fake filesystem: each path names its device and each device its blocks. */
function calls(
  paths: Record<string, number>,
  devices: Record<number, { bsize: number; blocks: number; bavail: number }>,
) {
  let statfsCalls = 0;
  const fake: DiskCalls = {
    stat(path) {
      const dev = paths[path];
      if (dev === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return { dev };
    },
    statfs(path) {
      statfsCalls++;
      return devices[paths[path]!]!;
    },
  };
  return { fake, statfsCalls: () => statfsCalls };
}

describe("readVolumes", () => {
  test("paths on one filesystem collapse into one volume naming each, read once", () => {
    const { fake, statfsCalls } = calls(
      { "/data": 1, "/p/a": 1, "/p/b": 1 },
      { 1: { bsize: 4096, blocks: 1000, bavail: 250 } },
    );
    const got = readVolumes(
      [
        { path: "/data", label: "CodeToaster data" },
        { path: "/p/a", label: "alpha" },
        { path: "/p/b", label: "beta" },
      ],
      fake,
    );
    expect(got).toEqual([
      { id: "1", holds: ["CodeToaster data", "alpha", "beta"], total: 4_096_000, free: 1_024_000 },
    ]);
    expect(statfsCalls()).toBe(1);
  });

  test("separate filesystems are separate volumes, in the order first named", () => {
    const { fake } = calls(
      { "/data": 1, "/Volumes/ext/p": 2 },
      { 1: { bsize: 4096, blocks: 100, bavail: 50 }, 2: { bsize: 512, blocks: 100, bavail: 1 } },
    );
    const got = readVolumes(
      [
        { path: "/data", label: "CodeToaster data" },
        { path: "/Volumes/ext/p", label: "ext" },
      ],
      fake,
    );
    expect(got.map((v) => [v.id, v.holds, v.free])).toEqual([
      ["1", ["CodeToaster data"], 204_800],
      ["2", ["ext"], 512],
    ]);
  });

  test("a path that cannot be read is left out, not thrown", () => {
    const { fake } = calls({ "/data": 1 }, { 1: { bsize: 1, blocks: 10, bavail: 5 } });
    const got = readVolumes(
      [
        { path: "/Volumes/unplugged/p", label: "gone" },
        { path: "/data", label: "CodeToaster data" },
      ],
      fake,
    );
    expect(got.map((v) => v.holds)).toEqual([["CodeToaster data"]]);
  });

  test("two projects of the same name on one volume are named once", () => {
    const { fake } = calls({ "/a": 1, "/b": 1 }, { 1: { bsize: 1, blocks: 10, bavail: 5 } });
    const got = readVolumes(
      [
        { path: "/a", label: "app" },
        { path: "/b", label: "app" },
      ],
      fake,
    );
    expect(got[0]!.holds).toEqual(["app"]);
  });

  test("bigint counters (statfs with bigint: true) read as numbers", () => {
    const fake: DiskCalls = {
      stat: () => ({ dev: 7n }),
      statfs: () => ({ bsize: 4096n, blocks: 10n, bavail: 2n }),
    };
    expect(readVolumes([{ path: "/x", label: "x" }], fake)).toEqual([
      { id: "7", holds: ["x"], total: 40_960, free: 8_192 },
    ]);
  });

  test("a filesystem reporting no size says nothing", () => {
    const { fake } = calls({ "/proc": 3 }, { 3: { bsize: 4096, blocks: 0, bavail: 0 } });
    expect(readVolumes([{ path: "/proc", label: "proc" }], fake)).toEqual([]);
  });

  test("on this machine, the home directory's volume has a size and some of it free", () => {
    const [home] = readVolumes([{ path: os.homedir(), label: "home" }]);
    expect(home).toBeDefined();
    expect(home!.total).toBeGreaterThan(0);
    expect(home!.free).toBeGreaterThanOrEqual(0);
    expect(home!.free).toBeLessThanOrEqual(home!.total);
  });
});
