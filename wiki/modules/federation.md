---
type: Module
title: Federation across machines
description: One daemon (the hub) shows and drives the tasks of other daemons (peers) listed in ~/.codetoaster/peers.json or found on the tailnet, and creates work on any of them; the hub is a protocol-blind tunnel (HTTP under /api/m/<peer>/, sockets at /terminal?machine=<peer>) and the browser opens one socket per machine and merges the task lists.
tags: [federation, remote, websocket, api, frontend, backend, multi-client]
level: project
status: draft
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-10T12:00:00Z }
sources:
  - id: peers
    resource: ../../src/lib/federation/peers.ts
    title: src/lib/federation/peers.ts
  - id: discovery
    resource: ../../src/lib/federation/discovery.ts
    title: src/lib/federation/discovery.ts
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
`profiles.json`. A file that does not parse, has an unknown key, or names a
peer badly or twice fails the start naming the problem.[^peers] Only the
default path may be absent (federation off); a `--peers` path that does not
exist fails the start too. A peer may not be named `.` or `..`: the name is a
path segment in `/api/m/<name>/`, and a dot-segment folds away into this
machine's own `/api/`.

```json
{ "name": "laptop", "peers": [{ "name": "studio", "url": "http://100.64.0.7:4000" }] }
```

`name` is this machine's label and defaults to the host name without `.local`.
Each peer must accept the Host in its URL: IP literals always pass its origin
guard, and a host name needs that peer's `--allowed-host`. A peer must also
listen beyond loopback (`--host`). Peers need no federation code of their own.

There is no fixed hub: the intended layout for a few machines is symmetric,
each daemon listing the others, so a browser always talks to the machine it is
on and reaches each other machine in one hop.

**One file for every machine.** An entry that *is* this machine is skipped, not
refused: one whose name matches this machine's, or whose URL is an IP literal
of one of this machine's own addresses at this daemon's port. With no
top-level `name`, the entry matched by address names this machine. Two entries
that are both this machine fail the start. So the same file, listing every
machine by its tailnet IP, can be copied everywhere.

**Tailscale discovery.** `"tailscale": true` (or `{ "port": n }`, default this
daemon's port; `false` is off) adds peers found on the tailnet.[^discovery]
Every 30s the daemon runs `tailscale status --json` (from
`CODETOASTER_TAILSCALE_BIN`, `PATH`, or the macOS app bundle), takes the online
`Peer` nodes owned by the same Tailscale user as `Self` (`UserID`; never a
`ShareeNode`) that have an IPv4, and pings `http://<ipv4>:<port>/api/ping`. A
node that answers is a peer named by its MagicDNS label and reached by IP, so
no `--allowed-host` is needed. Listed peers win a name or address clash. A
moved peer is re-pinged at its new address first. When this machine's name
came from the host name, discovery renames it to its own MagicDNS label, so
every machine calls it the same thing. Discovery that cannot run logs its
reason once and leaves listed peers working.

Found peers are kept in the database (`discovered_peers`) and listed again at
the next boot before any sweep, shown offline until they answer. Otherwise a
restart would list them only once re-found, and a browser reading the shorter
list as complete would drop the stored layouts of their tasks. A found peer is
forgotten only when no node of its name, online or not, has been on the
tailnet for three successful readings in a row: one reading taken before
`tailscaled` has its netmap must not forget everything.

The peer list is therefore live (`LiveFederation`): the proxy, the tunnel and
`/api/machines` read it per request, and a change sends a bare
`{ type: "machines" }` frame to this daemon's own socket clients, which ask
`/api/machines` again.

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

Task and PTY ids are UUIDs, so a task's machine is looked up by id in a small
registry. Project ids are not unique across machines (every daemon has
`general`), so a project always carries its machine:[^machines]
`projectRoot(id, machine)`, a root id of `project:<id>@<machine>` for a peer
and the unchanged `project:<id>` locally (stored view state needs no
migration), and a project key `<id>@<machine>` in the composer's selection and
`?project=`. `rootApi` prefixes `/api/m/<peer>` from the root.

Creating work happens on the chosen machine. The project dialog has a machine
picker when there are peers (offline ones cannot be chosen; locked when
editing) and browses that machine's directories. The composer lists every
machine's projects as `name · machine` and creates the task, fetches agent
profiles, `@` paths and uploads on the project's machine. Reveal in Finder is
hidden for a peer's task or project, since it would open Finder on the other
machine's screen. An offline peer's project keeps only Delete.

With peers, every task row names its machine, this machine's included, at
the end of the row's second line under the age.[^task-164] It shares that line
with the preview and never the title's: as a column beside the age it was as
wide as its widest line, and cut every title short. A row with no preview
gains a second line for it.

With peers, a laptop button beside the archived toggle narrows the list to
this machine: peers' rows (archived ones too), their project headers and their
unclaimed checkouts are hidden until it is turned off.[^task-166] It is a
sidebar setting, persisted with grouping and the archived toggle. With no
peers there is no button, and a stored setting filters nothing.

A peer that drops keeps its rows, dimmed and marked offline (the label reads
`<name> · offline`, and a long name truncates without taking the mark with
it); its next snapshot replaces them.

Each peer's daemon samples its own box and its `load` frames come down that
peer's socket like any other. The browser keeps one load store per machine
(`systemLoadOf`), and the rail's meters show the machine of the task on screen,
or at the composer the chosen project's machine (TASK-162). Once there are
peers each card's heading and each meter's accessible name say whose figures
they are ("System load · air"), this machine included; a peer's drop empties
its meters only.

## Trust

The tunnel adds no authentication and inherits the daemons' model: anything
that can reach a daemon's port can drive it, because the origin guard only
stops browser pages, and a request with no `Origin` passes. Through the proxy
a browser on the hub reaches every route of every peer. Authentication is
TASK-160.[^task-160] Discovery adopts only the same Tailscale user's devices,
so on a tailnet shared by several users another user's daemon is not found
(it can still be reached directly, as before).

[^peers]: src/lib/federation/peers.ts
[^discovery]: src/lib/federation/discovery.ts
[^proxy]: src/api/federation.ts
[^tunnel]: src/lib/federation/tunnel.ts
[^machines]: src/frontend/machines.ts
[^slices]: src/frontend/machine-slices.ts
[^pty-context]: src/frontend/PtyContext.tsx
[^task-159]: TASK-159 Federation: see and drive tasks on other machines from one CodeToaster
[^task-160]: TASK-160 Authenticate access to the daemon
[^task-164]: TASK-164 Federation: the task row's machine label moves to the second line, under the age
[^task-166]: TASK-166 Sidebar toggle to show this machine's tasks only
