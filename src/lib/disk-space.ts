import { stat, statfs } from "fs/promises";
import type { DiskVolume } from "./xtmux/types";

/**
 * Free space where the daemon writes (TASK-157).
 *
 * Which volumes: the one holding the daemon's data directory — the database,
 * worktrees, uploads, and the volume that took the daemon down on 2026-12-04
 * when an `UPDATE` hit "database or disk is full" — and each one holding a
 * registered project, where agents build, test and fill scratch directories.
 * Paths on the same filesystem collapse into one volume, by device id.
 *
 * Free is statfs's available blocks: what an unprivileged process can still
 * write. On APFS that leaves out the purgeable space Finder counts as
 * available, which is right here: the kernel frees it under pressure, but
 * SQLite does not wait for that.
 *
 * Read off the main thread, never with the sync calls. A project on a
 * disconnected network share or a spun-down disk can make `stat` block for
 * seconds or for good, and on the daemon's one thread that would stall every
 * PTY, socket and route with it — the very failure a disk meter is there to
 * warn about. So each tick starts a read of every path that has none
 * outstanding and answers from what has come back: at most one read in flight
 * per path, so a hung one holds one worker and no more, and a path whose read
 * has been out longer than `staleMs` is left out rather than shown at a figure
 * it can no longer vouch for. A path that cannot be read at all (an unplugged
 * drive, a directory since deleted) is left out too, never thrown.
 */

export interface DiskRoot {
  path: string;
  /** How the card names it: "CodeToaster data", or the project's name. */
  label: string;
}

type Count = number | bigint;

export interface DiskCalls {
  stat(path: string): Promise<{ dev: Count }>;
  statfs(path: string): Promise<{ bsize: Count; blocks: Count; bavail: Count }>;
}

/** What one path's read came back with. */
export interface PathReading {
  dev: Count;
  bsize: Count;
  blocks: Count;
  bavail: Count;
}

const nodeCalls: DiskCalls = { stat, statfs };

/**
 * Readings as volumes: grouped by device, in the order first named, each
 * naming what lives there once. A filesystem reporting no size (some virtual
 * ones do) has nothing to say about free space and is left out.
 */
export function groupVolumes(
  readings: readonly { label: string; reading: PathReading }[],
): DiskVolume[] {
  const byDev = new Map<string, DiskVolume>();
  for (const { label, reading } of readings) {
    const id = String(reading.dev);
    const known = byDev.get(id);
    if (known) {
      if (!known.holds.includes(label)) known.holds.push(label);
      continue;
    }
    const bsize = Number(reading.bsize);
    const total = Number(reading.blocks) * bsize;
    if (!(total > 0)) continue;
    byDev.set(id, {
      id,
      holds: [label],
      total,
      free: Math.min(total, Math.max(0, Number(reading.bavail) * bsize)),
    });
  }
  return [...byDev.values()];
}

interface PathState {
  reading: PathReading | null;
  /** When the outstanding read began, or null with none out. */
  since: number | null;
}

export interface DiskSamplerOptions {
  calls?: DiskCalls;
  now?: () => number;
  /** A read out longer than this is taken as hung, and its path left out. */
  staleMs?: number;
}

export class DiskSampler {
  private readonly calls: DiskCalls;
  private readonly now: () => number;
  private readonly staleMs: number;
  private readonly paths = new Map<string, PathState>();

  constructor(
    private readonly roots: () => readonly DiskRoot[],
    options: DiskSamplerOptions = {},
  ) {
    this.calls = options.calls ?? nodeCalls;
    this.now = options.now ?? Date.now;
    this.staleMs = options.staleMs ?? 10_000;
  }

  /**
   * Start a read of every path with none outstanding, and answer with what
   * the reads so far have said. Synchronous and never blocking: the first
   * call answers with nothing, and each later one with the reads that have
   * landed since.
   */
  read(): DiskVolume[] {
    const roots = this.roots();
    const wanted = new Set(roots.map((r) => r.path));
    // A project removed is forgotten; a read still out for it lands in a
    // state nothing reads any more.
    for (const path of this.paths.keys()) if (!wanted.has(path)) this.paths.delete(path);

    const now = this.now();
    const readings: { label: string; reading: PathReading }[] = [];
    for (const { path, label } of roots) {
      let state = this.paths.get(path);
      if (!state) this.paths.set(path, (state = { reading: null, since: null }));
      if (state.since === null) this.start(path, state, now);
      const hung = state.since !== null && now - state.since > this.staleMs;
      if (state.reading && !hung) readings.push({ label, reading: state.reading });
    }
    return groupVolumes(readings);
  }

  private start(path: string, state: PathState, now: number): void {
    state.since = now;
    const done = (reading: PathReading | null) => {
      state.reading = reading;
      state.since = null;
    };
    // `then` rather than `await` in a try: a call that throws synchronously
    // (a fake, or a binding refusing its argument) is a failed read like any
    // other, not an exception out of the tick.
    Promise.resolve()
      .then(async () => {
        const { dev } = await this.calls.stat(path);
        const { bsize, blocks, bavail } = await this.calls.statfs(path);
        return { dev, bsize, blocks, bavail };
      })
      .then(done, () => done(null));
  }
}
