import { test, expect, describe } from "bun:test";
import * as os from "os";
import { DiskSampler, groupVolumes, type DiskCalls, type DiskRoot, type PathReading } from "./disk-space";
import { waitFor } from "../../test/wait";

const reading = (dev: number | bigint, bsize: number, blocks: number, bavail: number): PathReading => ({
  dev,
  bsize,
  blocks,
  bavail,
});

describe("groupVolumes", () => {
  test("paths on one filesystem collapse into one volume naming each", () => {
    const r = reading(1, 4096, 1000, 250);
    expect(
      groupVolumes([
        { label: "CodeToaster data", reading: r },
        { label: "alpha", reading: r },
        { label: "beta", reading: r },
      ]),
    ).toEqual([
      { id: "1", holds: ["CodeToaster data", "alpha", "beta"], total: 4_096_000, free: 1_024_000 },
    ]);
  });

  test("separate filesystems are separate volumes, in the order first named", () => {
    const got = groupVolumes([
      { label: "CodeToaster data", reading: reading(1, 4096, 100, 50) },
      { label: "ext", reading: reading(2, 512, 100, 1) },
    ]);
    expect(got.map((v) => [v.id, v.holds, v.free])).toEqual([
      ["1", ["CodeToaster data"], 204_800],
      ["2", ["ext"], 512],
    ]);
  });

  test("two projects of the same name on one volume are named once", () => {
    const r = reading(1, 1, 10, 5);
    expect(groupVolumes([{ label: "app", reading: r }, { label: "app", reading: r }])[0]!.holds).toEqual(["app"]);
  });

  test("bigint counters read as numbers", () => {
    expect(groupVolumes([{ label: "x", reading: { dev: 7n, bsize: 4096n, blocks: 10n, bavail: 2n } }])).toEqual([
      { id: "7", holds: ["x"], total: 40_960, free: 8_192 },
    ]);
  });

  test("a filesystem reporting no size says nothing", () => {
    expect(groupVolumes([{ label: "proc", reading: reading(3, 4096, 0, 0) }])).toEqual([]);
  });
});

/**
 * Calls whose answers a test releases by hand, path by path. An answer given
 * before the read asks for it waits for the read: the sampler starts its reads
 * a microtask after `read()` returns.
 */
function controlled() {
  type Answer = PathReading | Error;
  const waiting = new Map<string, ((a: Answer) => void)[]>();
  const ready = new Map<string, Answer[]>();
  const current = new Map<string, PathReading>();
  const starts = new Map<string, number>();
  const settle = (path: string, a: Answer) => {
    const w = waiting.get(path)?.shift();
    if (w) w(a);
    else ready.set(path, [...(ready.get(path) ?? []), a]);
  };
  const calls: DiskCalls = {
    stat(path) {
      starts.set(path, (starts.get(path) ?? 0) + 1);
      return new Promise<Answer>((resolve) => {
        const queued = ready.get(path)?.shift();
        if (queued) resolve(queued);
        else waiting.set(path, [...(waiting.get(path) ?? []), resolve]);
      }).then((a) => {
        if (a instanceof Error) throw a;
        // statfs answers from the same release, so one `answer` settles both.
        current.set(path, a);
        return { dev: a.dev };
      });
    },
    async statfs(path) {
      return current.get(path)!;
    },
  };
  return {
    calls,
    starts: (path: string) => starts.get(path) ?? 0,
    answer: (path: string, r: PathReading) => settle(path, r),
    fail: (path: string) => settle(path, new Error(`ENOENT: ${path}`)),
  };
}

describe("DiskSampler", () => {
  const roots: DiskRoot[] = [
    { path: "/data", label: "CodeToaster data" },
    { path: "/Volumes/nas/p", label: "nas" },
  ];

  test("answers from reads that have landed, never waiting on one", async () => {
    const c = controlled();
    let t = 0;
    const sampler = new DiskSampler(() => roots, { calls: c.calls, now: () => t });

    // Nothing back yet: an empty answer, not a wait.
    expect(sampler.read()).toEqual([]);
    c.answer("/data", reading(1, 1, 100, 40));
    expect(await waitFor(() => sampler.read().length === 1)).toBe(true);
    expect(sampler.read()[0]!.holds).toEqual(["CodeToaster data"]);
  });

  test("a hung path holds one read, and is left out once the read goes stale", async () => {
    const c = controlled();
    let t = 0;
    const sampler = new DiskSampler(() => roots, { calls: c.calls, now: () => t, staleMs: 10_000 });
    sampler.read();
    c.answer("/data", reading(1, 1, 100, 40));
    c.answer("/Volumes/nas/p", reading(2, 1, 100, 90));
    expect(await waitFor(() => sampler.read().length === 2)).toBe(true);

    // The share stops answering: the read started now never comes back.
    t = 2_000;
    sampler.read();
    await Bun.sleep(0);
    const nasStarts = c.starts("/Volumes/nas/p");
    const dataStarts = c.starts("/data");
    for (const step of [4_000, 6_000, 8_000]) {
      c.answer("/data", reading(1, 1, 100, 39));
      await Bun.sleep(0);
      t = step;
      // Still within staleMs of the hung read: the last figure stands.
      expect(sampler.read().map((v) => v.id)).toEqual(["1", "2"]);
      await Bun.sleep(0);
    }
    // One outstanding read for the share however many ticks went by, while
    // /data, answering, was read on every one.
    expect(c.starts("/Volumes/nas/p")).toBe(nasStarts);
    expect(c.starts("/data")).toBe(dataStarts + 3);

    t = 12_001;
    expect(sampler.read().map((v) => v.id)).toEqual(["1"]);

    // It answers again: back in on the next tick after.
    c.answer("/Volumes/nas/p", reading(2, 1, 100, 80));
    expect(await waitFor(() => sampler.read().some((v) => v.id === "2"))).toBe(true);
  });

  test("a path that cannot be read is left out, not thrown", async () => {
    const c = controlled();
    const sampler = new DiskSampler(() => roots, { calls: c.calls, now: () => 0 });
    sampler.read();
    c.answer("/data", reading(1, 1, 10, 5));
    c.fail("/Volumes/nas/p");
    expect(await waitFor(() => sampler.read().length === 1)).toBe(true);
    expect(sampler.read().map((v) => v.holds)).toEqual([["CodeToaster data"]]);
  });

  test("a call that throws synchronously is a failed read, not an exception out of the tick", async () => {
    const sampler = new DiskSampler(() => [{ path: "/x", label: "x" }], {
      calls: {
        stat: () => {
          throw new Error("bad argument");
        },
        statfs: async () => reading(1, 1, 1, 1),
      },
    });
    expect(() => sampler.read()).not.toThrow();
    await Bun.sleep(0);
    expect(sampler.read()).toEqual([]);
  });

  test("a project removed is forgotten", async () => {
    const c = controlled();
    let list = roots;
    const sampler = new DiskSampler(() => list, { calls: c.calls, now: () => 0 });
    sampler.read();
    c.answer("/data", reading(1, 1, 10, 5));
    c.answer("/Volumes/nas/p", reading(2, 1, 10, 5));
    expect(await waitFor(() => sampler.read().length === 2)).toBe(true);
    list = roots.slice(0, 1);
    expect(sampler.read().map((v) => v.id)).toEqual(["1"]);
  });

  test("on this machine, the home directory's volume has a size and some of it free", async () => {
    const sampler = new DiskSampler(() => [{ path: os.homedir(), label: "home" }]);
    sampler.read();
    expect(await waitFor(() => sampler.read().length === 1)).toBe(true);
    const [home] = sampler.read();
    expect(home!.total).toBeGreaterThan(0);
    expect(home!.free).toBeGreaterThanOrEqual(0);
    expect(home!.free).toBeLessThanOrEqual(home!.total);
  });
});
