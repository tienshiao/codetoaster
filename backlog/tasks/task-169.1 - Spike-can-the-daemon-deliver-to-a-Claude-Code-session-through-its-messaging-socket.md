---
id: TASK-169.1
title: >-
  Spike: can the daemon deliver to a Claude Code session through its messaging
  socket
status: Done
assignee:
  - '@claude'
created_date: '2026-12-14T16:44:00Z'
updated_date: '2026-12-14T19:39:00Z'
labels:
  - federation
  - agent
  - spike
dependencies: []
references:
  - https://code.claude.com/docs/en/cross-session-messaging.md
  - https://code.claude.com/docs/en/settings-reference#crosssessioninbound
  - https://code.claude.com/docs/en/hooks
parent_task_id: TASK-169
ordinal: 177000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
TASK-169 rests on Claude Code cross-session messaging, but the docs leave two things unstated: whether a message posted by a process that is not the session child (the CodeToaster daemon) wakes an idle session, and whether CLAUDE_CODE_MESSAGING_SOCKET actually reaches the hook environment of a session started with --settings. The design picks between the socket and the asyncRewake Stop-hook fallback on this result, so it is settled by experiment before any build work. Findings, the Claude Code version tested and any message framing or auth details belong in the task notes.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Recorded whether CLAUDE_CODE_MESSAGING_SOCKET (and the token variable) is present in the environment of a SessionStart hook in a CodeToaster-spawned task
- [x] #2 Recorded whether a message posted to that socket from an outside process starts a new turn in an idle session, and what crossSessionInbound setting that needs
- [x] #3 Recorded how a message posted mid-turn is received, and what the agent sees as its sender
- [x] #4 If the socket route fails, an asyncRewake Stop hook that exits 2 is tried the same way and its result recorded, including how the timeout re-arm behaves
- [x] #5 A recommendation for the delivery mechanism is written into TASK-169
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read the socket wire format out of the installed Claude Code binary (the docs give only the auth line). 2. Drive a real claude in a PTY the way CodeToaster does (Bun.spawn terminal + --settings with SessionStart/UserPromptSubmit/Stop/Notification hooks logging env and payload), model haiku, from a harness that is not a child of the session. 3. Post to the socket while idle and mid-turn; read hooks and transcript. 4. Probe sender fields and a bypassPermissions receiver with and without crossSessionInbound accept.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Tested on Claude Code 2.1.346, macOS. Harness (scratch, not committed): Bun.spawn with terminal and --settings, same shape as CodeToaster spawns a task; the posting process is the harness, never a child of the session.

Wire format: newline-delimited JSON on the Unix socket. Optional first line {"type":"auth","token":"<CLAUDE_CODE_MESSAGING_TOKEN>"} (not needed on macOS: every post here went without it and was delivered). Message line: {"type":"user","from":"<label>","message":{"role":"user","content":"<text>"}}. The socket sends nothing back; there is no ack. Found from the example embedded in the binary, the docs do not give it.

AC1: CLAUDE_CODE_MESSAGING_SOCKET and CLAUDE_CODE_MESSAGING_TOKEN are both set in the SessionStart hook env (and every later hook). The path is /tmp/cc-socks/<pid>.sock, so it changes on every start and resume; SessionStart re-reports it each time.

AC2: an idle session posted to from an outside process with no crossSessionInbound set and a prompting permission mode (auto) starts a new turn at once: UserPromptSubmit fires with prompt = the raw text, then Stop with the reply. With --dangerously-skip-permissions and no setting, the message is HELD: no turn, and a Notification hook fires with message "A message from another session needs your approval" (CodeToaster would show needs_attention). With crossSessionInbound "accept" in --settings the bypass session takes it at once. So CodeToaster must write crossSessionInbound into the task settings rather than inherit the permission-mode default.

AC3: mid-turn (agent inside a 12s Bash sleep) the message is queued and absorbed at the next tool result (transcript queue-operation reason absorbed_mid_turn) as a system reminder "Another Claude session sent a message while you were working"; the agent acted on it in the same turn. UserPromptSubmit also fires for it, with prompt = the raw text. Sender: transcript origin is {"kind":"peer","from":<top-level from field, else "unknown">,"verifiedPeerPid":<poster pid>}. Fields named sender, name or origin are ignored. The from value is NOT rendered into what the model reads: it sees "Another Claude session sent a message: <text>" plus a fixed peer-trust preamble, and is told to reply with SendMessage to the from= address, which a CodeToaster label is not. So CodeToaster must put sender and reply instructions in the text itself.

AC4: not exercised. The socket route did not fail, so the asyncRewake fallback was not needed. Docs also note identical repeats within a short window are dropped and per-sender rate limits apply in the receiver, so CodeToaster should put a message id in its header.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Spike answered: the CodeToaster daemon can deliver to a Claude Code task through the session messaging socket. Verified on 2.1.346 by driving real haiku sessions in a PTY with --settings hooks and posting from a non-child process: the socket path reaches the hook env; an idle session starts a turn, a busy one absorbs the message at its next tool result; a top-level from field names the sender in the transcript but is not shown to the model. A bypassPermissions task holds messages unless crossSessionInbound is accept in --settings. asyncRewake fallback not needed. Recommendation and wire format recorded in TASK-169. No code changed; the harness stayed in scratch.
<!-- SECTION:FINAL_SUMMARY:END -->
