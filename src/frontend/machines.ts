/**
 * Which machine a task or project lives on, for the code that builds a URL
 * (TASK-159.4).
 *
 * With federation the page can show tasks from several daemons. The one
 * serving the page is "local" and keeps today's unprefixed paths; a peer's
 * routes are reached through the hub as `/api/m/<machine>/…` and its terminals
 * as `/terminal?machine=<machine>`. Local is `undefined` everywhere, so with
 * no peers every stamped object and every URL is exactly what it was before.
 *
 * A projection of the task store, rewritten by `TaskProvider` whenever its
 * per-machine slices change. It is a module rather than a context because the
 * readers are URL builders — `rootApi`, the upload helper — that run in query
 * functions and event handlers, not in render.
 *
 * Import-free on purpose: `repo-root.ts` reads it, and that module promises to
 * pull nothing in.
 */

/** Browser-stamped on a task, project or unclaimed checkout: the peer it came
 * from, or absent for this machine. Never sent by a server. */
export interface MachineStamp {
  machine?: string;
}

/** Where a machine's HTTP routes are: `/api` here, the hub's proxy for a peer. */
export function apiBase(machine?: string): string {
  return machine === undefined ? "/api" : `/api/m/${encodeURIComponent(machine)}`;
}

/** A machine's terminal socket, for the page at `loc`. */
export function terminalUrl(
  machine: string | undefined,
  loc: { protocol: string; host: string } = location,
): string {
  const protocol = loc.protocol === "https:" ? "wss:" : "ws:";
  const query = machine === undefined ? "" : `?machine=${encodeURIComponent(machine)}`;
  return `${protocol}//${loc.host}/terminal${query}`;
}

// Peer ids only. Anything absent is local, which is also the answer for an id
// nobody has told us about yet — the behaviour of a page with no peers.
let taskMachines: ReadonlyMap<string, string> = new Map();
let projectMachines: ReadonlyMap<string, string> = new Map();

/**
 * Replace what is known. `projects` must already leave out any id this
 * machine also has: every daemon owns a project with the literal id
 * `general`, so a project id alone does not name a machine, and a collision
 * resolves to local. Task ids are UUIDs and never collide.
 */
export function setMachineIds(
  tasks: ReadonlyMap<string, string>,
  projects: ReadonlyMap<string, string>,
): void {
  taskMachines = tasks;
  projectMachines = projects;
}

export function machineOfTask(id: string): string | undefined {
  return taskMachines.get(id);
}

export function machineOfProject(id: string): string | undefined {
  return projectMachines.get(id);
}

/** A project as a list keys it: its id for this machine's, `<id>@<machine>`
 * for a peer's, whose ids can be ours too (every daemon has a `general`). */
export function projectKey(projectId: string, machine: string | undefined): string {
  return machine === undefined ? projectId : `${projectId}@${machine}`;
}

/** Tasks with `projectId` swapped for `projectKey`, for grouping, filtering and
 * naming projects against a map keyed the same way. The same array, and the
 * same rows, when none is a peer's. */
export function keyedTasks<T extends MachineStamp & { projectId: string }>(tasks: T[]): T[] {
  if (tasks.every((t) => t.machine === undefined)) return tasks;
  return tasks.map((t) =>
    t.machine === undefined ? t : { ...t, projectId: projectKey(t.projectId, t.machine) },
  );
}

/** The items that are this machine's. The same array when every one is, so a
 * page with no peers keeps the identities its memos key on. */
export function onThisMachine<T extends MachineStamp>(items: T[]): T[] {
  return items.every((item) => item.machine === undefined)
    ? items
    : items.filter((item) => item.machine === undefined);
}
