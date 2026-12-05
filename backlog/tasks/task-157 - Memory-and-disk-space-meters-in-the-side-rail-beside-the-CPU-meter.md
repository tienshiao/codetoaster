---
id: TASK-157
title: Memory and disk space meters in the side rail beside the CPU meter
status: Done
assignee:
  - '@claude'
created_date: '2026-12-05T02:23:00Z'
updated_date: '2026-12-05T02:47:00Z'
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
- [x] #1 The rail foot shows memory used and disk free meters below the CPU meter, each live without a reload and labelled so the three are told apart
- [x] #2 On macOS memory used matches Activity Monitor's Memory Used (app + wired + compressed) and the meter flags high when the kernel reports memory pressure warn or critical; on Linux used is MemTotal - MemAvailable and high is 90% or more
- [x] #3 The memory card charts used % over the sampler's window and shows used of total, the app/wired/compressed/cached breakdown where available, swap used and pressure
- [x] #4 The disk meter shows free space on the fullest volume holding the data directory or a project and flags low under 10 GiB free; its card lists each volume with what lives there, free of total, and the change in free space over the window
- [x] #5 A failing or unavailable reader (FFI, /proc, a missing project path) never throws out of the sampler: that reading is absent and CPU sampling carries on
- [x] #6 Sampling stays cheap and bounded on the existing 2s tick and ring, one frame per client per tick, no new HTTP route
- [x] #7 High and low states are signalled without relying on colour alone, with v2 semantic tokens in light and dark
- [x] #8 Readers and parsers have unit tests with injected inputs, the socket test covers the new fields, and the meters and cards have rendering tests
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Wire types: LoadSample gains memory (total, used, pressure, swap, breakdown) and disk (id, holds, total, free per volume). 2. src/lib/machine-memory.ts: macOS host_statistics64 + sysctlbyname over bun:ffi (Activity Monitor Memory Used = app + wired + compressed; pressure from kern.memorystatus_vm_pressure_level), Linux /proc/meminfo, portable os.freemem fallback; pure parsers tested. 3. src/lib/disk-space.ts: stat dev grouping + statfs bavail; server.ts passes the data dir and project paths each tick. 4. LoadSampler takes memory/disk readers as options and catches a throwing one. 5. Frontend: percentPaths generalises loadPaths; meter-parts.tsx (RailMeter, Sparkline, UsageBar, PercentChart) shared by CPU, MemoryMeter, DiskMeter; captions CPU/MEM/DISK; high = pressure warn/critical (or 90% without a verdict), low = under 10 GiB free. 6. Tests: reader unit tests, sampler + socket tests, helper unit tests, render tests. 7. Verify on an isolated server and the compiled binary, wiki update, code review.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Probe 2026-12-04 (M1 Max, 64 GB, macOS, Bun 1.4.5): os.freemem gave 5.71 GB free (91% used) while Activity Monitor arithmetic over vm_stat gave 40.8 GB used (64%). host_statistics64 + sysctlbyname over bun:ffi read in ~10us per sample, interpreted and in a bun build --compile binary, and matched vm_stat field for field. Disk: statfs bavail matched df (432 MiB free at the incident, later 11-17 GB). Verified in Chrome on an isolated server (port 4611): CPU/MEM/DISK captions fit the 36px rail, memory card showed 43.8 of 64 GB with app/wired/compressed, cached, swap 5.6 of 7 GB, pressure Normal; disk card listed CodeToaster data, codetoaster, scratch-tmp on one volume, the unplugged project path was skipped, change read Steady over 82 s; dark mode read. Compiled binary (port 4612) pushed memory with breakdown and pressure. Review (/code-review high v2): 3 findings. Fixed: sync statSync/statfsSync on the main thread would freeze the daemon on a hung mount, now async with one read in flight per path and a 10 s stale cut-off (DiskSampler); byte labels could print 1000G/1000 GB, now step up a unit on the rounded value. Not changed: history frame repeats volume holds in each of 300 samples (~300 KB uncompressed with 20 projects), left because frame compression absorbs the repetition and changing it alters the socket format.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The right rail's foot now shows three captioned meters, CPU, MEM and DISK, from the one 2 s load sample. Memory is Activity Monitor's Memory Used (app + wired + compressed) read from host_statistics64 and sysctl over bun:ffi on macOS, because os.freemem counts the file cache as used (91% where Activity Monitor says 64%); Linux uses MemTotal - MemAvailable from /proc/meminfo. High memory is the kernel's pressure verdict (warn or critical) where given, else 90%. Its card charts used % over 10 min with used of total, the app/wired/compressed split, cached, swap and pressure. Disk is statfs available space on every volume holding the data directory or a project, read asynchronously with one read in flight per path, so a hung mount cannot stall the daemon. The rail shows the fullest volume's free space (17G, 432M) over a usage bar, and low is under 10 GiB. Its card lists each volume with what lives there, free of total, and how free space moved over the span measured. Readers never throw out of the sampler. No new route or frame type; LoadSample gains memory and disk. Verified in Chrome on an isolated server in light and dark, and from the compiled binary. Code review high: 3 findings, 2 fixed (blocking disk reads, 1000G labels), 1 left (history repeats volume names; compression absorbs it). Not verified: the low or high state in a real browser (render tests cover it), and Linux, whose memory figures were only tested on fixture text. typecheck clean, test:unit 2361/0, test:render 656/656.
<!-- SECTION:FINAL_SUMMARY:END -->
