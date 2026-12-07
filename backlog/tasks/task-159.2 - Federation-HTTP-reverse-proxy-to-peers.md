---
id: TASK-159.2
title: 'Federation: HTTP reverse proxy to peers'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-06T23:35:00Z'
updated_date: '2026-12-07T01:27:00Z'
labels:
  - federation
dependencies: []
parent_task_id: TASK-159
ordinal: 164000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Every API call the UI makes for a peer's task or project must reach that peer. The hub forwards /api/m/<machine>/... to the configured peer's /api/... so the browser only ever talks to its own origin.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Requests under /api/m/<machine>/ are forwarded to the peer with method, query and body; status codes and bodies come back unchanged
- [x] #2 Browser Origin, Sec-Fetch-*, Host and cookie headers are not forwarded, so the peer's origin guard accepts the request
- [x] #3 Machine is resolved only from configured names; unknown machine is 404, unreachable peer is 502
- [x] #4 The proxy sits behind the hub's own origin guard
- [x] #5 Route tests through a real Bun.serve hub and a stub peer
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Route /api/m/:machine/* inside guardApiRoutes forwards to the configured peer's /api/*: streams body, strips host/origin/referer/cookie/sec-fetch-*/hop-by-hop, handles Bun fetch auto-decompression, passes status and body through; 404 unknown machine, 400 traversal, 502 unreachable. Route tests against a stub Bun.serve peer.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Code review saw 'a caller that asked for no coding gets none' fail once in 9 runs (JSON parse of a body starting 'not'). Not reproduced in 25 later runs of the four federation test files; no handler in them answers with such a text. Unexplained; suspect a server from another test outliving its test on a reused port.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added src/api/federation.ts: /api/m/<peer>/* forwards to the peer's /api/* for GET, POST, PUT, PATCH, DELETE and HEAD, streaming bodies both ways, with decompress false so the peer's encoding reaches the browser as is. Drops host, origin, referer, cookie, sec-fetch-* and hop-by-hop headers so the peer's origin guard admits it. Mounted inside guardApiRoutes and outside compressRoutes. 404 unknown machine, 400 for a path leaving /api/ (checked after Bun normalizes the URL, and per decoded segment), 502 unreachable. Verified with route tests against a stub peer and in a browser through a hub on 4610 to a peer on 4611. Follow-up from review, not done: no connect timeout, so a blackholed peer address hangs until the server idle timeout rather than answering 502.
<!-- SECTION:FINAL_SUMMARY:END -->
