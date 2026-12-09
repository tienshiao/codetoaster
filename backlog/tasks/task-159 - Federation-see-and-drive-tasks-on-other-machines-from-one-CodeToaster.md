---
id: TASK-159
title: 'Federation: see and drive tasks on other machines from one CodeToaster'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-06T23:35:00Z'
updated_date: '2026-12-09T22:41:00Z'
labels:
  - federation
dependencies: []
ordinal: 162000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The user runs CodeToaster on several machines (reached over Tailscale or LAN) and keeps one browser tab per machine, which makes it hard to tell which machine a tab belongs to. One daemon (the hub) should show and drive the tasks of other daemons (peers), configured optionally; with no peers configured nothing changes. Design choice: the hub is a protocol-blind tunnel (sockets piped per machine, HTTP reverse-proxied under a machine prefix) and the browser merges machines, so peers need no new code and terminal size negotiation is untouched.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 With no peers configured the daemon and UI behave exactly as before
- [x] #2 With peers configured, one browser tab shows and drives tasks from every reachable peer alongside local ones
- [x] #3 Wiki documents the federation design and configuration
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Hub is a protocol-blind tunnel; the browser merges machines. 1) TASK-159.1 peers.json beside profiles.json, validated at boot; machine name defaults to host name; GET /api/machines returns self name and peer names. 2) TASK-159.2 /api/m/<name>/* reverse proxy inside guardApiRoutes; strips Origin, Sec-Fetch-*, Host, Cookie; drops content-encoding/length after Bun fetch decompresses; streams bodies; 404 unknown, 502 unreachable. 3) TASK-159.3 /terminal?machine=<name> upgraded with a tunnel discriminator in WebSocketData; open/message/close short-circuit tunnel sockets away from taskManager; upstream Bun WebSocket per tunnel, buffer until open, close both ways. 4) TASK-159.4 frontend: one socket + createPtyRouter per machine; TaskContext merges lists and stamps machine; machine registry maps task/project id to machine; rootApi and raw /api sites prefix /api/m/<name> for peers; usePty resolves the task's machine router; machine badge and offline state only when peers exist. 5) TASK-159.5 project dialog machine picker; composer profiles, directories, uploads, create target the project's machine; reveal hidden for peers; archived list merged. Peers need no new code, so only the hub needs the new binary. Token auth deferred: a bearer token on peer links adds nothing while the browser path to each daemon is open; real auth is a separate decision for the user.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Second review (high, against v2) found: merged task list rebuilt on the archived fetch, tripping the reorder guard (fixed); bare --peers and peers:null silently standalone (fixed). Left as follow-ups: one unreachable peer holds off the stored-layout sweep for every machine (needs layouts stamped with their machine); a deep link to a deleted task waits while /api/machines keeps failing (the hub serves that route itself, and treating failure as no peers would sweep peer layouts); the proxy has no connect timeout; peers.ts uses readFileSync at boot like profiles.ts.

After 159.5: a peer that is offline when the page loads is not shown at all (no rows, no offline marker) until it answers; only a peer that drops mid-session keeps its rows dimmed. Candidate follow-up: show an empty offline group per listed peer.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Federation is complete across 159.1-159.5. A daemon reaches peers listed in peers.json or found on Tailscale; the hub proxies /api/m/<peer>/ and tunnels /terminal?machine=<peer> without reading either, and the browser holds one socket per machine and merges their task lists. Tasks, terminals, diffs, files, history, uploads and lifecycle actions work on any machine, and projects and tasks can be created on a chosen one. With no peers the UI is unchanged (verified on a standalone server). Documented in wiki/modules/federation.md. Open follow-ups are in the notes above and in 159.5's summary; authentication is TASK-160.
<!-- SECTION:FINAL_SUMMARY:END -->
