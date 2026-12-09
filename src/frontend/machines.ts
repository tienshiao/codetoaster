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
 * functions and event handlers, not in render. It knows tasks only: a project
 * is named with its machine wherever it is named (TASK-159.5).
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

// Peer task ids only. Anything absent is local, which is also the answer for
// an id nobody has told us about yet — the behaviour of a page with no peers.
//
// Tasks only, never projects: every daemon owns a project with the literal id
// `general`, so a project id alone does not name a machine. Anything about a
// project carries its machine itself (`projectRoot`, `projectKey`).
let taskMachines: ReadonlyMap<string, string> = new Map();

/** Replace what is known. Task ids are UUIDs and never collide. */
export function setMachineIds(tasks: ReadonlyMap<string, string>): void {
  taskMachines = tasks;
}

export function machineOfTask(id: string): string | undefined {
  return taskMachines.get(id);
}

/** A project as a list keys it: its id for this machine's, `<id>@<machine>`
 * for a peer's, whose ids can be ours too (every daemon has a `general`).
 *
 * Also what names a project in the browser's own state — the composer's
 * selection, `?project=`, a project root's cache identity — and never what
 * goes on the wire, where the machine is the URL's and the id is bare. A
 * project id is a UUID or `general`, so it holds no `@` of its own. */
export function projectKey(projectId: string, machine: string | undefined): string {
  return machine === undefined ? projectId : `${projectId}@${machine}`;
}

/** The machine a `projectKey` names: what follows the `@`, or undefined for
 * this machine's. */
export function machineOfProjectKey(key: string): string | undefined {
  const at = key.lastIndexOf("@");
  return at === -1 ? undefined : key.slice(at + 1);
}

/** The project a key names, out of a stamped list. */
export function findProjectByKey<T extends MachineStamp & { id: string }>(
  projects: readonly T[],
  key: string,
): T | undefined {
  return projects.find((p) => projectKey(p.id, p.machine) === key);
}

/** The project a stored key resolves to — the composer's selection: the one
 * it names, else the first, which is this machine's first since the merged
 * list puts this machine ahead of its peers. */
export function resolveProjectKey<T extends MachineStamp & { id: string }>(
  projects: readonly T[],
  key: string,
): T | undefined {
  return findProjectByKey(projects, key) ?? projects[0];
}

/**
 * Whether a stored key that names nothing yet should be left alone rather
 * than moved to the fallback: it names a peer that has not answered. A reload
 * at `/?project=general@box` renders with this machine's projects first, and
 * settling then would overwrite the address's choice before box's list could
 * honour it. Once the peer has answered or failed, a key it does not hold is
 * as gone as a deleted project's.
 *
 * A peer not listed is waited on only until the machine list has landed
 * (`machinesKnown`): after that it names a machine this page does not have —
 * a stale bookmark, a peer taken out of the file — and waiting would leave the
 * composer unable to start anything for good.
 */
export function awaitingPeerProject(
  key: string,
  peers: readonly { name: string; settled: boolean }[],
  machinesKnown: boolean,
): boolean {
  const machine = machineOfProjectKey(key);
  if (machine === undefined) return false;
  const peer = peers.find((p) => p.name === machine);
  return peer ? !peer.settled : !machinesKnown;
}

/** What a list names a machine by once there are peers: a peer by its name,
 * this machine by `self`. Undefined with no peers, and then no label is drawn
 * at all. The sidebar's rows and groups and the composer's projects read it
 * the same way. */
export function machineLabel(
  machine: string | undefined,
  self: string,
  federated: boolean,
): string | undefined {
  return federated ? (machine ?? self) : undefined;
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
