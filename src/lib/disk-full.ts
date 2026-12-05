/**
 * A full disk is a condition, not a bug (TASK-158).
 *
 * The daemon died twice on `SQLiteError: database or disk is full`, thrown by
 * a recency stamp from inside a terminal's activity callback: nothing up the
 * stack catches there, and Bun ends the process on an uncaught throw from a
 * timer (and, on 1.3.9, from a PTY data callback too). One write that could
 * not be made took every live task down with it.
 *
 * So the writes the daemon makes outside any request — activity stamps, the
 * inferred agent state, hook grace, an agent's exit — catch this one class of
 * error, report it here and carry on without the write, and rethrow anything
 * else. A request's write is not swallowed: a route that lets the throw out
 * answers 507 instead (`routeError`), so the caller learns its change was not
 * saved.
 *
 * Not a process-wide `uncaughtException` handler. Bun only logs a throw from
 * a socket handler or a PTY callback today, and once a handler is installed
 * those reach it too, indistinguishable from the timer throws that are fatal:
 * a handler that exits on everything but a full disk would make them fatal,
 * and one that exits on nothing would stop real bugs from ending a broken
 * process.
 */

/** The codes that mean the disk could not take a write. SQLite says
 * `SQLITE_FULL` when it cannot grow the database or its WAL, and one of the
 * write-side `SQLITE_IOERR_*` (a failed write, fsync or truncate, a shared
 * memory file that could not grow) when the filesystem refused it underneath;
 * the filesystem itself says `ENOSPC`, or `EDQUOT` over a quota. Only the
 * write side: bun:sqlite reports the extended code, and a read, lock or
 * corruption error is not something freeing space fixes, so it is left to
 * throw as it always did. */
const DISK_FULL_CODES = new Set([
  "SQLITE_FULL",
  "SQLITE_IOERR_WRITE",
  "SQLITE_IOERR_FSYNC",
  "SQLITE_IOERR_DIR_FSYNC",
  "SQLITE_IOERR_TRUNCATE",
  "SQLITE_IOERR_SHMSIZE",
  "ENOSPC",
  "EDQUOT",
]);

/** Whether an error means the disk could not take a write. */
export function isDiskFull(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && DISK_FULL_CODES.has(code);
}

export interface DiskFullReporterOptions {
  now?: () => number;
  log?: (line: string) => void;
  /** At most one line per this long; the rest are counted into the next. */
  intervalMs?: number;
}

/**
 * Says so in the log, at most once a minute. Every PTY edge writes, so a full
 * disk under a busy agent would otherwise log several lines a second — to a
 * log on that same full disk.
 */
export class DiskFullReporter {
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly intervalMs: number;
  private lastLoggedAt = -Infinity;
  private missed = 0;

  constructor(options: DiskFullReporterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.error(line));
    this.intervalMs = options.intervalMs ?? 60_000;
  }

  /**
   * True when `err` is a full disk, which is now reported and the caller may
   * carry on without the write; false for anything else, which the caller
   * rethrows. `what` names the write that was lost, for the log.
   */
  absorb(err: unknown, what: string): boolean {
    if (!isDiskFull(err)) return false;
    const at = this.now();
    if (at - this.lastLoggedAt < this.intervalMs) {
      this.missed++;
      return true;
    }
    const message = err instanceof Error ? err.message : String(err);
    const more = this.missed > 0 ? ` (and ${this.missed} more since the last report)` : "";
    this.log(`Disk full: could not save ${what}${more}: ${message}. Carrying on without it; free some space.`);
    this.lastLoggedAt = at;
    this.missed = 0;
    return true;
  }
}

/** The daemon's one reporter, so the rate limit spans every writer. */
export const diskFull = new DiskFullReporter();

/** What a route answers when its write hit a full disk: 507 Insufficient
 * Storage, with an `error` the client can show as it shows any other. */
export function diskFullResponse(err: unknown): Response {
  const detail = err instanceof Error ? err.message : String(err);
  return Response.json(
    {
      error: `The disk is full, so the change was not saved (${detail}). Free some space and try again.`,
      kind: "disk-full",
    },
    { status: 507 },
  );
}

/** `Bun.serve`'s `error` callback: a route whose write hit a full disk says so
 * rather than answering a bare 500, and the daemon's log says so too, through
 * the same rate limit, since answering here stops Bun logging it. Anything
 * else answers nothing here, and Bun's own 500 (and its log line) stands.
 *
 * Only a throw that leaves the route reaches this. The routes that catch every
 * error themselves (create, resume, archive, evict) still answer their own 500,
 * carrying SQLite's "database or disk is full" as the error. */
export function routeError(err: unknown): Response | undefined {
  if (!diskFull.absorb(err, "a request's change")) return undefined;
  return diskFullResponse(err);
}
