---
id: TASK-158
title: A full disk no longer kills the daemon
status: Done
assignee:
  - '@claude'
created_date: '2026-12-05T03:58:00Z'
updated_date: '2026-12-05T04:20:00Z'
labels:
  - bug
  - server
dependencies: []
priority: high
ordinal: 161000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The daemon died twice (logs on Bun 1.3.9 and 1.4.4, the second on 2026-12-04) on SQLiteError "database or disk is full" thrown from stampActivity inside a terminal activity callback. Nothing catches a throw there, and Bun exits on an uncaught exception from a timer (and, on 1.3.9, from a PTY data callback), so one failed recency write took every live task down with it. A full disk is a condition to report and survive, not a bug. HTTP routes already answer 500 on a throw, but with no hint that the disk is the cause.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A write the daemon makes outside any request (activity stamps, inferred agent state, hook grace, agent exit) that fails because the disk is full is logged and skipped, and the daemon keeps running
- [x] #2 The activity frame still goes out when its stamp could not be written, without a rankAt
- [x] #3 Any other exception from those writes still propagates as before
- [x] #4 The disk-full log line is rate-limited so a full disk does not flood the log, which sits on that same disk
- [x] #5 An HTTP route that throws because the disk is full answers 507 with a JSON error saying so
- [x] #6 Tests cover the error classification, the rate limit, the activity path with a store that fails as full, and the 507 route answer
- [x] #7 Verified against a server whose database sits on a filled volume
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. src/lib/disk-full.ts: isDiskFull (SQLITE_FULL, SQLITE_IOERR*, ENOSPC, EDQUOT) and a rate-limited reporter (clock injected) that answers whether it handled an error. 2. Guard the writes made outside a request: stampActivity (no rankAt on failure, rank cache unset), inferState, the hook-grace timer, the agent exit handler. Other errors rethrow. No process-level handler: once installed, socket and PTY callback throws that Bun only logs today would route into it and could not be told apart from timer throws. 3. Bun.serve error callback answers 507 JSON for a disk-full throw from any route, falling back to the default 500 otherwise. 4. Tests, wiki, verify on a small filled disk image.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Probed Bun 1.4.5: an uncaught throw from a timer exits the process; from a WebSocket handler, a PTY data/onExit callback, an fs.watch listener, or an unhandled rejection it is logged and the process goes on; a route throw is a 500 and Bun.serve's error callback sees it, sync or async. The 1.3.9 crash had the PTY data callback outermost, so that one was fatal there. No process-wide uncaughtException handler: once installed it receives the socket and PTY throws too, so it would either make them fatal or keep a process running after a real bug. Guarded writes: stampActivity, wakeOnInput, inferState, the hook-grace relabel, the agent exit handler, and (from review) the hook route's catch-all, which logged once per hook. isDiskFull is SQLITE_FULL, the write-side SQLITE_IOERR codes (WRITE, FSYNC, DIR_FSYNC, TRUNCATE, SHMSIZE), ENOSPC, EDQUOT; review narrowed it from any IOERR. Routes with their own catch-all (create, resume, archive, evict) still answer 500 with the SQLite message; the 507 is for routes that let the error out, such as rename.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
A full disk no longer kills the daemon. Background writes (activity stamps, input wake, inferred state, hook grace, agent exit, hook route) absorb a full-disk error through src/lib/disk-full.ts, log at most one line a minute, and rethrow anything else. The activity frame still goes out, without rankAt. Bun.serve's error callback answers 507 with a disk-full JSON error for a route that lets the error out. Tests: classification against a real SQLITE_FULL, the rate limit, each background path with a store failing as full (5 of 6 fail against the old code), the 507 and hook 204 through a real Bun.serve. Verified with --db on a filled 20 MB disk image: the fixed server kept the terminal working, logged once and answered the rename 507; the unfixed one died with the original stack from pty.ts's idle timer. Code review: important finding (every SQLITE_IOERR counted as full) fixed; nits fixed (hook route log flood, route full-disk not logged, bare sleep in a test, doc overclaiming 507); a test that could pass without asserting removed. Left: catch-all routes answer 500 not 507; a failed exit write leaves agent_state as it was; per-keystroke retries while full; boot writes are unguarded, so a daemon cannot restart on a full disk. bun run test 2377 + 656 pass, typecheck clean. hooks.test.ts 'a body that is not a payload' failed once in about ten runs together with the new tests, never alone; it compares a live shell task's row before and after, a race separate from this change.
<!-- SECTION:FINAL_SUMMARY:END -->
