---
type: Gotcha
title: A throw from a timer ends the daemon, and a full disk throws
description: Bun exits on an uncaught throw from a timer callback, so a SQLite write that fails because the disk is full, made from the PTY's idle timer, took every live task down; writes made outside a request now absorb a full disk, and routes answer 507.
tags: [gotcha, bun, sqlite, disk, pty]
level: project
status: draft
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-05T04:30:00Z }
sources:
  - id: disk-full
    resource: ../../src/lib/disk-full.ts
    title: src/lib/disk-full.ts
  - id: activity
    resource: ../../src/lib/tasks/activity.ts
    title: src/lib/tasks/activity.ts
  - id: terminals
    resource: ../../src/lib/tasks/terminals.ts
    title: src/lib/tasks/terminals.ts
  - id: server
    resource: ../../src/server.ts
    title: src/server.ts
  - id: tests
    resource: ../../src/lib/tasks/disk-full.test.ts
    title: src/lib/tasks/disk-full.test.ts
  - id: task-158
    resource: "../../backlog/tasks/task-158 - A-full-disk-no-longer-kills-the-daemon.md"
    title: "TASK-158 — A full disk no longer kills the daemon"
---

# Symptom

The daemon exits with `SQLiteError: database or disk is full` and a stack through `store.update ← stampActivity`, and every live task is suspended on the next start. The log holds it twice: once on Bun 1.3.9 with `data` (the PTY's output callback) as the outermost frame, once on 1.4.4 on 2026-12-04, when the data volume was down to 432 MiB.[^task-158]

# Cause

Two facts together.

* **Every PTY edge writes.** The rising edge, in the PTY's `data` callback, and the falling edge, in the 300 ms idle timer in `pty.ts`, both stamp `last_active_at` through `stampActivity`. So on a full disk the next burst of output from any terminal makes a write that fails.[^activity]
* **Which throws Bun survives depends on where they come from.** Probed on Bun 1.4.5: an uncaught throw from a timer callback ends the process (exit 1). One from a WebSocket handler, a PTY `data` or `onExit` callback, or an `fs.watch` listener is logged and the process goes on, and so is an unhandled rejection. On 1.3.9 a throw from the PTY `data` callback was fatal too. A route's throw becomes a 500.[^task-158]

Reproduced with the database on a filled 20 MB disk image: a shell task's output burst killed the unfixed daemon from `pty.ts`'s idle timer, with the same stack as the log.[^task-158]

# Rule

A full disk is a condition to report and survive, not a bug. `src/lib/disk-full.ts` holds the rule:[^disk-full]

* `isDiskFull(err)`: `SQLITE_FULL`, the write-side `SQLITE_IOERR_*` (`WRITE`, `FSYNC`, `DIR_FSYNC`, `TRUNCATE`, `SHMSIZE`), `ENOSPC` or `EDQUOT`. bun:sqlite reports the extended code, so a read, lock or corruption error is not mistaken for a full disk and still throws.
* **Writes made outside a request** absorb it through `diskFull.absorb(err, what)`, skip the write, and rethrow anything else. These writes are the activity stamp, the rank moved by typing, the inferred agent state, the hook-grace relabel and the agent's exit. An activity frame whose stamp failed still goes out, without `rankAt`, and no rank is cached that the row lacks. A keystroke has already reached the terminal before its rank write is tried.[^activity][^terminals]
* **The log line is rate-limited** to one a minute, with a count of what it held back. Every edge writes, and the log sits on the same full disk.[^disk-full]
* **A route's write is not swallowed.** `Bun.serve`'s `error` callback (`routeError`) answers 507 `{ error, kind: "disk-full" }` for a full disk, logged through the same rate limit, and nothing for anything else, which keeps Bun's own 500. The client's `request` helper already toasts a route's `error`. Only a throw that leaves the route gets there: create, resume, archive and evict catch every error themselves and answer their own 500 with SQLite's message. The hook route answers 204 whatever happens, and logs a full disk through the reporter, since an agent hooks every tool call.[^server]

**No process-wide `uncaughtException` handler.** Once one is installed, the WebSocket, PTY-callback and watcher throws that Bun only logs today reach it too, and nothing there says where they came from. A handler that exits on everything but a full disk would make those fatal. One that exits on nothing would leave a broken process running after a real bug. Guard each write instead. A new write from a timer or a PTY callback needs the same `absorb` around it.[^disk-full]

`src/lib/tasks/disk-full.test.ts` drives each path with a store whose `update` throws `SQLITE_FULL`. Against the unfixed code, five of its six tests fail; the sixth checks that any other error still propagates.[^tests]

# Related

The rail's disk meter warns before this point: [System load sampler and rail meters](/modules/system-load.md) flags a volume under 10 GiB free.

[^disk-full]: src/lib/disk-full.ts
[^activity]: src/lib/tasks/activity.ts
[^terminals]: src/lib/tasks/terminals.ts
[^server]: src/server.ts
[^tests]: src/lib/tasks/disk-full.test.ts
[^task-158]: TASK-158 — A full disk no longer kills the daemon
