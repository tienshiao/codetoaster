---
type: Module
title: Federation across machines
description: One daemon (the hub) shows and drives the tasks of other daemons (peers) listed in ~/.codetoaster/peers.json; the hub is a protocol-blind tunnel (HTTP under /api/m/<peer>/, sockets at /terminal?machine=<peer>) and the browser opens one socket per machine and merges the task lists.
tags: [federation, remote, websocket, api, frontend, backend, multi-client]
level: project
status: draft
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-06T12:00:00Z }
sources:
  - id: peers
    resource: ../../src/lib/federation/peers.ts
    title: src/lib/federation/peers.ts
  - id: proxy
    resource: ../../src/api/federation.ts
    title: src/api/federation.ts
  - id: tunnel
    resource: ../../src/lib/federation/tunnel.ts
    title: src/lib/federation/tunnel.ts
  - id: machines
    resource: ../../src/frontend/machines.ts
    title: src/frontend/machines.ts
  - id: slices
    resource: ../../src/frontend/machine-slices.ts
    title: src/frontend/machine-slices.ts
  - id: pty-context
    resource: ../../src/frontend/PtyContext.tsx
    title: src/frontend/PtyContext.tsx
  - id: task-159
    resource: "../../backlog/tasks/task-159 - Federation-see-and-drive-tasks-on-other-machines-from-one-CodeToaster.md"
    title: "TASK-159 — Federation: see and drive tasks on other machines from one CodeToaster"
  - id: task-160
    resource: "../../backlog/tasks/task-160 - Authenticate-access-to-the-daemon.md"
    title: "TASK-160 — Authenticate access to the daemon"
---

# Federation across machines

A user running CodeToaster on several machines can open one of them (the
*hub*) and see and drive every machine's tasks from one tab. It is optional:
with no peers configured nothing changes, and no machine label is drawn.[^task-159]

## Configuration

`~/.codetoaster/peers.json` (or `--peers <path>`), read once at boot beside
`profiles.json`. A file that does not parse, or names a peer badly, twice, or
the same as this machine, fails the start naming the problem.[^peers] Only the
default path may be absent (federation off); a `--peers` path that does not
exist fails the start too. A peer may not be named `.` or `..`: the name is a
path segment in `/api/m/<name>/`, and a dot-segment folds away into this
machine's own `/api/`.

```json
{ "name": "laptop", "peers": [{ "name": "studio", "url": "http://studio.tailnet.ts.net:4000" }] }
```

`name` is this machine's label and defaults to the host name without `.local`.
Each peer must accept the Host in its URL: IP literals always pass its origin
guard, and a host name needs that peer's `--allowed-host`. Only the hub needs
federation code; peers run unmodified.

## The hub is a tunnel

The hub never parses or merges peer traffic.[^proxy][^tunnel]

* `GET /api/machines` answers `{ self, peers: [{ name }] }`, without URLs.
* `/api/m/<peer>/<rest>` is the peer's `/api/<rest>`: method, query and body
  streamed through, status and body passed back. The browser's `Origin`,
  `Sec-Fetch-*`, `Host`, `Referer` and `Cookie` are dropped, so the peer's
  guard admits it as it admits the CLI. It sits inside `guardApiRoutes` and
  outside `compressRoutes`: the peer already encoded the body for the browser.
  Unknown peer 404, a path leaving `/api/` 400, unreachable 502.
* `/terminal?machine=<peer>` is piped frame for frame to the peer's
  `/terminal`. Such a socket is never registered as a local client. Frames sent
  before the peer answers are queued (256 frames / 1 MiB); a peer that never
  answers or drops closes the browser's socket with 4502.

Because every browser gets its own socket to the peer, the peer sees it as an
ordinary client and [terminal size negotiation](/modules/terminal-size-negotiation.md)
needs nothing new.

## The browser merges

`PtyProvider` holds one socket and one PTY router per machine; the local one
opens at once, peers when `/api/machines` answers.[^pty-context] A
`MachineScope` around a task's shell makes `usePty()` resolve to that task's
machine, so terminals and panes are unchanged. `TaskContext` keeps one slice
per machine, stamps peer rows with `machine`, and merges them by recency
(which assumes the machines' clocks roughly agree).[^slices] The local machine
is `undefined` throughout, so the no-peers path is the old one.

`rootApi` and the task routes prefix `/api/m/<peer>` by looking the task or
project id up in a small registry.[^machines] Task and PTY ids are UUIDs, but
project ids are not unique across machines: every daemon has `general`. A peer
project id that matches a local one maps to local, and project actions name
their machine explicitly.

A peer that drops keeps its rows, dimmed and marked offline; its next snapshot
replaces them. Its `load` frames are ignored, so the rail meters stay this
machine's.

## Trust

The tunnel adds no authentication and inherits the daemons' model: anything
that can reach a daemon's port can drive it, because the origin guard only
stops browser pages, and a request with no `Origin` passes. Through the proxy
a browser on the hub reaches every route of every peer. Authentication is
TASK-160.[^task-160]

[^peers]: src/lib/federation/peers.ts
[^proxy]: src/api/federation.ts
[^tunnel]: src/lib/federation/tunnel.ts
[^machines]: src/frontend/machines.ts
[^slices]: src/frontend/machine-slices.ts
[^pty-context]: src/frontend/PtyContext.tsx
[^task-159]: TASK-159 Federation: see and drive tasks on other machines from one CodeToaster
[^task-160]: TASK-160 Authenticate access to the daemon
