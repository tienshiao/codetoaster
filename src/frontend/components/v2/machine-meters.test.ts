import { test, expect, describe } from "bun:test";
import {
  bytesLabel,
  changeLabel,
  compactBytes,
  freeChange,
  fullestVolume,
  holdsLabel,
  isHighMemory,
  isLowDisk,
  LOW_DISK_BYTES,
  memoryPercent,
  type MemoryFigures,
} from "./machine-meters";
import { percentPaths } from "./load-chart";

const GiB = 2 ** 30;
const MiB = 2 ** 20;

const mem = (used: number, pressure: MemoryFigures["pressure"] = null): MemoryFigures => ({
  total: 100,
  used,
  pressure,
  swap: null,
  breakdown: null,
});

describe("memory", () => {
  test("memoryPercent is used over total, clamped, and null with nothing to divide", () => {
    expect(memoryPercent(mem(64))).toBe(64);
    expect(memoryPercent(mem(140))).toBe(100);
    expect(memoryPercent(null)).toBeNull();
    expect(memoryPercent({ ...mem(1), total: 0 })).toBeNull();
  });

  test("the kernel's pressure decides high where it is given, whatever the share", () => {
    expect(isHighMemory(mem(95, "normal"))).toBe(false);
    expect(isHighMemory(mem(60, "warn"))).toBe(true);
    expect(isHighMemory(mem(60, "critical"))).toBe(true);
  });

  test("without a verdict, high is the shown figure at 90% or more", () => {
    expect(isHighMemory(mem(89.4))).toBe(false);
    // Prints as 90%, so it is marked as 90% is.
    expect(isHighMemory(mem(89.6))).toBe(true);
    expect(isHighMemory(null)).toBe(false);
  });
});

describe("disk", () => {
  test("low is under ten gigabytes free, absolute", () => {
    expect(LOW_DISK_BYTES).toBe(10 * GiB);
    expect(isLowDisk(10 * GiB - 1)).toBe(true);
    expect(isLowDisk(10 * GiB)).toBe(false);
    expect(isLowDisk(null)).toBe(false);
  });

  test("the fullest volume is the one with the least free, not the highest share used", () => {
    const small = { id: "a", holds: ["a"], total: 100 * GiB, free: 20 * GiB };
    const big = { id: "b", holds: ["b"], total: 2000 * GiB, free: 15 * GiB };
    expect(fullestVolume([small, big])).toBe(big);
    expect(fullestVolume([])).toBeNull();
  });

  test("freeChange is newest less oldest of the points carrying the volume, and the span", () => {
    const at = (t: number, free: number | null) => ({
      at: t,
      disk: free === null ? [] : [{ id: "v", holds: ["x"], total: 100, free }],
    });
    expect(freeChange([at(0, 50), at(1, null), at(2, 45), at(3, 40), at(4, null)], "v")).toEqual({
      delta: -10,
      spanMs: 3,
    });
    expect(freeChange([at(0, 50)], "v")).toBeNull();
    expect(freeChange([at(0, 50), at(1, 40)], "other")).toBeNull();
  });

  test("changeLabel calls a small move steady and names the direction otherwise", () => {
    expect(changeLabel(null)).toBe("–");
    expect(changeLabel(-50 * MiB)).toBe("steady");
    expect(changeLabel(-1.2 * GiB)).toBe("1.2 GB less");
    expect(changeLabel(800 * MiB)).toBe("800 MB more");
  });

  test("holdsLabel names three and counts the rest", () => {
    expect(holdsLabel(["CodeToaster data", "a"])).toBe("CodeToaster data, a");
    expect(holdsLabel(["d", "a", "b", "c", "e"])).toBe("d, a, b +2");
  });
});

describe("byte labels", () => {
  test("bytesLabel keeps three significant digits in binary units", () => {
    expect(bytesLabel(64 * GiB)).toBe("64 GB");
    expect(bytesLabel(40.82 * GiB)).toBe("40.8 GB");
    expect(bytesLabel(926.35 * GiB)).toBe("926 GB");
    expect(bytesLabel(432 * MiB)).toBe("432 MB");
    expect(bytesLabel(1863 * GiB)).toBe("1.8 TB");
    expect(bytesLabel(999.7 * GiB)).toBe("1 TB");
    expect(bytesLabel(0)).toBe("0 B");
    expect(bytesLabel(null)).toBe("–");
  });

  test("compactBytes fits the rail: four characters, no space", () => {
    expect(compactBytes(16.66 * GiB)).toBe("17G");
    expect(compactBytes(4.2 * GiB)).toBe("4.2G");
    expect(compactBytes(4 * GiB)).toBe("4G");
    expect(compactBytes(432 * MiB)).toBe("432M");
    expect(compactBytes(1863 * GiB)).toBe("1.8T");
    expect(compactBytes(999 * GiB)).toBe("999G");
    expect(compactBytes(undefined)).toBe("–");
    expect(compactBytes(999.7 * GiB)).toBe("1T");
    for (const n of [0.5, 9.96, 99.5, 999.4, 999.7, 1023].map((g) => g * GiB)) {
      expect(compactBytes(n).length).toBeLessThanOrEqual(4);
    }
  });
});

test("percentPaths plots any percentage the way loadPaths plots CPU", () => {
  const points = [
    { at: 0, pct: 0 },
    { at: 50, pct: 50 },
    { at: 100, pct: null },
  ];
  const got = percentPaths(points, { width: 100, height: 10, start: 0, end: 100, maxGapMs: 60 }, (p) => p.pct);
  expect(got.lines).toEqual(["M0,10 L50,5"]);
  // The newest is a null: the line has stopped, so no "now" dot.
  expect(got.last).toBeNull();
});
