import { statSync, statfsSync } from "fs";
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
 * Two syscalls a path every tick, around a microsecond each. A path that
 * cannot be read (a project on an unplugged drive, a directory since deleted)
 * is left out of that tick, never thrown.
 */

export interface DiskRoot {
  path: string;
  /** How the card names it: "CodeToaster data", or the project's name. */
  label: string;
}

export interface DiskCalls {
  stat(path: string): { dev: number | bigint };
  statfs(path: string): { bsize: number | bigint; blocks: number | bigint; bavail: number | bigint };
}

const nodeCalls: DiskCalls = { stat: statSync, statfs: statfsSync };

export function readVolumes(roots: readonly DiskRoot[], calls: DiskCalls = nodeCalls): DiskVolume[] {
  const byDev = new Map<string, DiskVolume>();
  for (const { path, label } of roots) {
    try {
      const id = String(calls.stat(path).dev);
      const known = byDev.get(id);
      if (known) {
        if (!known.holds.includes(label)) known.holds.push(label);
        continue;
      }
      const fs = calls.statfs(path);
      const bsize = Number(fs.bsize);
      const total = Number(fs.blocks) * bsize;
      // A filesystem reporting no size (some virtual ones do) has nothing to
      // say about free space.
      if (!(total > 0)) continue;
      byDev.set(id, {
        id,
        holds: [label],
        total,
        free: Math.min(total, Math.max(0, Number(fs.bavail) * bsize)),
      });
    } catch {
      // Unreadable this tick; the next one tries again.
    }
  }
  return [...byDev.values()];
}
