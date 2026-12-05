import * as os from "os";
import { readFileSync } from "fs";
import type { MemoryReading } from "./xtmux/types";

/**
 * How much memory the daemon's machine is using (TASK-157).
 *
 * Not `os.totalmem() - os.freemem()`. On macOS `freemem` is the free and
 * speculative pages and nothing else, so the file cache — memory the kernel
 * hands back the moment anything asks — counts as used, and a 64 GB machine
 * Activity Monitor calls 64% used reads 91% and never comes down. The figure
 * that means something is Activity Monitor's own "Memory Used": app memory
 * (anonymous pages less the purgeable ones), wired, and what the compressor
 * occupies. Those counts come from `host_statistics64`, the call `vm_stat`
 * makes, and the kernel's pressure verdict from a sysctl, both over `bun:ffi`:
 * about 10µs a reading, against a few milliseconds to spawn `vm_stat` every
 * tick.
 *
 * On Linux `MemAvailable` is already the kernel's estimate of what could be
 * had without swapping, so used is `MemTotal - MemAvailable`, read from
 * `/proc/meminfo`. Anywhere else, `os.freemem()` is the best there is.
 *
 * Every reader answers null rather than throwing: this runs on the sampler's
 * timer, where a throw would take the daemon with it.
 */

/** The counts `memoryFromVmStats` reads from `vm_statistics64`, in pages. */
export interface VmStats {
  free: number;
  active: number;
  inactive: number;
  wired: number;
  purgeable: number;
  speculative: number;
  /** Pages the compressor itself occupies, not the pages stored in it. */
  compressor: number;
  /** File-backed pages: the cache. */
  external: number;
  /** Anonymous pages: what processes allocated. */
  internal: number;
}

/** `struct vm_statistics64`, 152 bytes: 38 naturals, `HOST_VM_INFO64_COUNT`. */
export const VM_STATISTICS64_WORDS = 38;

/**
 * The fields of a `vm_statistics64` buffer the reading needs.
 *
 * Offsets from `<mach/vm_statistics.h>`, unchanged since 10.9: four naturals,
 * nine 64-bit counters from 16, purgeable and speculative at 88 and 92, four
 * more 64-bit counters, then compressor, throttled, external and internal from
 * 128. Little-endian, as every Mac the daemon runs on is.
 */
export function parseVmStatistics64(view: DataView): VmStats {
  const u32 = (offset: number) => view.getUint32(offset, true);
  return {
    free: u32(0),
    active: u32(4),
    inactive: u32(8),
    wired: u32(12),
    purgeable: u32(88),
    speculative: u32(92),
    compressor: u32(128),
    external: u32(136),
    internal: u32(140),
  };
}

/** `kern.memorystatus_vm_pressure_level`: 1, 2 and 4 are the kernel's
 * normal, warning and critical. Anything else is not a level it defines. */
export function pressureFromLevel(level: number | null): MemoryReading["pressure"] {
  if (level === 1) return "normal";
  if (level === 2) return "warn";
  if (level === 4) return "critical";
  return null;
}

/** Activity Monitor's arithmetic over the counts. */
export function memoryFromVmStats(
  stats: VmStats,
  pageSize: number,
  total: number,
  swap: MemoryReading["swap"],
  pressureLevel: number | null,
): MemoryReading {
  const bytes = (pages: number) => pages * pageSize;
  // Purgeable pages are anonymous but the kernel may drop them unasked, which
  // is why Activity Monitor files them under cached rather than app memory.
  const app = bytes(Math.max(0, stats.internal - stats.purgeable));
  const wired = bytes(stats.wired);
  const compressed = bytes(stats.compressor);
  const cached = bytes(stats.external + stats.purgeable);
  return {
    total,
    used: Math.min(total, app + wired + compressed),
    pressure: pressureFromLevel(pressureLevel),
    swap,
    breakdown: { app, wired, compressed, cached },
  };
}

/**
 * `/proc/meminfo` as a reading, or null if it lacks `MemTotal`.
 *
 * Values there are kibibytes whatever the unit says. `MemAvailable` has been
 * there since 3.14; before it, free plus buffers plus page cache is the
 * estimate it replaced.
 */
export function parseMeminfo(text: string): MemoryReading | null {
  const kb = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^(\w+):\s+(\d+)/.exec(line);
    if (m) kb.set(m[1]!, Number(m[2]) * 1024);
  }
  const total = kb.get("MemTotal");
  if (!total) return null;
  const available =
    kb.get("MemAvailable") ??
    (kb.get("MemFree") ?? 0) + (kb.get("Buffers") ?? 0) + (kb.get("Cached") ?? 0);
  const swapTotal = kb.get("SwapTotal");
  const swapFree = kb.get("SwapFree");
  return {
    total,
    used: Math.max(0, Math.min(total, total - available)),
    pressure: null,
    swap:
      swapTotal !== undefined && swapFree !== undefined
        ? { used: Math.max(0, swapTotal - swapFree), total: swapTotal }
        : null,
    breakdown: null,
  };
}

// ----------------------------------------------------------------- macOS FFI

interface DarwinCalls {
  host: number;
  hostStatistics64(host: number, flavor: number, info: Uint32Array, count: Uint32Array): number;
  sysctl(name: string, bytes: number): DataView | null;
}

const HOST_VM_INFO64 = 4;

/** Opened once, on first use; `false` once opening has failed, so a machine
 * where it cannot work does not retry it every two seconds. */
let darwin: DarwinCalls | false | undefined;

function openDarwin(): DarwinCalls | false {
  try {
    // Required, not imported: only macOS reaches this, and a Linux daemon
    // should never load the FFI module at all.
    const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
    const lib = dlopen("/usr/lib/libSystem.B.dylib", {
      mach_host_self: { args: [], returns: FFIType.u32 },
      host_statistics64: {
        args: [FFIType.u32, FFIType.i32, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      sysctlbyname: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
    });
    const encoder = new TextEncoder();
    const names = new Map<string, Uint8Array>();
    return {
      // Once: every call hands out a send right, and a port per tick would
      // leak them for the life of the daemon.
      host: lib.symbols.mach_host_self(),
      hostStatistics64: (host, flavor, info, count) =>
        lib.symbols.host_statistics64(host, flavor, ptr(info), ptr(count)),
      sysctl(name, bytes) {
        let cname = names.get(name);
        if (!cname) names.set(name, (cname = encoder.encode(`${name}\0`)));
        const buf = new Uint8Array(bytes);
        const len = new BigUint64Array([BigInt(bytes)]);
        const rc = lib.symbols.sysctlbyname(ptr(cname), ptr(buf), ptr(len), null, 0);
        return rc === 0 ? new DataView(buf.buffer, 0, Number(len[0])) : null;
      },
    };
  } catch {
    return false;
  }
}

/** An integer sysctl of whatever width the kernel answered with. */
function sysctlInt(calls: DarwinCalls, name: string): number | null {
  const v = calls.sysctl(name, 8);
  if (!v) return null;
  if (v.byteLength === 8) return Number(v.getBigUint64(0, true));
  if (v.byteLength === 4) return v.getInt32(0, true);
  return null;
}

/** `vm.swapusage`: `struct xsw_usage`, total, available and used as 64-bit
 * byte counts from offset 0. */
function readSwap(calls: DarwinCalls): MemoryReading["swap"] {
  const v = calls.sysctl("vm.swapusage", 32);
  if (!v || v.byteLength < 24) return null;
  return { total: Number(v.getBigUint64(0, true)), used: Number(v.getBigUint64(16, true)) };
}

export function readDarwinMemory(): MemoryReading | null {
  if (darwin === undefined) darwin = openDarwin();
  if (!darwin) return null;
  try {
    const info = new Uint32Array(VM_STATISTICS64_WORDS);
    const count = new Uint32Array([VM_STATISTICS64_WORDS]);
    if (darwin.hostStatistics64(darwin.host, HOST_VM_INFO64, info, count) !== 0) return null;
    // A kernel answering with fewer words than the struct has not filled the
    // fields read from its end.
    if (count[0]! < VM_STATISTICS64_WORDS) return null;
    const pageSize = sysctlInt(darwin, "hw.pagesize");
    const total = sysctlInt(darwin, "hw.memsize") ?? os.totalmem();
    if (!pageSize) return null;
    return memoryFromVmStats(
      parseVmStatistics64(new DataView(info.buffer)),
      pageSize,
      total,
      readSwap(darwin),
      sysctlInt(darwin, "kern.memorystatus_vm_pressure_level"),
    );
  } catch {
    return null;
  }
}

function readLinuxMemory(): MemoryReading | null {
  try {
    return parseMeminfo(readFileSync("/proc/meminfo", "utf8"));
  } catch {
    return null;
  }
}

function readPortableMemory(): MemoryReading | null {
  try {
    const total = os.totalmem();
    if (!total) return null;
    return {
      total,
      used: Math.max(0, total - os.freemem()),
      pressure: null,
      swap: null,
      breakdown: null,
    };
  } catch {
    return null;
  }
}

/** This platform's reader. */
export function readMemory(platform: NodeJS.Platform = process.platform): MemoryReading | null {
  if (platform === "darwin") return readDarwinMemory();
  if (platform === "linux") return readLinuxMemory();
  return readPortableMemory();
}
