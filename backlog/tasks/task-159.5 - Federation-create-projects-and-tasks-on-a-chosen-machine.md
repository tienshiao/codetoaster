---
id: TASK-159.5
title: 'Federation: create projects and tasks on a chosen machine'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-06T23:36:00Z'
updated_date: '2026-12-09T22:41:00Z'
labels:
  - federation
  - frontend
dependencies: []
parent_task_id: TASK-159
ordinal: 167000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Creating work involves machine-local things: the directory picker, attachment uploads, agent profiles, and the project itself. They must target the machine the work will run on, and actions that act on the peer's desktop (reveal in Finder) must not pretend to act locally.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Creating a project lets the user pick the machine; new tasks run on their project's machine
- [x] #2 Directory browsing, profiles and uploads in the composer and project dialog use the target machine
- [x] #3 Reveal-in-Finder for a peer task is hidden or labelled as acting on the peer
- [x] #4 Archived task listing covers every machine
- [x] #5 One peers.json can be copied to every machine: the entry naming this machine (by name, or by a URL on one of this machine's own addresses and port) is skipped instead of refused, and gives this machine its name
- [x] #6 peers.json can turn on Tailscale discovery: online nodes from tailscale status --json that answer /api/ping on the configured port become peers, named by their MagicDNS label and reached by their 100.x address; static peers work alongside
- [x] #7 Discovery probes only the user's own tailnet nodes, never nodes shared in from other tailnets
- [x] #8 Discovered peers stay current while the daemon runs: a machine that comes online later appears in open browsers without a reload, and one that goes away shows offline
- [x] #9 Discovery that cannot run (no tailscale CLI, logged out) says so once in the log and leaves static peers working; the CLI is found on PATH or in /Applications/Tailscale.app
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Server (lib/federation, api/federation.ts, server.ts): 1. Shared peers.json: an entry naming this machine, by name or by an IP-literal URL on one of this machine's addresses and its port, is skipped instead of refused and names this machine when the file does not; more than one such entry is refused. 2. A tailscale key (true or {port}) turns on discovery: tailscale status --json every 30s, online non-shared nodes with a 100.x address whose /api/ping answers become peers named by their MagicDNS label; static peers win a name clash; found peers stay for the daemon's lifetime. CLI from PATH or the macOS app bundle, overridable for tests; unavailable is logged once. 3. The peer list is live: findPeer, /api/machines and the tunnel read the current list; a change broadcasts a bare machines frame to every local socket. Frontend: 4. A machines frame on this machine's socket refreshes the list. 5. projectRoot and rootId carry the machine so peer projects with repeated ids do not share caches, view state or stored selection. 6. createProject and updateProject take the machine; the project dialog picks it when there are peers and browses that machine's directories. 7. The composer offers every machine's projects, creates on the project's machine with the machine passed explicitly, and its profiles, directories and uploads ask that machine. 8. Reveal in Finder hidden for peer tasks; New task in and project settings work for peer projects. AC#4 was already met by 159.4 (loadArchivedTasks asks every online peer). 9. Verify hub plus peer in a browser, code review, wiki.

10. Review follow-ups: found peers kept in the DB (discovered_peers) and listed at boot, forgotten only after 3 successful readings without their node; discovery adopts only nodes with Self's UserID; with discovery on and no name given, this machine takes its own MagicDNS label.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Scope added 2026-12-09 at the user's request: a shared peers.json and Tailscale discovery, for a desktop and two roaming laptops all on one tailnet, each running its own daemon with the other two as peers (symmetric mesh, no central hub). Starting points: /api/machines is built once at boot from a static body (api/federation.ts machinesRoutes) and the frontend fetches it once, so discovery needs a live peer list on the server and a push or poll in PtyProvider. /api/ping exists in old builds, so it is a safe probe. Probe by 100.x IP so no --allowed-host is needed. A static peer of the same name as a discovered one wins. Unrelated to discovery but needed for AC#1: projectRoot and rootId must carry the machine, since project ids such as general repeat across machines and would otherwise share cache, view state and stored selection.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
One CodeToaster can now create work on any machine, and machines find each other on Tailscale. Server: an entry in peers.json that is this machine (by name, or IP and port) is skipped, so one file can be copied everywhere; "tailscale": true|{port} turns on discovery (tailscale status --json every 30s; online nodes owned by the same Tailscale user that answer /api/ping become peers named by their MagicDNS label, reached by IP); found peers persist in discovered_peers and are forgotten only after three readings without their node; a host-derived machine name is replaced by the machine's own MagicDNS label; the peer list is live and a {type:machines} frame tells browsers to re-read /api/machines. Browser: project roots and keys carry the machine (local ids unchanged); the project dialog has a Machine picker when there are peers; the composer lists every machine's projects as name · machine and creates tasks, fetches profiles, @ paths and uploads on that machine; peer projects get New task, settings and delete; Reveal in Finder is hidden for peer roots; a machines frame refreshes the list. Review (/code-review --fix): 8 findings; fixed a composer stuck on a stale machine key, silent project saves to a disconnected peer, submit to an offline peer, and overlapping machine-list requests; then fixed the two skipped important ones (restart forgetting found peers, adopting other users' devices) plus an empty-netmap grace. Left: a self entry skipped silently, discovery stopped only on /api/shutdown. Verify: hub with a fake tailscale CLI, a discovered peer and a listed one, in Chrome. Self renamed to desk; studio found, a same-address node of another user ignored; sidebar rows and project groups labelled per machine; composer created a task on studio and fetched studio's profiles; project created on air (confirmed in air's DB) with directories browsed on air; Show in Finder offered for desk's task, not studio's; air stopped showed air · offline; a no-peers server showed no labels or picker; a fresh hub showed studio without reload once it came up; no console errors. Tests: 2540 unit, 697 render, typecheck clean. Real tailscale status checked: UserID is a number. Follow-up: a peer offline when the page loads is not shown at all until it answers (pre-existing from 159.4). Composer uploads through /api/m/<peer>/uploads are covered by render tests only.
<!-- SECTION:FINAL_SUMMARY:END -->
