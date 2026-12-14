---
id: TASK-169
title: Agents message other tasks, on this machine or a federated peer
status: To Do
assignee: []
created_date: '2026-12-14T16:44:00Z'
updated_date: '2026-12-14T19:39:00Z'
labels:
  - federation
  - agent
  - cli
dependencies: []
references:
  - src/cli/hook.ts
  - src/lib/agent/settings.ts
  - wiki/modules/federation.md
  - https://code.claude.com/docs/en/cross-session-messaging.md
  - https://code.claude.com/docs/en/hooks
ordinal: 176000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Tasks on different machines work on the same project, and some tickets can only be done on the machine with specific hardware, so their agents sometimes need to coordinate. Today an agent cannot reach another task at all. Delivery is the hard part: an idle agent runs nothing, so CLI polling never fires; typing into the PTY can collide with a human draft or answer a permission prompt; and a hook only fires while the agent is mid-turn. Claude Code cross-session messaging (v2.1.224+) gives each session a Unix socket (CLAUDE_CODE_MESSAGING_SOCKET, exported to hooks); a busy session reads a message between tool calls and an idle one starts a new turn with it. Because the socket is local, the recipient daemon delivers, and senders on other machines go through the existing /api/m/<peer>/ proxy. Messages put text from another machine into an agent context, and federation is unauthenticated until TASK-160, so this is a trust boundary. Fallback if the socket does not wake an idle session for an outside sender: a Stop hook with asyncRewake that exits 2 when a message arrives. Non-Claude profiles have neither socket nor hooks.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A CLI command run by an agent sends a message to a task on the same machine or on a named peer, with the sender task and machine identified from its environment
- [ ] #2 A message to a live Claude Code task reaches the agent whether it is mid-turn or idle at its prompt, without writing to its PTY
- [ ] #3 A message to a suspended task is kept and delivered when the task resumes
- [ ] #4 Each delivered message names its sender (task and machine) and says how to reply, and is framed as coming from another agent, not the operator
- [ ] #5 The operator can see a task inbound and outbound messages in the UI and can choose per task or project between auto-accept and hold-for-approval
- [ ] #6 A per-pair rate limit stops two agents from waking each other indefinitely
- [ ] #7 Behaviour for non-Claude profiles is decided and documented (send-only or gated PTY delivery)
- [ ] #8 Route tests cover the send and inbox endpoints including 400, 404 and peer forwarding; the federation wiki page documents messaging
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Delivery recommendation from TASK-169.1 (Claude Code 2.1.346): use the session messaging socket. (1) The hook relay reports CLAUDE_CODE_MESSAGING_SOCKET to the daemon on every SessionStart; it is per-process (/tmp/cc-socks/<pid>.sock) and changes on resume. (2) The recipient daemon writes one NDJSON line {"type":"user","from":"<machine>/<task>","message":{"role":"user","content":"<text>"}}; no auth line needed on macOS, no ack comes back. It wakes an idle agent (new turn) and reaches a busy one at its next tool result. (3) writeTaskSettings must set crossSessionInbound explicitly (accept, or hold for the operator-approval mode): unset, a bypassPermissions task holds every message and raises a Notification. (4) The model never sees the from field, and is told to answer with SendMessage, which cannot reach another machine, so the text CodeToaster sends must carry its own header: sender task and machine, a message id (identical repeats are dropped), and the codetoaster command to reply with. (5) A delivered message fires UserPromptSubmit with the raw text as prompt, so hook state goes busy as usual. asyncRewake fallback not needed. Still open: Windows (named pipe, auth required) and non-Claude profiles.
<!-- SECTION:NOTES:END -->
