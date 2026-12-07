---
id: TASK-159.3
title: 'Federation: terminal socket tunnel to peers'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-06T23:35:00Z'
updated_date: '2026-12-07T01:23:00Z'
labels:
  - federation
dependencies: []
parent_task_id: TASK-159
ordinal: 165000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Each machine's task list and terminals arrive over its own /terminal socket. The hub upgrades /terminal?machine=<name> and pipes it frame for frame to that peer, so the peer sees each browser as its own client and smallest-wins size negotiation keeps working.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A socket to /terminal?machine=<name> is piped both ways to the peer's /terminal, with frames sent before the peer answers buffered
- [x] #2 Closing either side closes the other
- [x] #3 Tunnel sockets never register as local clients or receive local frames
- [x] #4 Unknown machine and cross-origin upgrades are refused, with tests
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
/terminal?machine=<name> upgrades after the same-origin check with tunnel data on the socket; open/message/close short-circuit tunnel sockets away from taskManager and the load feed; a Bun client WebSocket to the peer's /terminal, frames buffered (bounded) until it opens, close propagated both ways. Tests with a stub peer socket server.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added src/lib/federation/tunnel.ts: /terminal?machine=<peer> upgrades after the same-origin check with a TerminalTunnel on WebSocketData; server.ts open/message/close hand tunnel sockets to it before any taskManager or load feed call. A Bun client WebSocket to the peer's /terminal, frames queued until it opens (256 frames or 1 MiB, else close 4503), 10s connect timeout, peer loss closes the browser socket with 4502, and either side closing closes the other. Verified by tunnel.test.ts, the e2e test through the real daemon, and in a browser: typing into a peer task reached the peer, a peer shell tab opened, and the peer counted the browser as its own client.
<!-- SECTION:FINAL_SUMMARY:END -->
