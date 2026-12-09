import { expect, test } from "bun:test";
import type { ProjectInfo, TaskInfo } from "../lib/xtmux/types";
import {
  EMPTY_SLICE,
  applyActivityStamps,
  applySnapshot,
  applyTaskDelta,
  machineIds,
  mergeSlices,
  peerStates,
  seedTask,
  type MachineKey,
  type MachineSlice,
} from "./machine-slices";

/**
 * The per-machine task store as functions (TASK-159.4): each socket's frames
 * update its own machine's slice, and the UI reads the slices merged.
 */

function task(id: string, over: Partial<TaskInfo> = {}): TaskInfo {
  return {
    id,
    projectId: "general",
    ptyId: `${id}-pty`,
    shellPtyIds: [],
    title: `${id} · main`,
    titleSource: "derived",
    terminalTitle: "",
    agentState: "idle",
    profile: "claude",
    hooks: true,
    restarted: false,
    lifecycle: "live",
    cwd: "/repo",
    worktreePath: null,
    worktreeCwd: null,
    branch: null,
    lastMessage: null,
    clientCount: 0,
    size: { cols: 80, rows: 24 },
    createdAt: 0,
    lastActiveAt: 0,
    rankAt: 0,
    exited: false,
    hasNotification: false,
    worktreeState: "none",
    wipPending: false,
    worktree: null,
    ...over,
  };
}

function project(id: string): ProjectInfo {
  return {
    id,
    name: id,
    initialPath: "",
    taskIds: [],
    defaultModel: null,
    defaultPermissionMode: null,
    defaultProfile: null,
    defaultBaseRef: null,
    setupCommand: null,
    worktreeCopy: null,
    worktreeDefault: false,
  };
}

const slices = (entries: Array<[MachineKey, Partial<MachineSlice>]>) =>
  new Map(entries.map(([key, over]) => [key, { ...EMPTY_SLICE, ...over }]));

test("this machine's rows go through untouched; a peer's are stamped", () => {
  const local = task("t1");
  const snapshot = { type: "tasks" as const, list: [local], projects: [project("general")] };

  const mine = applySnapshot(EMPTY_SLICE, snapshot, undefined);
  expect(mine.tasks[0]).toBe(local);
  expect("machine" in mine.tasks[0]!).toBe(false);

  const theirs = applySnapshot(EMPTY_SLICE, snapshot, "box");
  expect(theirs.tasks[0]!.machine).toBe("box");
  expect(theirs.projects[0]!.machine).toBe("box");
  expect(theirs.loaded && theirs.everLoaded).toBe(true);
});

test("a snapshot without unclaimed or home keeps what the slice had", () => {
  const before = { ...EMPTY_SLICE, home: "/home/me", unclaimed: [{ path: "/w", branch: null, dirty: 0 }] };
  const after = applySnapshot(before, { type: "tasks", list: [], projects: [] }, undefined);
  expect(after.home).toBe("/home/me");
  expect(after.unclaimed).toBe(before.unclaimed);
});

test("a delta upserts, stamps, and an archived one removes", () => {
  const start = [task("t1", { rankAt: 2 })];
  const added = applyTaskDelta(start, task("t2", { rankAt: 5 }), "box");
  expect(added.map((t) => t.id)).toEqual(["t2", "t1"]);
  expect(added[0]!.machine).toBe("box");
  expect(applyTaskDelta(added, task("t2", { lifecycle: "archived" }), "box").map((t) => t.id)).toEqual([
    "t1",
  ]);
  // Archived and not here: nothing to remove, the same array back.
  expect(applyTaskDelta(start, task("t9", { lifecycle: "archived" }), undefined)).toBe(start);
});

test("activity stamps move only what changed", () => {
  const start = [task("t1", { rankAt: 5 }), task("t2", { rankAt: 3 })];
  expect(applyActivityStamps(start, { taskId: "t2", active: true })).toBe(start);
  const moved = applyActivityStamps(start, { taskId: "t2", active: true, at: 9, rankAt: 9 });
  expect(moved.map((t) => t.id)).toEqual(["t2", "t1"]);
  expect(moved[1]).toBe(start[0]);
});

test("a seed is a no-op for a row the list already has", () => {
  const start = [task("t1")];
  expect(seedTask(start, task("t1"), "box")).toBe(start);
  expect(seedTask(start, task("t2"), "box")[1]!.machine).toBe("box");
});

test("one machine merges to its own arrays, so nothing keyed on identity moves", () => {
  const local = { ...EMPTY_SLICE, tasks: [task("t1")], projects: [project("general")] };
  const merged = mergeSlices([undefined], new Map([[undefined, local]]));
  expect(merged.tasks).toBe(local.tasks);
  expect(merged.projects).toBe(local.projects);
});

test("several machines merge by recency, a peer with no slice yet counting as empty", () => {
  const all = slices([
    [undefined, { tasks: [task("a", { rankAt: 3 }), task("b", { rankAt: 1 })] }],
    ["box", { tasks: [{ ...task("c", { rankAt: 2 }), machine: "box" }] }],
  ]);
  const merged = mergeSlices([undefined, "box", "never-answered"], all);
  expect(merged.tasks.map((t) => t.id)).toEqual(["a", "c", "b"]);
});

test("with several machines, a list whose own inputs did not change keeps its identity", () => {
  const first = slices([
    [undefined, { tasks: [task("a")] }],
    ["box", { tasks: [{ ...task("b"), machine: "box" }] }],
  ]);
  const before = mergeSlices([undefined, "box"], first);
  // The archived fetch landing: a new slice, the same `tasks` array.
  const local = first.get(undefined)!;
  const second = new Map(first).set(undefined, { ...local, archived: [task("z", { lifecycle: "archived" })] });
  const after = mergeSlices([undefined, "box"], second, before);
  expect(after.tasks).toBe(before.tasks);
  expect(after.projects).toBe(before.projects);
  expect(after.archived).not.toBe(before.archived);
  expect(after.archived.map((t) => t.id)).toEqual(["z"]);

  // A real change to one machine's tasks still rebuilds.
  const third = new Map(second).set("box", { ...second.get("box")!, tasks: [] });
  expect(mergeSlices([undefined, "box"], third, after).tasks.map((t) => t.id)).toEqual(["a"]);
});

test("peer task ids are named, archived ones too; projects are not, their ids repeat", () => {
  const all = slices([
    [undefined, { projects: [project("general")] }],
    [
      "box",
      {
        tasks: [task("t2")],
        archived: [task("t3", { lifecycle: "archived" })],
        projects: [project("general"), project("p2")],
      },
    ],
  ]);
  const ids = machineIds([undefined, "box"], all);
  expect([...ids.tasks]).toEqual([
    ["t2", "box"],
    ["t3", "box"],
  ]);
  expect(Object.keys(ids)).toEqual(["tasks"]);
});

test("a peer is settled once it has answered or failed, online only while loaded", () => {
  const all = slices([
    ["up", { loaded: true, everLoaded: true }],
    ["down", { loaded: false, everLoaded: true, dropped: true }],
    ["never", { dropped: true }],
  ]);
  expect(peerStates(["up", "down", "never", "connecting"], all)).toEqual([
    { name: "up", online: true, settled: true },
    { name: "down", online: false, settled: true },
    { name: "never", online: false, settled: true },
    { name: "connecting", online: false, settled: false },
  ]);
});
