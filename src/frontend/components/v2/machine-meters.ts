/**
 * The arithmetic and wording of the memory and disk meters (TASK-157), apart
 * from the components so it can be tested as such.
 *
 * The shapes are restated rather than imported from the wire, as `LoadPoint`
 * is, so the design system can draw from fixture data as readily as from the
 * socket; the daemon's `LoadSample` satisfies both.
 */

export interface MemoryFigures {
  total: number;
  used: number;
  pressure: "normal" | "warn" | "critical" | null;
  swap: { used: number; total: number } | null;
  breakdown: { app: number; wired: number; compressed: number; cached: number } | null;
}

export interface MemoryPoint {
  at: number;
  memory: MemoryFigures | null;
}

export interface VolumeFigures {
  id: string;
  holds: readonly string[];
  total: number;
  free: number;
}

export interface DiskPoint {
  at: number;
  disk: readonly VolumeFigures[];
}

/** Used share of memory, 0–100, or null with no reading. */
export function memoryPercent(memory: MemoryFigures | null | undefined): number | null {
  if (!memory || !(memory.total > 0)) return null;
  return Math.min(100, Math.max(0, (memory.used / memory.total) * 100));
}

/** Where the kernel gives no verdict, the used share at or over which memory
 * reads as high. Linux's used excludes what could be reclaimed, so ninety
 * percent of it really is a machine about to swap. */
export const HIGH_MEMORY = 90;

/**
 * High memory is the kernel's call where it makes one. On macOS a used figure
 * of 85% can be a machine that is perfectly comfortable — the compressor is
 * doing its job — and 70% one that is swapping hard, so the pressure level,
 * the thing Activity Monitor colours its graph by, decides. Elsewhere the
 * rounded figure against `HIGH_MEMORY`, rounded so "90%" is never drawn both
 * ways.
 */
export function isHighMemory(memory: MemoryFigures | null | undefined): boolean {
  if (!memory) return false;
  if (memory.pressure !== null) return memory.pressure !== "normal";
  const pct = memoryPercent(memory);
  return pct !== null && Math.round(pct) >= HIGH_MEMORY;
}

export function pressureLabel(pressure: MemoryFigures["pressure"]): string {
  if (pressure === "warn") return "Warning";
  if (pressure === "critical") return "Critical";
  if (pressure === "normal") return "Normal";
  return "–";
}

const GiB = 2 ** 30;

/** Under this much free space a volume reads as low. Absolute, not a share:
 * what runs out is room for the next write, and ten gigabytes is about what a
 * build, a dependency install or a few test fixtures can eat in minutes —
 * while 5% of a 2 TB disk is a hundred gigabytes nobody needs warning about. */
export const LOW_DISK_BYTES = 10 * GiB;

export function isLowDisk(free: number | null | undefined): boolean {
  return free != null && free < LOW_DISK_BYTES;
}

/** The volume with the least free space: the one the rail shows. */
export function fullestVolume(volumes: readonly VolumeFigures[]): VolumeFigures | null {
  let fullest: VolumeFigures | null = null;
  for (const v of volumes) if (!fullest || v.free < fullest.free) fullest = v;
  return fullest;
}

/**
 * Bytes as the card prints them, in binary units labelled the way Activity
 * Monitor labels them: "64 GB" for a 64 GiB machine. Three significant digits
 * at most — "926 GB", "40.8 GB", "4.7 GB", "430 MB" — and terabytes past a
 * thousand gigabytes.
 */
export function bytesLabel(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "–";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = Math.max(0, n);
  let unit = 0;
  // Rounded, so 999.7 steps up a unit rather than printing as "1000".
  while (Math.round(value) >= 1000 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = value >= 100 || unit === 0 ? Math.round(value).toString() : value.toFixed(1);
  return `${text.replace(/\.0$/, "")} ${units[unit]}`;
}

/**
 * Bytes in the rail's 36px: four characters at most, a unit letter and no
 * space — "17G", "4.2G", "430M", "1.8T".
 */
export function compactBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "–";
  const units = ["B", "K", "M", "G", "T", "P"];
  let value = Math.max(0, n);
  let unit = 0;
  // Rounded, so 999.7 steps up a unit rather than printing as "1000".
  while (Math.round(value) >= 1000 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  // One decimal only while it fits and still says something.
  const text = value < 10 && unit > 0 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value).toString();
  return `${text}${units[unit]}`;
}

/**
 * How much a volume's free space moved across the points given — newest less
 * oldest of the points that carry it — and over how long, which is the window
 * only once the daemon has been up that long. Null with fewer than two, since
 * one reading has nothing to be a change from.
 */
export function freeChange(
  points: readonly DiskPoint[],
  id: string,
): { delta: number; spanMs: number } | null {
  let first: { at: number; free: number } | null = null;
  let last: { at: number; free: number } | null = null;
  for (const p of points) {
    const v = p.disk.find((d) => d.id === id);
    if (!v) continue;
    if (first === null) first = { at: p.at, free: v.free };
    last = { at: p.at, free: v.free };
  }
  if (!first || !last || last.at === first.at) return null;
  return { delta: last.free - first.free, spanMs: last.at - first.at };
}

/** Under this a change is noise: logs, a cache entry, the database's WAL. */
const STEADY_BYTES = 100 * 2 ** 20;

/** "1.2 GB less", "800 MB more", "steady" — free space's change as words. */
export function changeLabel(delta: number | null): string {
  if (delta === null) return "–";
  if (Math.abs(delta) < STEADY_BYTES) return "steady";
  return `${bytesLabel(Math.abs(delta))} ${delta < 0 ? "less" : "more"}`;
}

/** What lives on a volume, shortened past `max` names: "CodeToaster data,
 * codetoaster, pagetoaster +3". */
export function holdsLabel(holds: readonly string[], max = 3): string {
  if (holds.length <= max) return holds.join(", ");
  return `${holds.slice(0, max).join(", ")} +${holds.length - max}`;
}
