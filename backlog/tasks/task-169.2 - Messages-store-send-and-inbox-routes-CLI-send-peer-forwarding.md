---
id: TASK-169.2
title: 'Messages: store, send and inbox routes, CLI send, peer forwarding'
status: To Do
assignee: []
created_date: '2026-12-14T19:53:00Z'
labels:
  - federation
  - agent
  - cli
  - api
dependencies: []
references:
  - src/api/federation.ts
  - src/cli/commands.ts
  - src/lib/db.ts
  - wiki/modules/federation.md
parent_task_id: TASK-169
ordinal: 178000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Agents need a way to address another task, on this machine or a federated peer, and the operator needs a record of what was said. This subtask is the transport and record only; getting the text into a live agent is TASK-169.3. Sending from an agent goes through the local daemon, which forwards to a peer through the existing /api/m/<peer>/ proxy, because only the daemon owning a task can reach its session socket (a Unix socket, local only). Sender identity comes from CODETOASTER_TASK_ID and this machine name, never from the caller. To pick a target, an agent also needs to list tasks on other machines, which the CLI ls cannot do today. Federation is unauthenticated until TASK-160, so anything that can reach a daemon can send.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Messages persist in SQLite (sender task and machine, recipient task, text, created time, delivery state) through a migration in lib/db.ts
- [ ] #2 A route accepts a message for a task on this daemon and answers 400 for a bad body, 404 for an unknown task, and 429 when the per-sender-and-recipient rate limit is exceeded
- [ ] #3 A route lists a task inbound and outbound messages
- [ ] #4 codetoaster send <task> [--machine <peer>] <text> run inside a task sends with the sender filled in from the environment, and a task is addressed by id or id prefix as kill does
- [ ] #5 codetoaster ls can list the tasks of a named peer, or of every machine, so an agent can find a target
- [ ] #6 A message for a peer task reaches the peer daemon through the federation proxy and is stored there; an unknown or unreachable peer is a clear CLI error
- [ ] #7 Route tests through a real Bun.serve cover the happy path, 400, 404, 429 and peer forwarding; CLI help lists send
<!-- AC:END -->
