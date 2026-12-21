import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "events";
import * as fs from "fs";
import * as path from "path";
import type { TaskRow } from "../db";
import { SubagentWatchers } from "./subagent-watchers";
import { WatchPool, type WatchFn } from "./watch-pool";
import { waitFor } from "../../../test/wait";
import { cleanupSessions, makeSession } from "../../../test/subagent-fixtures";

// Driven through a fake `fs.watch`, not FSEvents. Measured on Bun 1.4.4, a
// recursive stream opened shortly after another closed sometimes delivers
// nothing for seconds — every write, not just the first — which made a real
// stream fail these tests about one run in eight. What is under test here is
// the filtering, the naming and the reconcile; that a real write reaches the
// stream is the watch pool's business and is checked end to end by /verify.

type Frame = { type: "subagents"; taskId: string; agents: string[] };

/** An `fs.watch` stand-in: each open directory's listener, for `emit`. */
function fakeWatch() {
  const listeners = new Map<string, (event: string, filename: string | null) => void>();
  const watch: WatchFn = (dir, _options, listener) => {
    listeners.set(dir, listener as (event: string, filename: string | null) => void);
    const watcher = new EventEmitter() as fs.FSWatcher;
    (watcher as unknown as { close: () => void }).close = () => listeners.delete(dir);
    return watcher;
  };
  return {
    watch,
    emit: (dir: string, filename: string) => listeners.get(path.resolve(dir))?.("rename", filename),
    open: () => [...listeners.keys()],
  };
}

const watchers: SubagentWatchers[] = [];

afterEach(() => {
  for (const w of watchers.splice(0)) w.stopAll();
  cleanupSessions();
});

function setup() {
  const frames: Frame[] = [];
  let clients = 1;
  const fake = fakeWatch();
  const pool = new WatchPool(fake.watch);
  const watcher = new SubagentWatchers({
    clientCount: () => clients,
    broadcast: (message) => frames.push(message),
    pool,
    settleMs: 20,
    maxWaitMs: 100,
  });
  watchers.push(watcher);
  return { frames, watcher, pool, fake, setClients: (n: number) => (clients = n) };
}

function row(overrides: Partial<TaskRow>): TaskRow {
  return { id: "t1", lifecycle: "live", agent_state: "busy", transcript_path: null, ...overrides } as TaskRow;
}

describe("SubagentWatchers", () => {
  test("watches the transcript's directory and names the agents that wrote, in one frame per burst", async () => {
    const session = makeSession();
    const { frames, watcher, fake } = setup();
    watcher.reconcile(row({ transcript_path: session.transcriptPath }));
    expect(fake.open()).toEqual([path.resolve(session.root)]);

    const sub = `${session.sessionId}/subagents`;
    fake.emit(session.root, `${sub}`);
    fake.emit(session.root, `${sub}/agent-a1.jsonl`);
    fake.emit(session.root, `${sub}/agent-a1.meta.json`);
    fake.emit(session.root, `${sub}/workflows/wf_1/agent-w1.jsonl`);
    expect(await waitFor(() => frames.length > 0)).toBe(true);
    expect(frames).toEqual([{ type: "subagents", taskId: "t1", agents: ["a1", "w1"] }]);
  });

  test("ignores the parent transcript, other sessions and files that name no agent", async () => {
    const session = makeSession();
    const { frames, watcher, fake } = setup();
    watcher.reconcile(row({ transcript_path: session.transcriptPath }));
    fake.emit(session.root, `${session.sessionId}.jsonl`);
    fake.emit(session.root, `${session.sessionId}/tool-results/x.txt`);
    fake.emit(session.root, `99999999-0000-0000-0000-000000000000/subagents/agent-zz.jsonl`);
    fake.emit(session.root, `${session.sessionId}/subagents/model-calls/m.json`);
    // Then one that counts, so the wait has something to end on.
    fake.emit(session.root, `${session.sessionId}/subagents/agent-a1.jsonl`);
    expect(await waitFor(() => frames.length > 0)).toBe(true);
    expect(frames.flatMap((f) => f.agents)).toEqual(["a1"]);
  });

  test("a steady trickle still goes out by the cap", async () => {
    const session = makeSession();
    const { frames, watcher, fake } = setup();
    watcher.reconcile(row({ transcript_path: session.transcriptPath }));
    const started = Date.now();
    // Every 10ms, inside the 20ms settle, for longer than the 100ms cap.
    while (Date.now() - started < 300 && frames.length === 0) {
      fake.emit(session.root, `${session.sessionId}/subagents/agent-a1.jsonl`);
      await Bun.sleep(10);
    }
    expect(frames.length).toBeGreaterThan(0);
  });

  test("watches only live tasks with a transcript while a client is connected", () => {
    const session = makeSession();
    const { watcher, setClients } = setup();
    watcher.reconcile(row({ id: "none", transcript_path: null }));
    watcher.reconcile(row({ id: "asleep", lifecycle: "suspended", transcript_path: session.transcriptPath }));
    watcher.reconcile(row({ id: "missing", transcript_path: "/no/such/dir/abc.jsonl" }));
    expect(watcher.watchedTaskIds()).toEqual([]);

    setClients(0);
    watcher.reconcile(row({ transcript_path: session.transcriptPath }));
    expect(watcher.watchedTaskIds()).toEqual([]);
    setClients(1);
    watcher.reconcile(row({ transcript_path: session.transcriptPath }));
    expect(watcher.watchedTaskIds()).toEqual(["t1"]);
  });

  test("says the list is stale when the parent's state moves, including on the way out", () => {
    const session = makeSession();
    const { frames, watcher } = setup();
    const base = { transcript_path: session.transcriptPath };
    watcher.reconcile(row({ ...base, agent_state: "busy" }));
    watcher.reconcile(row({ ...base, agent_state: "busy" }));
    expect(frames).toEqual([]);
    watcher.reconcile(row({ ...base, agent_state: "idle" }));
    expect(frames).toEqual([{ type: "subagents", taskId: "t1", agents: [] }]);
    watcher.reconcile(row({ ...base, agent_state: "idle", lifecycle: "suspended" }));
    expect(frames).toHaveLength(2);
    expect(watcher.watchedTaskIds()).toEqual([]);
  });

  test("follows the transcript to a new session, shares streams, and stops with the task", async () => {
    const first = makeSession();
    const second = makeSession("66666666-7777-8888-9999-000000000000");
    const { frames, watcher, pool, fake } = setup();
    watcher.reconcile(row({ transcript_path: first.transcriptPath }));
    watcher.reconcile(row({ id: "t2", transcript_path: first.transcriptPath }));
    expect(pool.stats()).toEqual({ streams: 1, subscriptions: 2 });

    watcher.reconcile(row({ transcript_path: second.transcriptPath }));
    expect(pool.stats()).toEqual({ streams: 2, subscriptions: 2 });
    // The list's directory moved with the transcript, with the state unmoved:
    // that alone says the list is stale.
    expect(frames).toEqual([{ type: "subagents", taskId: "t1", agents: [] }]);
    frames.length = 0;
    // The old session's agents are no longer this task's.
    fake.emit(first.root, `${first.sessionId}/subagents/agent-a1.jsonl`);
    fake.emit(second.root, `${second.sessionId}/subagents/agent-b1.jsonl`);
    expect(await waitFor(() => frames.some((f) => f.taskId === "t1"))).toBe(true);
    expect(frames.filter((f) => f.taskId === "t1").flatMap((f) => f.agents)).toEqual(["b1"]);

    watcher.reconcileAll([]);
    expect(watcher.watchedTaskIds()).toEqual([]);
    expect(pool.stats()).toEqual({ streams: 0, subscriptions: 0 });
  });
});
