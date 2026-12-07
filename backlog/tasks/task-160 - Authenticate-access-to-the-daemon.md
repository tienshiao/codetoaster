---
id: TASK-160
title: Authenticate access to the daemon
status: To Do
assignee: []
created_date: '2026-12-07T00:30:00Z'
labels:
  - security
dependencies:
  - TASK-159
ordinal: 168000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The daemon's only guard is the Origin check in src/api/origin.ts, which stops a web page in the user's browser from driving it (CSRF, DNS rebinding) but nothing else: a request with no Origin header is accepted, so any process that can reach the port (anything on the LAN or tailnet when bound with --host) can create tasks, spawn agents and type into terminals. The user treats their tailnet and LAN as trusted today but wants authentication considered. Federation (TASK-159) makes this matter more, since a hub reaches peers as a non-browser client, so whatever scheme is chosen must cover hub-to-peer calls and sockets as well as browsers. Local callers (CLI, agent hook relay, loopback) must keep working.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A design decision records the scheme (e.g. pairing token plus session cookie for browsers, bearer token for CLI and hub) and what stays exempt
- [ ] #2 Off-loopback requests without valid credentials are refused when auth is enabled; loopback CLI and hook calls still work
- [ ] #3 A federation hub authenticates to peers over HTTP and the socket tunnel
- [ ] #4 Route tests cover refusal and acceptance
<!-- AC:END -->
