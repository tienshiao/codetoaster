import { test, expect, describe } from "bun:test";
import * as os from "os";
import {
  VM_STATISTICS64_WORDS,
  memoryFromVmStats,
  parseMeminfo,
  parseVmStatistics64,
  pressureFromLevel,
  readDarwinMemory,
  readMemory,
  type VmStats,
} from "./machine-memory";

const GiB = 2 ** 30;
const PAGE = 16_384;

/** A `vm_stat` taken on the M1 Max the feature was written on, 2026-12-04. */
const SNAPSHOT: VmStats = {
  free: 367_982,
  active: 1_422_871,
  inactive: 1_232_011,
  wired: 304_473,
  purgeable: 36_177,
  speculative: 189_663,
  compressor: 810_166,
  external: 1_247_898,
  internal: 1_596_647,
};

describe("parseVmStatistics64", () => {
  test("reads each field from its offset in the struct", () => {
    const buf = new ArrayBuffer(VM_STATISTICS64_WORDS * 4);
    const v = new DataView(buf);
    const at = { free: 0, active: 4, inactive: 8, wired: 12, purgeable: 88, speculative: 92, compressor: 128, external: 136, internal: 140 };
    for (const [field, offset] of Object.entries(at)) {
      v.setUint32(offset, SNAPSHOT[field as keyof VmStats], true);
    }
    // The 64-bit counters between them are filled with noise that must not
    // leak into any field read.
    for (let o = 16; o < 88; o += 8) v.setBigUint64(o, 0xdead_beef_cafen, true);
    expect(parseVmStatistics64(v)).toEqual(SNAPSHOT);
  });
});

describe("memoryFromVmStats", () => {
  const swap = { used: 6_019_416_064, total: 7_516_192_768 };

  test("used is Activity Monitor's app + wired + compressed, not total less free", () => {
    const m = memoryFromVmStats(SNAPSHOT, PAGE, 64 * GiB, swap, 1);
    const app = (SNAPSHOT.internal - SNAPSHOT.purgeable) * PAGE;
    const wired = SNAPSHOT.wired * PAGE;
    const compressed = SNAPSHOT.compressor * PAGE;
    expect(m.breakdown).toEqual({
      app,
      wired,
      compressed,
      cached: (SNAPSHOT.external + SNAPSHOT.purgeable) * PAGE,
    });
    expect(m.used).toBe(app + wired + compressed);
    // 40.8 of 64 GB, which is what Activity Monitor showed beside it; the
    // free-pages figure would have been over 90%.
    expect(m.used / GiB).toBeCloseTo(40.82, 1);
    expect(m.total).toBe(64 * GiB);
    expect(m.swap).toEqual(swap);
    expect(m.pressure).toBe("normal");
  });

  test("never claims more used than there is, nor negative app memory", () => {
    const odd = { ...SNAPSHOT, internal: 10, purgeable: 50, wired: 10_000_000 };
    const m = memoryFromVmStats(odd, PAGE, 64 * GiB, null, null);
    expect(m.breakdown!.app).toBe(0);
    expect(m.used).toBe(64 * GiB);
  });
});

test("pressureFromLevel maps the kernel's 1, 2, 4 and nothing else", () => {
  expect(pressureFromLevel(1)).toBe("normal");
  expect(pressureFromLevel(2)).toBe("warn");
  expect(pressureFromLevel(4)).toBe("critical");
  expect(pressureFromLevel(3)).toBeNull();
  expect(pressureFromLevel(null)).toBeNull();
});

describe("parseMeminfo", () => {
  const MEMINFO = [
    "MemTotal:       16303428 kB",
    "MemFree:          812344 kB",
    "MemAvailable:    9861232 kB",
    "Buffers:          402120 kB",
    "Cached:          8102340 kB",
    "SwapTotal:       2097148 kB",
    "SwapFree:        1572860 kB",
    "",
  ].join("\n");

  test("used is MemTotal less MemAvailable, in bytes, with swap", () => {
    expect(parseMeminfo(MEMINFO)).toEqual({
      total: 16_303_428 * 1024,
      used: (16_303_428 - 9_861_232) * 1024,
      pressure: null,
      swap: { used: (2_097_148 - 1_572_860) * 1024, total: 2_097_148 * 1024 },
      breakdown: null,
    });
  });

  test("a kernel before MemAvailable falls back to free + buffers + cache", () => {
    const old = MEMINFO.split("\n").filter((l) => !l.startsWith("MemAvailable")).join("\n");
    expect(parseMeminfo(old)!.used).toBe((16_303_428 - 812_344 - 402_120 - 8_102_340) * 1024);
  });

  test("no swap lines is no swap figure; no MemTotal is no reading", () => {
    expect(parseMeminfo("MemTotal: 1000 kB\nMemAvailable: 400 kB\n")!.swap).toBeNull();
    expect(parseMeminfo("garbage")).toBeNull();
    expect(parseMeminfo("")).toBeNull();
  });
});

describe("on this machine", () => {
  test.if(process.platform === "darwin")("the FFI reader agrees with the machine's size", () => {
    const m = readDarwinMemory();
    expect(m).not.toBeNull();
    expect(m!.total).toBe(os.totalmem());
    expect(m!.used).toBeGreaterThan(0);
    expect(m!.used).toBeLessThan(m!.total);
    expect(m!.pressure).not.toBeNull();
    expect(m!.breakdown!.wired).toBeGreaterThan(0);
    // Twice, to show the cached handle serves a second read.
    expect(readDarwinMemory()!.total).toBe(m!.total);
  });

  test("a platform with no dedicated reader still gets os.freemem's figure", () => {
    const m = readMemory("freebsd");
    expect(m!.total).toBe(os.totalmem());
    expect(m!.breakdown).toBeNull();
  });
});
