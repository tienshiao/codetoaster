import { test, expect, describe } from "bun:test";
import {
  transitionFor,
  isHookPayload,
  compactTriggerOf,
  endsCompaction,
  hasBackgroundWork,
  backgroundIdsOf,
} from "./hook-state";

// The payloads captured live in the Phase 0 spike (docs/v2-architecture.md
// §4.2), kept verbatim so a future Claude Code that changes their shape shows
// up here rather than as a task list that quietly stops moving.
const SESSION_START = {
  session_id: "1fc1aaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  transcript_path: "~/.claude/projects/-Users-me-proj/1fc1.jsonl",
  cwd: "/Users/me/proj",
  hook_event_name: "SessionStart",
  source: "startup",
};
const STOP = {
  session_id: "1fc1aaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  hook_event_name: "Stop",
  last_assistant_message: "pong",
  permission_mode: "auto",
  effort: { level: "high" },
};
// Captured from Claude Code 2.1.330 (TASK-145): the `Stop` that ends a turn
// which launched a background agent, and the one that ends the turn Claude Code
// starts when that agent reports back. Trimmed of paths, otherwise verbatim.
const STOP_WITH_BACKGROUND = {
  session_id: "dd7433f6-1047-4bfe-a2f9-bb84e169508c",
  prompt_id: "efdfbb03-5a4b-425d-bb07-8a976ccddecf",
  permission_mode: "auto",
  effort: { level: "medium" },
  hook_event_name: "Stop",
  stop_hook_active: false,
  last_assistant_message: "LAUNCHED",
  background_tasks: [
    {
      id: "a0eb27981c7ea1f6c",
      type: "subagent",
      status: "running",
      description: "Run sleep 25 in background",
      agent_type: "general-purpose",
    },
  ],
  session_crons: [],
};
const STOP_AFTER_BACKGROUND = {
  session_id: "dd7433f6-1047-4bfe-a2f9-bb84e169508c",
  prompt_id: "94dea48f-1bbf-47b3-b0d2-1359cc03871e",
  permission_mode: "auto",
  effort: { level: "medium" },
  hook_event_name: "Stop",
  stop_hook_active: false,
  last_assistant_message: "FINISHED",
  background_tasks: [],
  session_crons: [],
};
const SESSION_END = {
  session_id: "1fc1aaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  hook_event_name: "SessionEnd",
  reason: "other",
};

describe("transitionFor", () => {
  test("SessionStart records the conversation and brings the task live", () => {
    const update = transitionFor(SESSION_START, 1000);

    expect(update).toEqual({
      agent_session_id: SESSION_START.session_id,
      transcript_path: SESSION_START.transcript_path,
      agent_state: "idle",
      lifecycle: "live",
      last_active_at: 1000,
      // Restamped: the value in the column belongs to the conversation that
      // just ended, and leaving it would make a freshly cleared session look
      // like it had been idle for however long the last one was.
      idle_since: 1000,
    });
  });

  test("UserPromptSubmit is the only thing that means busy", () => {
    expect(transitionFor({ hook_event_name: "UserPromptSubmit" }, 5)).toEqual({
      agent_state: "busy",
      last_active_at: 5,
    });
  });

  test("Stop stores the reply as the card preview and stamps idle_since", () => {
    expect(transitionFor(STOP, 42)).toEqual({
      agent_state: "idle",
      last_message: "pong",
      idle_since: 42,
      last_active_at: 42,
    });
  });

  // `Stop` is the end of the turn, not of the work: a background agent the
  // turn launched is still running in the same process (TASK-145).
  test("Stop with background work still running is background, not idle", () => {
    expect(transitionFor(STOP_WITH_BACKGROUND, 42)).toEqual({
      agent_state: "background",
      last_message: "LAUNCHED",
      // Stamped all the same: it is what the harvester's cap counts from.
      idle_since: 42,
      last_active_at: 42,
    });
  });

  test("the Stop after the background work reports back is idle again", () => {
    expect(transitionFor(STOP_AFTER_BACKGROUND, 99)).toMatchObject({
      agent_state: "idle",
      idle_since: 99,
    });
  });

  test("Stop with nothing to quote leaves the last message alone", () => {
    const update = transitionFor({ hook_event_name: "Stop" }, 42)!;
    expect(update).not.toHaveProperty("last_message");
    expect(update.agent_state).toBe("idle");
  });

  test("Notification is what the task list is for", () => {
    expect(transitionFor({ hook_event_name: "Notification" }, 1)!.agent_state)
      .toBe("needs_attention");
  });

  test("PreCompact is cosmetic but visible", () => {
    expect(transitionFor({ hook_event_name: "PreCompact" }, 1)!.agent_state)
      .toBe("compacting");
  });

  test("SessionEnd ends the task when the process is actually going away", () => {
    expect(transitionFor(SESSION_END, 1)!.agent_state).toBe("exited");
    for (const reason of ["logout", "prompt_input_exit"]) {
      expect(transitionFor({ hook_event_name: "SessionEnd", reason }, 1)!.agent_state)
        .toBe("exited");
    }
  });

  // The one that would strand a task: /clear fires SessionEnd on the old id
  // before SessionStart brings the new one. Treating that as an exit flickers
  // every /clear through "dead", and leaves the task there for good if the
  // SessionStart never arrives.
  test("SessionEnd from a /clear or a resume is not an exit", () => {
    expect(transitionFor({ hook_event_name: "SessionEnd", reason: "clear" }, 1)).toBeUndefined();
    expect(transitionFor({ hook_event_name: "SessionEnd", reason: "resume" }, 1)).toBeUndefined();
    // A reason we have never seen is not an exit either: a task that is still
    // running must not be marked dead by a word we do not recognise.
    expect(transitionFor({ hook_event_name: "SessionEnd", reason: "teleported" }, 1)).toBeUndefined();
    expect(transitionFor({ hook_event_name: "SessionEnd" }, 1)).toBeUndefined();
  });

  test("/clear keeps the task and swaps the conversation underneath it", () => {
    // SessionEnd on the old id changes nothing...
    expect(transitionFor({ hook_event_name: "SessionEnd", reason: "clear" }, 1)).toBeUndefined();
    // ...and the SessionStart that follows carries a NEW session_id, which
    // simply overwrites the field. The task's identity is ours.
    const restarted = transitionFor(
      { hook_event_name: "SessionStart", source: "clear", session_id: "new-id" },
      2,
    )!;
    expect(restarted.agent_session_id).toBe("new-id");
    expect(restarted.lifecycle).toBe("live");
  });

  // Auto-compaction fires mid-turn, so the SessionStart that follows it is not
  // a session coming up idle — the agent is still generating. Reporting `idle`
  // here made the card read "done, waiting for you" until Stop landed, and
  // stamped an idle_since the harvester would suspend the task from.
  test("SessionStart from a compaction reports liveness without ending the turn", () => {
    const update = transitionFor(
      {
        hook_event_name: "SessionStart",
        source: "compact",
        session_id: SESSION_START.session_id,
        transcript_path: SESSION_START.transcript_path,
      },
      1000,
    )!;
    expect(update).toEqual({
      agent_session_id: SESSION_START.session_id,
      transcript_path: SESSION_START.transcript_path,
      lifecycle: "live",
      last_active_at: 1000,
    });
    expect(update).not.toHaveProperty("agent_state");
    expect(update).not.toHaveProperty("idle_since");
  });

  test("an auto-compaction hands the turn back as busy", () => {
    const payload = { hook_event_name: "PreCompact", trigger: "auto" };
    expect(compactTriggerOf(payload)).toBe("auto");
    expect(transitionFor(payload, 1)!.agent_state).toBe("compacting");

    // The agent was mid-turn when the context filled up, and it still is: the
    // Stop that eventually lands is what ends the turn.
    const back = { hook_event_name: "SessionStart", source: "compact" };
    expect(endsCompaction(back)).toBe(true);
    const update = transitionFor(back, 1000, "auto")!;
    expect(update.agent_state).toBe("busy");
    expect(update).not.toHaveProperty("idle_since");
  });

  test("a manual /compact comes back idle instead of staying compacting", () => {
    const payload = { hook_event_name: "PreCompact", trigger: "manual" };
    expect(compactTriggerOf(payload)).toBe("manual");

    // Nothing was in flight, so nothing else will ever clear `compacting` —
    // no Stop follows a /compact typed at the prompt. Left alone the task
    // reads wrong on the card and is invisible to the harvester, which only
    // collects `idle` tasks.
    const update = transitionFor({ hook_event_name: "SessionStart", source: "compact" }, 1000, "manual")!;
    expect(update.agent_state).toBe("idle");
    expect(update.idle_since).toBe(1000);
  });

  // A daemon that restarted between the two halves, or a version that stops
  // sending the field. Unknowable is not a licence to guess: the old behaviour
  // — claim liveness, claim nothing about the agent — is the safe one.
  test("a compaction whose trigger was never seen makes no claim about state", () => {
    for (const trigger of [undefined, "sideways"]) {
      expect(compactTriggerOf({ hook_event_name: "PreCompact", trigger })).toBeUndefined();
    }
    const update = transitionFor({ hook_event_name: "SessionStart", source: "compact" }, 1000)!;
    expect(update).not.toHaveProperty("agent_state");
    expect(update).not.toHaveProperty("idle_since");
    expect(update.lifecycle).toBe("live");
  });

  test("only a compact SessionStart ends a compaction", () => {
    expect(endsCompaction({ hook_event_name: "SessionStart", source: "resume" })).toBe(false);
    expect(endsCompaction({ hook_event_name: "PreCompact", trigger: "manual" })).toBe(false);
    // A held trigger does not leak into a session that came up some other way.
    expect(transitionFor({ hook_event_name: "SessionStart", source: "startup" }, 7, "manual")!.agent_state)
      .toBe("idle");
  });

  // Every other source really is a session that has just come up.
  test("SessionStart from any other source still comes up idle", () => {
    for (const source of ["startup", "resume", "clear", "fork", undefined]) {
      const update = transitionFor({ hook_event_name: "SessionStart", source }, 7)!;
      expect(update.agent_state).toBe("idle");
      expect(update.idle_since).toBe(7);
    }
  });

  test("a resume reports the id the task already had", () => {
    const update = transitionFor(
      { hook_event_name: "SessionStart", source: "resume", session_id: SESSION_START.session_id },
      1,
    )!;
    expect(update.agent_session_id).toBe(SESSION_START.session_id);
  });

  test("an event we never registered moves nothing", () => {
    expect(transitionFor({ hook_event_name: "PreToolUse" }, 1)).toBeUndefined();
    expect(transitionFor({ hook_event_name: "SomethingNew" }, 1)).toBeUndefined();
    expect(transitionFor({}, 1)).toBeUndefined();
  });

  // A field rename in a future Claude Code must degrade to "no transition",
  // never to a throw inside the agent's own path.
  test("a payload missing everything it should have does not throw", () => {
    expect(() => transitionFor({ hook_event_name: "SessionStart" }, 1)).not.toThrow();
    const update = transitionFor({ hook_event_name: "SessionStart" }, 1)!;
    expect(update).not.toHaveProperty("agent_session_id");
    expect(update.lifecycle).toBe("live");
  });

  // The payload is unvalidated JSON off a process we do not control, so a
  // field that is the wrong *type* has to degrade the same way a missing one
  // does. Letting one through reaches TaskStore.update as a bind value,
  // bun:sqlite refuses anything that is not a primitive, and the throw turns
  // the hook route's documented 2xx into a 500.
  test("a field of the wrong type is dropped, not carried into a bind", () => {
    const start = transitionFor(
      {
        hook_event_name: "SessionStart",
        session_id: { nested: true },
        transcript_path: 7,
      } as never,
      1,
    )!;
    expect(start).not.toHaveProperty("agent_session_id");
    expect(start).not.toHaveProperty("transcript_path");
    expect(start.lifecycle).toBe("live");

    const stop = transitionFor(
      { hook_event_name: "Stop", last_assistant_message: ["hi"] } as never,
      1,
    )!;
    expect(stop).not.toHaveProperty("last_message");
    expect(stop.agent_state).toBe("idle");

    expect(transitionFor({ hook_event_name: 99 } as never, 1)).toBeUndefined();
    expect(
      transitionFor({ hook_event_name: "SessionEnd", reason: ["other"] } as never, 1),
    ).toBeUndefined();
  });
});

describe("hasBackgroundWork", () => {
  test("reads the captured payloads", () => {
    expect(hasBackgroundWork(STOP_WITH_BACKGROUND)).toBe(true);
    expect(hasBackgroundWork(STOP_AFTER_BACKGROUND)).toBe(false);
    // A Claude Code that predates the field.
    expect(hasBackgroundWork(STOP)).toBe(false);
  });

  test("a pending entry counts, a finished one does not", () => {
    expect(hasBackgroundWork({ background_tasks: [{ status: "pending" }] })).toBe(true);
    expect(hasBackgroundWork({ background_tasks: [{ status: "completed" }] })).toBe(false);
    expect(hasBackgroundWork({ background_tasks: [{ status: "failed" }, { status: "killed" }] })).toBe(false);
  });

  // Holding a task a little longer costs a process; harvesting it wrongly costs
  // the work. A status we do not recognise is still something running.
  test("an entry with no status, or one we do not know, counts as outstanding", () => {
    expect(hasBackgroundWork({ background_tasks: [{ id: "x" }] })).toBe(true);
    expect(hasBackgroundWork({ background_tasks: [{ status: "stalled" }] })).toBe(true);
  });

  test("a malformed field is nothing outstanding, not a throw", () => {
    expect(hasBackgroundWork({ background_tasks: "running" })).toBe(false);
    expect(hasBackgroundWork({ background_tasks: { status: "running" } })).toBe(false);
    expect(hasBackgroundWork({ background_tasks: [null, 3, "x"] })).toBe(false);
  });
});

describe("isHookPayload", () => {
  test("takes an object and nothing else", () => {
    expect(isHookPayload({ hook_event_name: "Stop" })).toBe(true);
    expect(isHookPayload([])).toBe(false);
    expect(isHookPayload(null)).toBe(false);
    expect(isHookPayload("Stop")).toBe(false);
    expect(isHookPayload(7)).toBe(false);
  });
});

describe("backgroundIdsOf", () => {
  test("names the outstanding entries of a Stop's list", () => {
    expect(
      backgroundIdsOf({
        ...STOP,
        background_tasks: [
          { id: "a1", type: "subagent", status: "running" },
          { id: "a2", type: "subagent", status: "pending" },
          { id: "a3", type: "subagent", status: "completed" },
          { id: 4, type: "subagent", status: "running" },
          null,
        ],
      }),
    ).toEqual(new Set(["a1", "a2"]));
    expect(backgroundIdsOf({ ...STOP, background_tasks: [] })).toEqual(new Set());
  });

  test("says nothing for a payload without the list, or that is not a Stop", () => {
    expect(backgroundIdsOf(STOP)).toBeUndefined();
    expect(backgroundIdsOf({ ...STOP, background_tasks: "x" })).toBeUndefined();
    expect(backgroundIdsOf({ ...SESSION_START, background_tasks: [] } as never)).toBeUndefined();
  });
});
