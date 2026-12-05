---
id: TASK-157
title: Memory and disk space meters in the side rail beside the CPU meter
status: In Progress
assignee:
  - '@claude'
created_date: '2026-12-05T02:23:00Z'
updated_date: '2026-12-05T02:37:00Z'
labels:
  - frontend
  - backend
dependencies: []
priority: medium
ordinal: 160000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The right rail's foot has a live machine-wide CPU meter with a hover card (TASK-149). Memory and free disk space come up just as often: on 2026-12-04 the daemon died with SQLiteError 'database or disk is full' in stampActivity when the data volume reached 432 MiB free, and the log shows repeated daemon memory footprint warnings. Add a memory meter and a disk meter in the same style, fed by the same daemon-wide sampler and socket frames. On macOS os.freemem() counts only free+speculative pages (reads ~91% used where Activity Monitor says ~64%), so memory must come from host_statistics64 (Activity Monitor's Memory Used = app + wired + compressed) and kern.memorystatus_vm_pressure_level; Linux reads /proc/meminfo MemAvailable. Disk is the volume(s) holding the daemon's data directory and the registered projects, by statfs available blocks.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 The rail foot shows memory used and disk free meters below the CPU meter, each live without a reload and labelled so the three are told apart
- [ ] #2 On macOS memory used matches Activity Monitor's Memory Used (app + wired + compressed) and the meter flags high when the kernel reports memory pressure warn or critical; on Linux used is MemTotal - MemAvailable and high is 90% or more
- [ ] #3 The memory card charts used % over the sampler's window and shows used of total, the app/wired/compressed/cached breakdown where available, swap used and pressure
- [ ] #4 The disk meter shows free space on the fullest volume holding the data directory or a project and flags low under 10 GiB free; its card lists each volume with what lives there, free of total, and the change in free space over the window
- [ ] #5 A failing or unavailable reader (FFI, /proc, a missing project path) never throws out of the sampler: that reading is absent and CPU sampling carries on
- [ ] #6 Sampling stays cheap and bounded on the existing 2s tick and ring, one frame per client per tick, no new HTTP route
- [ ] #7 High and low states are signalled without relying on colour alone, with v2 semantic tokens in light and dark
- [ ] #8 Readers and parsers have unit tests with injected inputs, the socket test covers the new fields, and the meters and cards have rendering tests
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Wire types: LoadSample gains memory (total, used, pressure, swap, breakdown) and disk (id, holds, total, free per volume). 2. src/lib/machine-memory.ts: macOS host_statistics64 + sysctlbyname over bun:ffi (Activity Monitor Memory Used = app + wired + compressed; pressure from kern.memorystatus_vm_pressure_level), Linux /proc/meminfo, portable os.freemem fallback; pure parsers tested. 3. src/lib/disk-space.ts: stat dev grouping + statfs bavail; server.ts passes the data dir and project paths each tick. 4. LoadSampler takes memory/disk readers as options and catches a throwing one. 5. Frontend: percentPaths generalises loadPaths; meter-parts.tsx (RailMeter, Sparkline, UsageBar, PercentChart) shared by CPU, MemoryMeter, DiskMeter; captions CPU/MEM/DISK; high = pressure warn/critical (or 90% without a verdict), low = under 10 GiB free. 6. Tests: reader unit tests, sampler + socket tests, helper unit tests, render tests. 7. Verify on an isolated server and the compiled binary, wiki update, code review.
<!-- SECTION:PLAN:END -->
