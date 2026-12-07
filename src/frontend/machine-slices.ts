import type { ProjectInfo, ServerMessage, TaskInfo, UnclaimedInfo } from "../lib/xtmux/types";
import type { MachineStamp } from "./machines";
import { byRecency } from "./task-list";

/**
 * The task store's state, one slice per machine (TASK-159.4), as functions.
 *
 * Every socket speaks the protocol it always did, about its own machine only,
 * so each frame is applied to the slice of the machine whose socket delivered
 * it and the lists the UI reads are the slices merged. Kept apart from
 * `TaskContext` so the rules — what a snapshot replaces, what a delta does,
 * what a drop keeps — can be stated as inputs and outputs.
 */

export type MachineKey = string | undefined;
export type MachineTask = TaskInfo & MachineStamp;
export type MachineProject = ProjectInfo & MachineStamp;
export type MachineUnclaimed = UnclaimedInfo & MachineStamp;

export interface MachineSlice {
  tasks: MachineTask[];
  projects: MachineProject[];
  unclaimed: MachineUnclaimed[];
  /** Fetched on request, never pushed (see `archivedTasks`). */
  archived: MachineTask[];
  home: string;
  /** A snapshot has landed on the connection open now. */
  loaded: boolean;
  /** One has landed at some point, so the lists are this machine's even while
   * it is offline. */
  everLoaded: boolean;
  /** A connection has ended at least once. With no snapshot ever, that is
   * what separates "unreachable" from "still connecting". */
  dropped: boolean;
}

export const EMPTY_SLICE: MachineSlice = {
  tasks: [],
  projects: [],
  unclaimed: [],
  archived: [],
  home: "",
  loaded: false,
  everLoaded: false,
  dropped: false,
};

/** This machine's rows go through untouched, so with no peers nothing about
 * them changes; a peer's carry its name. */
export function stamp<T extends object>(item: T, machine: MachineKey): T & MachineStamp {
  return machine === undefined ? item : { ...item, machine };
}

const stampAll = <T extends object>(items: readonly T[], machine: MachineKey): (T & MachineStamp)[] =>
  machine === undefined ? (items as T[]) : items.map((item) => stamp(item, machine));

type SnapshotMessage = Extract<ServerMessage, { type: "tasks" }>;

export function applySnapshot(
  slice: MachineSlice,
  message: SnapshotMessage,
  machine: MachineKey,
): MachineSlice {
  return {
    ...slice,
    tasks: stampAll(message.list, machine),
    projects: stampAll(message.projects ?? [], machine),
    // Absent is not empty. The field rides the snapshot, so a snapshot sent
    // before the boot sweep finished carries none — and answering that by
    // clearing a list we have already been given would blank the section
    // every time anything else about the tasks changed. The server states the
    // list when it has one; until then, keep.
    unclaimed: message.unclaimed ? stampAll(message.unclaimed, machine) : slice.unclaimed,
    // Absent is not empty here either, and for a blunter reason: an older
    // daemon does not send it, and writing "" over a home we already have
    // would un-abbreviate every path on screen.
    home: message.home || slice.home,
    loaded: true,
    everLoaded: true,
  };
}

/**
 * A `task` delta. Upsert, not replace: a delta can arrive for a task this list
 * does not carry yet — the row a create is still resolving — and dropping it
 * would lose the server's resolved title and ptyId.
 *
 * With one exception, and it is the delta's own word for it. This list mirrors
 * `listTasks`, which is live and suspended rows; an archived one belongs to
 * `archived`, which is fetched. A task's last moments emit deltas from several
 * places at once — the suspend, the eviction, a PTY's exit callback — and any
 * of them landing after the archive's snapshot would insert the row straight
 * back into the sidebar, as a second copy of a task now also in the archived
 * list. So an archived delta removes rather than upserts: it is the server
 * saying this row has left.
 *
 * And re-sorted after, because the upsert writes the row back at the index it
 * already had. The list is the server's `rank_at DESC`, but that order only
 * arrives with a full snapshot — between snapshots this delta and the
 * `activity` stamp are the only carriers of recency, so a task that has been
 * busy for an hour would sit wherever it was when the last create happened
 * (TASK-101). What keeps the sidebar still is that `byRecency` moves a row only
 * when its rank actually changed, and every row it does not move is the same
 * object it was.
 */
export function applyTaskDelta(
  tasks: MachineTask[],
  task: TaskInfo,
  machine: MachineKey,
): MachineTask[] {
  const i = tasks.findIndex((t) => t.id === task.id);
  if (task.lifecycle === "archived") {
    return i === -1 ? tasks : tasks.filter((t) => t.id !== task.id);
  }
  const row = stamp(task, machine);
  if (i === -1) return byRecency([...tasks, row]);
  const next = [...tasks];
  next[i] = row;
  return byRecency(next);
}

/**
 * An `activity` edge's stamps. `at` is the age stamp and is on every edge;
 * `rankAt` is there only when the task woke after a real quiet gap and should
 * move up the list (TASK-116).
 *
 * The age is applied only where it can matter, since every write here is a
 * new array and row: on the falling edge, which is when output stopped and so
 * what the age column means, and alongside a rank move. Both stamps are absent
 * from an older daemon, and a stamp no newer than the row's is a frame that
 * lost a race with a snapshot — in either case the same array comes back and
 * the row keeps its identity.
 */
export function applyActivityStamps(
  tasks: MachineTask[],
  { taskId, active, at, rankAt }: { taskId: string; active: boolean; at?: number; rankAt?: number },
): MachineTask[] {
  if (at === undefined && rankAt === undefined) return tasks;
  const i = tasks.findIndex((t) => t.id === taskId);
  if (i === -1) return tasks;
  const row = tasks[i]!;
  const rank = rankAt !== undefined && rankAt > row.rankAt;
  const age = (!active || rank) && at !== undefined && at > row.lastActiveAt;
  if (!age && !rank) return tasks;
  const next = [...tasks];
  next[i] = {
    ...row,
    ...(age ? { lastActiveAt: at } : {}),
    ...(rank ? { rankAt } : {}),
  };
  return byRecency(next);
}

/** A row an HTTP answer handed back — a create, an unarchive — put in before
 * the broadcast that will overwrite it, sorted like every other delta. */
export function seedTask(tasks: MachineTask[], task: TaskInfo, machine: MachineKey): MachineTask[] {
  return tasks.some((t) => t.id === task.id) ? tasks : byRecency([...tasks, stamp(task, machine)]);
}

export interface MergedLists {
  tasks: MachineTask[];
  projects: MachineProject[];
  unclaimed: MachineUnclaimed[];
  archived: MachineTask[];
}

/**
 * The lists the UI reads, over the machines in `order` (this one first).
 *
 * With one machine they are that slice's own arrays, not copies: the sidebar's
 * reorder guard and a dozen memos key on the list's identity, and a fresh
 * array per render would be a change where there is none. With several, the
 * tasks are ordered by recency across machines — which reads every daemon's
 * clock as one, a fair assumption for machines one person drives — and the
 * rest are concatenated in machine order.
 */
export function mergeSlices(
  order: readonly MachineKey[],
  slices: ReadonlyMap<MachineKey, MachineSlice>,
  previous?: MergedLists,
): MergedLists {
  const present = order.map((key) => slices.get(key) ?? EMPTY_SLICE);
  if (present.length === 1) {
    const only = present[0]!;
    return {
      tasks: only.tasks,
      projects: only.projects,
      unclaimed: only.unclaimed,
      archived: only.archived,
    };
  }
  // Each list is rebuilt only when one of its own per-machine arrays changed,
  // and otherwise handed back as the same array. A slice changes as a whole —
  // fetching the archived list writes a new slice whose `tasks` is untouched —
  // and a merged `tasks` that changed identity then would read to the
  // sidebar's reorder guard as the server moving rows under the user's own
  // toggle.
  const keep = <T,>(field: keyof MergedLists, build: () => T[]): T[] => {
    const before = previous?.[field] as T[] | undefined;
    const sources = present.map((s) => s[field]);
    if (before && mergedFrom.get(before)?.length === sources.length &&
        mergedFrom.get(before)!.every((source, i) => source === sources[i])) {
      return before;
    }
    const next = build();
    mergedFrom.set(next, sources);
    return next;
  };
  return {
    tasks: keep("tasks", () => byRecency(present.flatMap((s) => s.tasks))),
    projects: keep("projects", () => present.flatMap((s) => s.projects)),
    unclaimed: keep("unclaimed", () => present.flatMap((s) => s.unclaimed)),
    archived: keep("archived", () => present.flatMap((s) => s.archived)),
  };
}

/** Which per-machine arrays a merged list was built from, so the next merge
 * can tell whether it would build the same thing. Weak, because a merged list
 * nobody holds any more is one nothing will ask about. */
const mergedFrom = new WeakMap<object, readonly unknown[]>();

/**
 * Which ids are a peer's, for `setMachineIds`. Archived rows count: unarchive
 * and delete-for-good name them and must reach the machine holding them.
 *
 * A project id this machine also has is left out, local winning: every daemon
 * has a `general`, so the id alone cannot say which one is meant. Anything that
 * acts on a peer's project passes the machine explicitly instead.
 */
export function machineIds(
  order: readonly MachineKey[],
  slices: ReadonlyMap<MachineKey, MachineSlice>,
): { tasks: Map<string, string>; projects: Map<string, string> } {
  const tasks = new Map<string, string>();
  const projects = new Map<string, string>();
  const local = new Set((slices.get(undefined) ?? EMPTY_SLICE).projects.map((p) => p.id));
  for (const key of order) {
    if (key === undefined) continue;
    const slice = slices.get(key);
    if (!slice) continue;
    for (const t of slice.tasks) tasks.set(t.id, key);
    for (const t of slice.archived) tasks.set(t.id, key);
    for (const p of slice.projects) {
      if (!local.has(p.id) && !projects.has(p.id)) projects.set(p.id, key);
    }
  }
  return { tasks, projects };
}

/** A peer as the UI shows it. */
export interface PeerState {
  name: string;
  /** Its snapshot has landed on the connection open now. */
  online: boolean;
  /** Either it has answered at some point or it is known unreachable — no
   * longer "still connecting", which is what a deep link to one of its tasks
   * waits out. */
  settled: boolean;
}

export function peerStates(
  peers: readonly string[],
  slices: ReadonlyMap<MachineKey, MachineSlice>,
): PeerState[] {
  return peers.map((name) => {
    const slice = slices.get(name) ?? EMPTY_SLICE;
    return { name, online: slice.loaded, settled: slice.everLoaded || slice.dropped };
  });
}
