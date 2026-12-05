import { test, expect, describe, afterEach, beforeEach, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import type { ServerWebSocket } from "bun";
import { applyMigrations } from "../db";
import { TaskStore, type TaskUpdate } from "./store";
import { RERANK_QUIET_MS, TaskManager } from "./manager";
import type { ServerMessage, WebSocketData } from "../xtmux/types";
import { waitFor } from "../../../test/wait";

// TASK-158: the writes the daemon makes outside any request, on a disk that
// has filled. Each of these once threw out of a PTY callback or a timer, and
// a throw from a timer ends the process.

function fakeClient(id = "c1") {
  const received: ServerMessage[] = [];
  const ws = {
    send: (data: string) => { received.push(JSON.parse(data)); },
  } as unknown as ServerWebSocket<WebSocketData>;
  return { id, ws, received, of: (type: string) => received.filter((m) => m.type === type) as any[] };
}

const managers: TaskManager[] = [];
function newManager() {
  const db = new Database(":memory:");
  applyMigrations(db);
  const manager = new TaskManager(db);
  managers.push(manager);
  return { manager, store: new TaskStore(db) };
}

/** What SQLite throws when the database cannot grow: bun:sqlite's
 * `SQLiteError` carries the code as a string. (`disk-full.test.ts` beside
 * the helper checks a real one classifies the same.) */
function fullError(): Error {
  return Object.assign(new Error("database or disk is full"), { name: "SQLiteError", code: "SQLITE_FULL", errno: 13 });
}

/** Make every write through the manager's own store fail, the way a full
 * disk does, until `restore`. Reads still work, as they do on a full disk. */
function fillDisk(manager: TaskManager, error: () => Error = fullError) {
  const store = manager.store;
  const update = store.update;
  const attempts: TaskUpdate[] = [];
  store.update = (_id: string, fields: TaskUpdate) => {
    attempts.push(fields);
    throw error();
  };
  return { attempts, restore: () => { store.update = update; } };
}

/** Fire a PTY's activity edge by hand, as the PTY does: the flag, then the
 * manager's handler. Synchronous, so a throw out of the handler lands here. */
function edge(pty: { isActive: boolean; id: string }, active: boolean): void {
  pty.isActive = active;
  (pty as unknown as { onActivityChangeCallback: (id: string, a: boolean) => void })
    .onActivityChangeCallback(pty.id, active);
}

let quiet: ReturnType<typeof spyOn>;
beforeEach(() => {
  quiet = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  quiet.mockRestore();
  for (const m of managers) {
    for (const task of m.listTasks()) await m.deleteTask(task.id);
  }
  managers.length = 0;
});

describe("a full disk", () => {
  const RANK = 5;

  test("an agent's activity edge is still announced, with no rank, and nothing throws", async () => {
    const { manager, store } = newManager();
    const client = fakeClient();
    manager.registerClient(client.id, client.ws);
    await manager.createTask({ id: "t1", command: ["cat"] });
    const pty = manager.primaryPty("t1")!;
    // Due a rerank: the edge before is long gone and so is the rank.
    manager.setOutputEdgeAt(pty.id, Date.now() - 2 * RERANK_QUIET_MS);
    manager.setRankAt("t1", RANK);
    const stateBefore = store.get("t1")!.agent_state;

    const disk = fillDisk(manager);
    try {
      // No hook has been seen, so this edge also runs the degraded-mode
      // inference, whose write fails as well.
      expect(() => edge(pty, true)).not.toThrow();
      expect(() => edge(pty, false)).not.toThrow();
    } finally {
      disk.restore();
    }

    const frames = client.of("activity");
    expect(frames.map((f) => f.active)).toEqual([true, false]);
    expect(frames[0]).not.toHaveProperty("rankAt");
    // Nothing was written, and no rank is remembered that the row lacks.
    expect(store.get("t1")!.rank_at).toBe(RANK);
    expect(store.get("t1")!.agent_state).toBe(stateBefore);
    expect(manager.taskInfo("t1")!.rankAt).toBe(RANK);
  });

  // What gets logged, and how often, is the reporter's and is tested there
  // (lib/disk-full.test.ts) with its own clock: the daemon's one is shared and
  // rate-limited across tests, so a test here cannot count on getting a line.

  test("any other failure of the same write still propagates", async () => {
    const { manager } = newManager();
    await manager.createTask({ id: "t1", command: ["cat"] });
    const pty = manager.primaryPty("t1")!;
    const disk = fillDisk(manager, () => new TypeError("a bug"));
    try {
      expect(() => edge(pty, true)).toThrow("a bug");
    } finally {
      disk.restore();
    }
  });

  test("typing still reaches the terminal when the wake cannot be written", async () => {
    const { manager, store } = newManager();
    await manager.createTask({ id: "t1", command: ["cat"] });
    const pty = manager.primaryPty("t1")!;
    const typist = fakeClient("c2");
    manager.registerClient(typist.id, typist.ws);
    manager.attachClient(pty.id, typist.id, typist.ws, 80, 24);
    manager.setRankAt("t1", RANK);

    const disk = fillDisk(manager);
    try {
      expect(manager.writeToPty(typist.id, pty.id, "typed\n")).toBe(true);
    } finally {
      disk.restore();
    }
    expect(store.get("t1")!.rank_at).toBe(RANK);
    // `cat` echoes it: the keystroke got there.
    expect(await waitFor(() => pty.serialize().includes("typed"))).toBe(true);
  });

  test("an agent that exits is still announced as exited", async () => {
    const { manager } = newManager();
    const client = fakeClient();
    manager.registerClient(client.id, client.ws);
    // Filled before the task exists would fail the create itself; `sleep`
    // gives the disk time to fill between the create and the exit.
    await manager.createTask({ id: "t1", command: ["sh", "-c", "sleep 0.3"] });
    const disk = fillDisk(manager);
    try {
      expect(await waitFor(() => client.of("task").some((m) => m.task.id === "t1" && m.task.exited))).toBe(true);
    } finally {
      disk.restore();
    }
  });

  test("the hook grace timer gives up quietly rather than throwing", async () => {
    const { manager, store } = newManager();
    manager.setHookGrace(30);
    await manager.createTask({ id: "t1", command: ["cat"] });
    const disk = fillDisk(manager);
    try {
      // Until the timer has tried its relabel, and thrown or not.
      expect(await waitFor(() => disk.attempts.some((f) => f.agent_state === "unknown"))).toBe(true);
    } finally {
      disk.restore();
    }
    // The relabel to `unknown` was the write that could not be made.
    expect(store.get("t1")!.agent_state).toBe("starting");
  });
});
