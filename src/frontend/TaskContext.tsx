import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { sessionDisplayNames } from "../lib/xtmux/naming";
import { invalidationsFor, subagentInvalidations } from "./change-invalidation";
import { queryClient } from "./query-client";
import { taskKeys } from "./query-keys";
import { playNotificationSound } from "./hooks/use-notification-sound";
import { usePtyHub } from "./PtyContext";
import { retainLayouts } from "./layout-store";
import { projectRoot, rootId } from "./repo-root";
import { apiBase, machineOfTask, setMachineIds } from "./machines";
import {
  EMPTY_SLICE,
  applyActivityStamps,
  applySnapshot,
  applyTaskDelta,
  machineIds,
  mergeSlices,
  peerStates,
  seedTask,
  stamp,
  type MachineKey,
  type MergedLists,
  type MachineProject,
  type MachineSlice,
  type MachineTask,
  type MachineUnclaimed,
  type PeerState,
} from "./machine-slices";
import { retainTaskViewStates } from "./view-state-store";
import { ignoredEntriesOf } from "./utils/ignored-files";
import { generateUUID } from "./utils/uuid";
import { changePulses } from "./change-pulse-store";
import { systemLoadOf } from "./system-load-store";
import type { FilesResponse } from "./types/file";
import type { TaskState } from "./components/v2/StatusDot";
import type {
  ArchivePreview,
  ArchiveResponse,
  ClientMessage,
  DeleteResponse,
  ProjectSettings,
  ServerMessage,
  TaskInfo,
  UnarchivePreview,
  UnarchiveResponse,
} from "../lib/xtmux/types";

export type { MachineProject, MachineTask, MachineUnclaimed, PeerState } from "./machine-slices";

/**
 * The task store (§7.4): the list, the projects, and per-task liveness, fed by
 * the socket and mutated over HTTP.
 *
 * The split is the point. Anything that creates a task runs git, spawns a
 * process and fails in ways that want a status code and a body, so it is HTTP;
 * the socket carries the push channel that says what changed. This context is
 * the client half of both.
 *
 * It is also where the socket's side effects live — the notification sound, the
 * desktop notification, the `acknowledge` that answers one. They were held out
 * of here while v1's `SessionContext` adapter subscribed to the same socket, as
 * each would have fired twice, once per subscriber. With the adapter gone there
 * is one subscriber again, and this is the only thing that sees every frame — which is what a notification needs, since the tasks worth ringing
 * about are precisely the ones with no pane mounted.
 */

export interface TaskMutationError {
  status: number;
  message: string;
}

/** Mutations answer rather than throw: every caller would otherwise need a
 * try/catch to do the thing it was going to do anyway. */
export type TaskResult<T> = { ok: true; value: T } | { ok: false; error: TaskMutationError };

export interface CreateTaskOptions {
  /** The machine to start it on, which is its project's (TASK-159.5): absent
   * for this one. Named by the caller, never looked up from `projectId` —
   * every daemon has a `general`. Not sent: it picks the URL, and the body
   * names the project by its bare id. */
  machine?: string;
  prompt?: string;
  projectId?: string;
  cwd?: string;
  model?: string;
  permissionMode?: string;
  /** Which agent to run the task on: a *name* from `GET /api/profiles`, never
   * a command (TASK-89). Left out to mean the project's `default_profile`,
   * and absent again means `claude` — resolved on the server, like the model
   * above. */
  profile?: string;
  /** Give the task a checkout of its own (§5.6). Left out to mean "whatever
   * the project says", the same way an absent model does — the server owns
   * that resolution so the HTTP API and the CLI inherit it. */
  worktree?: boolean;
  /** What that checkout branches from. Left out for the project's default. */
  baseRef?: string;
  cols?: number;
  rows?: number;
}

export interface ResumeTaskOptions {
  /** Start a new conversation rather than reopening the stored one (§4.3). */
  fresh?: boolean;
  /** The grid the reopened agent should be spawned at. Sent because the PTY is
   * minted before any client has attached to it, so this is the only size the
   * server has to go on — and a task that comes back at 80×24 and reflows on
   * the first attach reflows the snapshot the user came back to read. */
  cols?: number;
  rows?: number;
}

export interface TaskContextValue {
  /** Every machine's tasks (TASK-159.4), a peer's stamped with its `machine`.
   * With no peers, exactly this daemon's list. */
  tasks: MachineTask[];
  /** Every machine's projects, stamped the same way. Not unique by id: each
   * daemon has its own `general`. */
  projects: MachineProject[];
  /** Checkouts on disk that no task accounts for (§5.6), from the boot sweep.
   *
   * Empty until the server has said otherwise, and it says nothing until the
   * sweep has finished — so "we have not looked yet" and "there are none" are
   * one value here on purpose. They render identically: an absent section. */
  unclaimed: MachineUnclaimed[];
  /** False before the first snapshot and again after a drop, so the UI can
   * tell "no tasks" from "not told yet" — they look identical and mean
   * opposite things. This daemon's only: nothing waits on a peer. */
  loaded: boolean;
  /** The daemon's home directory, so a path can be written the way a shell
   * writes it. Empty until a snapshot has said otherwise — `tildePath` treats
   * that as "do not abbreviate" rather than as a prefix matching everything. */
  home: string;
  /** The same for any machine: a peer task's paths are under the peer's home. */
  homeOf: (machine?: string) => string;
  /** This daemon's name, as `/api/machines` gives it; empty until then. */
  self: string;
  /** The other machines and their state. Empty with no peers configured, and
   * then nothing about machines is drawn anywhere. */
  peers: PeerState[];
  /** Whether `/api/machines` has answered, so `peers` is the whole list: a
   * machine missing from it then is one this page does not have, rather than
   * one it has not heard about yet. */
  machinesKnown: boolean;
  /**
   * Whether a task this store does not know may still turn up: this daemon's
   * list has landed, but the machine list or a peer's has not, and the peer is
   * not yet known to be unreachable. A deep link to a peer's task waits this
   * out rather than bouncing, and draws no panes until it knows where to send
   * their requests.
   */
  taskPending: (id: string) => boolean;
  isConnected: boolean;
  /** Debounced liveness per task id, straight from the socket's `activity`. */
  activity: Record<string, boolean>;
  taskById: (id: string) => MachineTask | undefined;
  /** `request` reports the failure as a toast unless the caller passes
   * `{ inline: true }` to say it is showing the message itself. */
  createTask: (
    options?: CreateTaskOptions,
    reporting?: RequestOptions,
  ) => Promise<TaskResult<TaskInfo>>;
  renameTask: (id: string, title: string) => Promise<TaskResult<TaskInfo>>;
  closeTask: (id: string) => Promise<TaskResult<TaskInfo>>;
  /** Takes `{ inline: true }` for the same reason `createTask` does: the reopen
   * overlay renders the reason itself. */
  resumeTask: (
    id: string,
    options?: ResumeTaskOptions,
    reporting?: RequestOptions,
  ) => Promise<TaskResult<TaskInfo>>;
  /** Answer for a snapshot the restore refused (§5.6). `apply` writes it into
   * the live checkout, `discard` throws it away; deciding later is not a call
   * at all, since the row goes on saying so. */
  resolveWip: (
    id: string,
    action: "apply" | "discard",
  ) => Promise<TaskResult<{ done: boolean; task: TaskInfo }>>;
  /** Remove one unclaimed checkout from disk, by the user's own decision — the
   * only thing that can be done with one, and the one deletion the boot sweep
   * refuses to make on its own because the work in there is unrecoverable
   * (§5.6). The path identifies it; the server takes it only if it is a path
   * the server itself is currently offering — on `machine`, since paths are
   * only unique per machine. */
  deleteUnclaimedWorktree: (
    path: string,
    machine?: string,
  ) => Promise<TaskResult<{ deleted: boolean }>>;
  /**
   * The archived rows, and empty until something asks for them.
   *
   * Deliberately a second array rather than archived rows folded into `tasks`.
   * `taskById` reads `tasks`, and it is what `/t/$slug` uses to decide a slug
   * names nothing and bounce to `/` — so an archived task found there would
   * keep the shell mounted on a task with no checkout, no process and nothing
   * to resume. Two lists is the cheap way to keep "openable" and "listable"
   * from being the same question.
   */
  archivedTasks: MachineTask[];
  /** Fetch them. Called when the sidebar's archived toggle goes on, and again
   * by `archiveTask` once anything has ever asked — the `tasks` broadcast does
   * not carry archived rows, so nothing else can correct this list.
   *
   * From every machine that is online; the result is this daemon's, since a
   * peer that cannot answer is already shown as offline. */
  loadArchivedTasks: () => Promise<TaskResult<TaskInfo[]>>;
  /** What archiving would cost, for the confirmation to state (§5.6). Always
   * `inline`: the dialog is the only place this can be shown, and a toast
   * behind an open dialog is a message for a question already on screen. */
  archivePreview: (id: string) => Promise<TaskResult<ArchivePreview>>;
  /** The only way a task leaves the list (§6). Recoverable: the row stays
   * behind `lifecycle=archived`, the WIP snapshot is kept for its retention
   * window, and a branch holding commits is not touched. */
  archiveTask: (id: string) => Promise<TaskResult<ArchiveResponse>>;
  /** The one irreversible operation: the row, the checkout, the snapshot and
   * the branch. Sends `confirm: true`, which the route requires — a dialog in
   * front of it is not the same thing as the request saying it knows what it
   * is asking for. */
  deleteTaskForGood: (id: string) => Promise<TaskResult<DeleteResponse>>;
  /** What unarchiving would restore, for the confirmation to state (TASK-139).
   * Always `inline`, as `archivePreview` is. */
  unarchivePreview: (id: string) => Promise<TaskResult<UnarchivePreview>>;
  /** Archive's way back: the checkout rebuilt, the agent resumed. On success
   * the row moves from `archivedTasks` into `tasks` here, before any broadcast,
   * so a caller that navigates to it does not land on a slug the route then
   * bounces for naming nothing. */
  unarchiveTask: (id: string) => Promise<TaskResult<UnarchiveResponse>>;
  /** Open a plain shell inside a task, as a sibling of its agent (§3). Answers
   * with the new PTY's id and the task it now belongs to — the task because it
   * carries `shellPtyIds`, so the caller has the tab and the proof that its PTY
   * is live from the same reply rather than from two transports. */
  openShell: (id: string) => Promise<TaskResult<{ ptyId: string; task: TaskInfo }>>;
  /** Kill one of a task's shells — what closing a shell tab means. Never the
   * agent's terminal, which the server refuses. */
  closeShell: (id: string, ptyId: string) => Promise<TaskResult<{ task: TaskInfo }>>;
  /** Tell the store which task is on screen, so a notification for it is
   * acknowledged rather than rung. Null when no task is selected. */
  setViewedTask: (id: string | null) => void;
  /**
   * Projects are the exception to the HTTP rule above: they touch a table and
   * nothing else — no git, no processes — so they stay on the socket, where
   * they already are (`ClientMessage`). Neither answers, because the server
   * re-broadcasts the whole list when either lands; `createProject` returns the
   * id it minted so the caller can select what it just made.
   *
   * Both go to `machine`'s socket — absent for this one — and that machine's
   * broadcast is what brings the change back (TASK-159.5).
   */
  createProject: (
    name: string,
    initialPath: string,
    settings?: Partial<ProjectSettings>,
    machine?: string,
  ) => string;
  /** `settings` is a patch — an absent field keeps what the project has.
   * `machine` is the project's own stamp, for the reason `deleteProject`'s
   * is. */
  updateProject: (
    id: string,
    name: string,
    initialPath: string,
    settings?: Partial<ProjectSettings>,
    machine?: string,
  ) => void;
  /** `machine` is the project's own stamp: a project id alone does not say
   * which machine it is on, since every daemon has a `general`. */
  deleteProject: (id: string, machine?: string) => void;
}

const TaskContext = createContext<TaskContextValue | null>(null);

/**
 * The dot a task shows in the list.
 *
 * The server's `AgentState` is finer-grained than the dot deliberately: the
 * design gives colour exactly five meanings, so `starting` and `compacting`
 * both read as working, and `unknown` — no hook has ever reported — reads as
 * idle rather than as a fault, because it usually is one. `could_not_resume`
 * is the exception worth its own colour: it is the one state with an action
 * attached (§4.3).
 *
 * Lifecycle wins over agent state. A suspended task's agent state is whatever
 * it was when the process was harvested, and showing that would make a resting
 * task look busy — and an archived one is the same trap with no way out of it:
 * a task archived mid-turn keeps `agent_state: busy` on its row for good, so
 * its dot would pulse away in the archived list for a process that has been
 * dead for a month. `exited` rather than a state of its own, because that is
 * what is true — the agent is gone and nothing will resume it — and because
 * the row already says "archived" in a glyph, which is the part a colour
 * cannot carry.
 */
export function taskStateOf(task: Pick<TaskInfo, "agentState" | "lifecycle">): TaskState {
  if (task.lifecycle === "archived") return "exited";
  if (task.lifecycle === "suspended") return "suspended";
  switch (task.agentState) {
    case "starting":
    case "busy":
    case "compacting":
      return "busy";
    case "background":
      return "background";
    case "needs_attention":
      return "attention";
    case "exited":
      return "exited";
    case "could_not_resume":
      return "error";
    case "idle":
    case "unknown":
      return "idle";
  }
}

/**
 * The label every task shows, keyed by id — an explicit rename, else the live
 * terminal title when it carries real content *and is unique*, else the stable
 * `<dir> · <branch>` name (naming.ts).
 *
 * The adapter of the two shapes, and the reason it is one function rather than
 * a `.map` at each call site: the projection is over the *whole list*, because
 * a title several tasks share is no help to any of them. Getting the mapping
 * subtly different in two places would mean two different answers to "what is
 * this task called" on one screen.
 */
export function taskDisplayNames(tasks: readonly TaskInfo[]): Map<string, string> {
  return sessionDisplayNames(
    tasks.map((task) => ({
      id: task.id,
      name: task.title,
      nameSource: task.titleSource,
      title: task.terminalTitle,
    })),
  );
}

/**
 * The desktop notification, for the case the sound cannot cover: the window is
 * in the background, so there is nothing on screen to look at.
 *
 * Silent about a browser that has no `Notification` at all, and about a user
 * who has said no — asking again on every notification is how a permission
 * prompt becomes a nuisance. Anything else, and the first one asks.
 */
function fireWebNotification(
  title: string,
  body: string,
  tag: string,
  taskLabel?: string,
  taskName?: string,
) {
  if (!("Notification" in window)) return;
  if (Notification.permission === "granted") {
    // "Implementing the latch — codetoaster · main": the projected label and
    // the stable name, deduplicated, since they are often the same string.
    const metaParts = [...new Set([taskLabel, taskName].filter(Boolean))];
    const metaLine = metaParts.length > 0 ? metaParts.join(" — ") : undefined;
    const fullBody = [metaLine, body].filter(Boolean).join("\n") || undefined;

    const n = new Notification(title || "Terminal notification", { body: fullBody, tag });
    setTimeout(() => n.close(), 5000);
  } else if (Notification.permission !== "denied") {
    Notification.requestPermission();
  }
}

/**
 * How a mutation's failure reaches the user.
 *
 * The rule, in one place so it is not re-decided at each call site: **every
 * failure is toasted unless the caller says it is showing the message itself.**
 * Toasting by default is what keeps a fire-and-forget mutation — `void
 * renameTask(...)`, the sidebar's close — from failing in silence, and those
 * are most of them; a component with nowhere to put an error has to be able to
 * not think about this.
 *
 * `inline` is the opt-out, and it is a property of the *call*, not of the
 * mutation: `createTask` is reached from the composer, which has a slot under
 * its textarea, and from the sidebar's New task button, which has none. Only
 * the component knows which it is.
 */
export interface RequestOptions {
  /** The caller renders this failure itself, so the toast would be the second
   * copy of it. */
  inline?: boolean;
}

async function request<T>(
  input: string,
  init: RequestInit,
  failure: string,
  { inline = false }: RequestOptions = {},
): Promise<TaskResult<T>> {
  const report = (description: string) => {
    if (!inline) toast.error(failure, { description });
  };
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (cause) {
    // A fetch that never reached the daemon: it is down, or the browser is
    // offline. Worth saying plainly rather than as a status code.
    const error = { status: 0, message: cause instanceof Error ? cause.message : "Network error" };
    report(error.message);
    return { ok: false, error };
  }

  if (!response.ok) {
    // The routes answer `{ error }` on failure; a body that is not JSON at all
    // means something upstream of them, so fall back to the status line.
    let message = response.statusText || `HTTP ${response.status}`;
    try {
      const body = await response.json();
      if (typeof body?.error === "string") message = body.error;
    } catch {
      // Keep the status line.
    }
    const error = { status: response.status, message };
    report(message);
    return { ok: false, error };
  }

  return { ok: true, value: (await response.json()) as T };
}

/** A task's routes, on whichever machine holds it. */
const taskUrl = (id: string, rest = "") => `${apiBase(machineOfTask(id))}/tasks/${id}${rest}`;

export function TaskProvider({ children }: { children: ReactNode }) {
  const hub = usePtyHub();
  // Read from the socket callbacks, which are bound once per machine list.
  const hubRef = useRef(hub);
  hubRef.current = hub;
  const order = hub.keys;
  const orderRef = useRef(order);
  orderRef.current = order;
  const isConnected = hub.get(undefined).isConnected;

  /**
   * One slice per machine, local under `undefined` (`machine-slices.ts`). Each
   * socket's frames update its own machine's slice, so a peer dropping or
   * re-sending its list leaves every other machine's rows as they were.
   */
  const [slices, setSlices] = useState<ReadonlyMap<MachineKey, MachineSlice>>(
    () => new Map([[undefined, EMPTY_SLICE]]),
  );
  const slicesRef = useRef(slices);
  slicesRef.current = slices;
  const updateSlice = useCallback(
    (machine: MachineKey, fn: (slice: MachineSlice) => MachineSlice) =>
      setSlices((prev) => {
        const current = prev.get(machine) ?? EMPTY_SLICE;
        const next = fn(current);
        return next === current ? prev : new Map(prev).set(machine, next);
      }),
    [],
  );
  const updateTasks = useCallback(
    (machine: MachineKey, fn: (tasks: MachineTask[]) => MachineTask[]) =>
      updateSlice(machine, (slice) => {
        const tasks = fn(slice.tasks);
        return tasks === slice.tasks ? slice : { ...slice, tasks };
      }),
    [updateSlice],
  );

  const mergedRef = useRef<MergedLists | undefined>(undefined);
  const merged = useMemo(() => {
    const next = mergeSlices(order, slices, mergedRef.current);
    mergedRef.current = next;
    return next;
  }, [order, slices]);
  const { tasks, projects, unclaimed, archived: archivedTasks } = merged;
  const local = slices.get(undefined) ?? EMPTY_SLICE;
  const loaded = local.loaded;
  const home = local.home;

  // Rewritten in render, not in an effect: the panes a render mounts fetch
  // from their own effects, which run before this provider's, and a peer
  // task's first request has to know where to go. Derived from state alone,
  // so writing it twice is writing the same thing.
  const ids = useMemo(() => machineIds(order, slices), [order, slices]);
  setMachineIds(ids.tasks);

  const peerNames = hub.machines?.peers;
  // Kept by value, so a task delta — which is a new slice map — does not hand
  // the sidebar a new `peers` array to re-render over.
  const peerSignature = JSON.stringify(peerStates(peerNames ?? [], slices));
  const peers = useMemo<PeerState[]>(() => JSON.parse(peerSignature), [peerSignature]);
  const machinesKnown = hub.machines !== null;
  // Every list that could ever arrive has: the machine list is known and each
  // peer has either answered or failed. What a stored-layout sweep and a
  // missing-task bounce both have to wait for.
  const settled = loaded && machinesKnown && peers.every((p) => p.settled);
  // Stricter: a peer that has never answered this session leaves its tasks'
  // stored layouts unaccounted for, and sweeping then would delete them.
  const sweepable = loaded && machinesKnown && peers.every((p) => slices.get(p.name)?.everLoaded);

  const [activity, setActivity] = useState<Record<string, boolean>>({});
  const tasksRef = useRef<MachineTask[]>([]);
  tasksRef.current = tasks;
  /** Whether anything has ever asked for the archived list. `archivedTasks`
   * being empty cannot answer that — an account with nothing archived looks
   * identical — and the difference decides whether archiving a task has to go
   * and refetch. */
  const archivedAskedRef = useRef(false);
  // The machines whose snapshot has already been asked for on the connection
  // open now. Two things ask — the socket's own `onConnect` and the effect
  // below — and exactly one of them should get to.
  const askedRef = useRef(new Set<MachineKey>());
  /**
   * Which task the shell is showing (§7.3), written by `TaskShell`.
   *
   * A ref rather than state, because nothing renders it: it is read once, from
   * inside the socket handler, to decide whether a notification is about
   * something the user is already looking at. Held here rather than in a pane
   * because the tasks that need to ring are precisely the ones with no pane
   * mounted — the whole point of a notification is that you are elsewhere.
   */
  const viewedTaskIdRef = useRef<string | null>(null);
  const setViewedTask = useCallback((id: string | null) => {
    viewedTaskIdRef.current = id;
  }, []);

  useEffect(() => {
    const sendTo = (machine: MachineKey, message: ClientMessage) =>
      hubRef.current.get(machine).send(message);

    const onMessage = (machine: MachineKey, message: ServerMessage) => {
      // Machine load (TASK-149), handed straight to its own store: it arrives
      // every two seconds, and nothing in this provider's state should
      // re-render for it. Each machine's into its own (TASK-162): the rail
      // shows whichever machine the task on screen runs on.
      if (message.type === "loadHistory") {
        systemLoadOf(machine).replace(message);
        return;
      }
      if (message.type === "load") {
        systemLoadOf(machine).append(message);
        return;
      }
      // The peer list changed (TASK-159.5). `PtyProvider` takes it before the
      // router and re-reads the list; nothing in the task lists moves until a
      // new peer's own snapshot lands, so there is nothing here to do.
      if (message.type === "machines") return;

      if (message.type === "tasks") {
        // Asked for, whichever ask it answers, so the connected effect below
        // does not ask again when a peer's arrival marks it connected.
        askedRef.current.add(machine);
        updateSlice(machine, (slice) => applySnapshot(slice, message, machine));
        return;
      }

      if (message.type === "task") {
        updateTasks(machine, (prev) => applyTaskDelta(prev, message.task, machine));
        return;
      }

      if (message.type === "activity") {
        setActivity((prev) => ({ ...prev, [message.taskId]: message.active }));
        // Either edge carries the stamps the server just wrote — no row comes
        // with them, so this is the only chance to update the task before the
        // next snapshot. Keeping a busy task where it is is what stops busy
        // tasks racing each other for the top.
        updateTasks(machine, (prev) => applyActivityStamps(prev, message));
        return;
      }

      if (message.type === "notification") {
        const { taskId } = message;
        // Already being looked at, and the user is here: `AgentPane` is
        // showing whatever provoked this, so ringing would be telling them
        // about something on their screen.
        if (taskId === viewedTaskIdRef.current && document.hasFocus()) {
          sendTo(machine, { type: "acknowledge", taskId });
        } else {
          playNotificationSound();
        }
        // Separate test, not an `else`: a notification for the viewed task
        // raised while the window is in the background is still one the user
        // cannot see, and the desktop is the only place left to put it. The
        // sound above stays suppressed for it either way.
        if (!document.hasFocus()) {
          const task = tasksRef.current.find((t) => t.id === taskId);
          fireWebNotification(
            message.title,
            message.body,
            `codetoaster-${taskId}`,
            // The projected label and the stable name, which read as
            // "Implementing the latch — codetoaster · main". Projected over
            // the whole list, because a title several tasks share is no help
            // in a notification either (naming.ts).
            taskDisplayNames(tasksRef.current).get(taskId),
            task?.title,
          );
        }
        return;
      }

      // The task's checkout moved under whatever is showing it (TASK-103).
      // The server said what changed; `invalidationsFor` decides what that
      // makes stale, and `invalidateQueries`' default `refetchType: "active"`
      // means only mounted views actually refetch.
      //
      // A task with no worktree runs in its project's own directory, which is
      // the tree the composer's Explorer browses under the project root
      // (TASK-106) — so that root's caches are stale too. On the task's own
      // machine: a peer's `general` and ours share an id, and only the root
      // carrying the machine keeps a peer's change off our tree (TASK-159.5).
      if (message.type === "changed") {
        const task = tasksRef.current.find((t) => t.id === message.taskId);
        const extra =
          task && task.worktreePath === null
            ? [rootId(projectRoot(task.projectId, task.machine))]
            : [];
        // What each root's file listing already holds, for a frame naming
        // ignored paths (TASK-130): a build writing under a listed `dist`
        // has nothing to tell the listing.
        const listedIgnored = (id: string) =>
          ignoredEntriesOf(queryClient.getQueryData<FilesResponse>(taskKeys.files(id)));
        const roots = [message.taskId, ...extra];
        const keys = invalidationsFor(message, roots, listedIgnored);
        for (const queryKey of keys) {
          void queryClient.invalidateQueries({ queryKey });
        }
        // And the rows showing those paths flash (TASK-136). An overflow
        // (`files: null`) names nothing: a checkout or an install moved
        // everything, and lighting every row says nothing about where.
        for (const id of roots) {
          changePulses.record(id, message.files ?? [], message.ignored ?? []);
        }
        return;
      }

      // A task's subagents wrote, or its agent's state moved under their
      // statuses (TASK-173). Task ids are unique across machines, so the task
      // id alone addresses the caches, as it does for `changed`.
      if (message.type === "subagents") {
        for (const queryKey of subagentInvalidations(message)) {
          // React Query folds an invalidation into a first load still in
          // flight, so a line written after the server read the file would be
          // lost until the next write — never, for an agent that has just
          // finished. Ask again once that load lands.
          const query = queryClient.getQueryCache().find({ queryKey, exact: true });
          const firstLoad =
            query?.state.fetchStatus === "fetching" && query.state.data === undefined ? query.promise : undefined;
          void queryClient.invalidateQueries({ queryKey });
          if (firstLoad) {
            void firstLoad.then(
              () => queryClient.invalidateQueries({ queryKey }),
              () => {},
            );
          }
        }
        return;
      }

      // Only the client-wide ones get here: an error the server could address
      // to a PTY goes to that terminal's grid instead (§7.4). This is bad
      // JSON, an unknown message type, a task or project that is gone —
      // nothing a terminal could sensibly display, and there may be several on
      // screen anyway.
      if (message.type === "error") {
        console.error("Socket error:", machine ?? "", message.message);
        toast.error(
          machine === undefined ? "The server refused a request" : `${machine} refused a request`,
          { description: message.message },
        );
      }
    };

    const unsubscribes = order.map((machine) =>
      hubRef.current.get(machine).subscribe({
        onMessage: (message) => onMessage(machine, message),
        onConnect: () => {
          // The server sends the snapshot only when asked. v1 asked from
          // `handleTerminalReady`, which meant the list arrived because a
          // *terminal* had mounted — so a route with no terminal never got
          // one. Asking here is the store's own business, and it is also what
          // makes a reconnect recover: the ptyIds we are holding stopped being
          // true the moment the socket dropped.
          askedRef.current.add(machine);
          sendTo(machine, { type: "list" });
        },
        onDisconnect: () => {
          // The list we hold is from before the drop, and a reconnect is
          // exactly when its ptyIds stop being true. Saying "not loaded" is
          // what stops the UI acting on it until the fresh snapshot lands.
          //
          // The rows themselves stay. For this machine that is what it always
          // did; for a peer it is what lets the sidebar show its tasks as
          // offline rather than have them vanish.
          askedRef.current.delete(machine);
          updateSlice(machine, (slice) =>
            slice.loaded || !slice.dropped ? { ...slice, loaded: false, dropped: true } : slice,
          );
          systemLoadOf(machine).reset();
        },
      }),
    );
    // A peer counts as connected only once its snapshot lands, so the effect
    // below cannot catch one whose socket opened before this subscribed (a
    // remount of this provider): nothing would ever ask it for the list it
    // waits on. Asked here instead; `send` drops it on a socket not open yet,
    // whose `onConnect` asks in its turn. Not latched, since this cannot tell
    // whether it went; the snapshot latches it. One already marked connected
    // is the effect below's to ask.
    for (const machine of order) {
      if (machine === undefined || askedRef.current.has(machine)) continue;
      if (!hubRef.current.get(machine).isConnected) sendTo(machine, { type: "list" });
    }
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [order, updateSlice, updateTasks]);

  // A socket may already be open when this mounts — a remount inside a live
  // page, React running effects in an order that puts the connection first, or
  // a peer whose socket the hub opened before this subscribed. `onConnect`
  // only ever fires on a transition, so without this the store would sit
  // empty until the next reconnect.
  //
  // Latched against `onConnect`, which runs in the socket's open handler and
  // so has already fired by the time this effect sees the machine connected.
  // Without the latch every connect asks twice, and each ask costs a full
  // task snapshot serialized and sent to this client.
  const connectedSignature = order.map((m) => (hub.get(m).isConnected ? "1" : "0")).join("");
  useEffect(() => {
    for (const machine of orderRef.current) {
      const pty = hubRef.current.get(machine);
      if (!pty.isConnected || askedRef.current.has(machine)) continue;
      askedRef.current.add(machine);
      pty.send({ type: "list" });
    }
  }, [connectedSignature]);

  // What this client is still allowed to keep on disk.
  //
  // Both stores are keyed by task id and neither is swept by anything else, so
  // a task removed here — archived, deleted, or closed from another client —
  // otherwise leaves its layout and its view state in `localStorage` for good.
  //
  // Guarded for the reason the store keeps `loaded` at all: before the first
  // snapshot, and after a drop, "no tasks" and "not told yet" look identical —
  // and sweeping against a list we have not been given would wipe every layout
  // on the page. With peers that is every machine's list: one that has not
  // answered this session would have its tasks' layouts swept as strangers.
  //
  // The composer's project roots (`project:<id>`, TASK-106) keep a layout and
  // view state too — the tabs opened from a project's Explorer while a prompt
  // is being written — so every listed project is valid as well, and a
  // deleted project's entries go the way a deleted task's do. The projects
  // ride the same snapshot that sets `loaded`, so they are never "not told
  // yet" while the tasks are known.
  useEffect(() => {
    if (!sweepable) return;
    const ids = new Set(tasks.map((t) => t.id));
    for (const p of projects) ids.add(rootId(projectRoot(p.id, p.machine)));
    retainTaskViewStates(ids);
    retainLayouts(ids);
    changePulses.retain(ids);
  }, [tasks, projects, sweepable]);

  const createTask = useCallback(
    async ({ machine, ...options }: CreateTaskOptions = {}, reporting?: RequestOptions) => {
      // On the machine the caller named, which is its project's (TASK-159.5).
      // The body is the rest: the peer knows its project by the bare id.
      const result = await request<TaskInfo>(
        `${apiBase(machine)}/tasks`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options),
        },
        "Could not start the task",
        reporting,
      );
      // Seeded from the answer, the same upsert the socket's `task` delta
      // does. The two are separate transports racing each other, and a caller
      // that navigates to what it just created — the composer does — would
      // otherwise land on `/t/$slug` in the frame before the broadcast, where
      // the route's missing-task guard reads "loaded, and no such task" and
      // bounces it straight back to `/`, taking the typed prompt with it. The
      // next broadcast overwrites this row either way.
      //
      // Sorted like every other delta, and for the same reason: a bare append
      // puts the newest task at the *bottom* of a list ordered by recency,
      // where it sits looking like the oldest thing on screen until the next
      // snapshot arrives to move it (TASK-101).
      if (result.ok) {
        const created = result.value;
        updateTasks(machine, (prev) => seedTask(prev, created, machine));
      }
      return result;
    },
    [updateTasks],
  );

  const renameTask = useCallback(
    (id: string, title: string) =>
      request<TaskInfo>(
        taskUrl(id),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        },
        "Could not rename the task",
      ),
    [],
  );

  const closeTask = useCallback(
    (id: string) =>
      request<TaskInfo>(taskUrl(id, "/close"), { method: "POST" }, "Could not close the task"),
    [],
  );

  const resumeTask = useCallback(
    (id: string, options: ResumeTaskOptions = {}, reporting?: RequestOptions) =>
      request<TaskInfo>(
        taskUrl(id, "/resume"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options),
        },
        "Could not resume the task",
        reporting,
      ),
    [],
  );

  const resolveWip = useCallback(
    (id: string, action: "apply" | "discard") =>
      request<{ done: boolean; task: TaskInfo }>(
        taskUrl(id, "/wip"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        },
        "Could not act on the snapshot",
      ),
    [],
  );

  // DELETE with a body, matching the route: the thing being deleted is defined
  // by having no task, so there is no id to put in the path, and a filesystem
  // path in a URL is the encoding mistake this must not make.
  //
  // Nothing is seeded from the answer the way `createTask` seeds a row. The
  // server re-broadcasts the whole list once the directory is gone, and a
  // section that vanished optimistically would come back if the removal failed
  // — which, for the one control in the app that destroys uncommitted work, is
  // the wrong direction to be wrong in.
  const deleteUnclaimedWorktree = useCallback(
    (path: string, machine?: string) =>
      request<{ deleted: boolean }>(
        `${apiBase(machine)}/worktrees/unclaimed`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path }),
        },
        "Could not remove the worktree",
      ),
    [],
  );

  const loadArchivedTasks = useCallback(async () => {
    // Peers that are online now; an offline one keeps the rows it last gave.
    const online = orderRef.current.filter(
      (m): m is string => m !== undefined && !!slicesRef.current.get(m)?.loaded,
    );
    const [result, ...peerResults] = await Promise.all([
      request<TaskInfo[]>(
        "/api/tasks?lifecycle=archived",
        { method: "GET" },
        "Could not load the archived tasks",
      ),
      // Not toasted: a peer that fails here is about to be shown offline,
      // which says it better.
      ...online.map((machine) =>
        request<TaskInfo[]>(
          `${apiBase(machine)}/tasks?lifecycle=archived`,
          { method: "GET" },
          "",
          { inline: true },
        ),
      ),
    ]);
    // Latched before the guard below, not after: a failed fetch still means
    // something asked, and the alternative is an archive that quietly stops
    // refetching because the one load that ran happened to fail.
    archivedAskedRef.current = true;
    const answers: Array<[MachineKey, TaskResult<TaskInfo[]>]> = [
      [undefined, result!],
      ...online.map((m, i): [MachineKey, TaskResult<TaskInfo[]>] => [m, peerResults[i]!]),
    ];
    for (const [machine, answer] of answers) {
      if (!answer.ok) continue;
      const rows = answer.value.map((t) => stamp(t, machine));
      updateSlice(machine, (slice) => ({ ...slice, archived: rows }));
    }
    return result!;
  }, [updateSlice]);

  // A peer that comes online after the list was asked for — the toggle was
  // already on at load, or it came back from a drop — has not been asked, so
  // ask again. Only once something has wanted the list, and only on a peer
  // joining: one leaving keeps the rows it last gave.
  const onlinePeers = peers.filter((p) => p.online).map((p) => p.name);
  const onlineRef = useRef<ReadonlySet<string>>(new Set());
  const onlineSignature = onlinePeers.join("\0");
  useEffect(() => {
    const now = new Set(onlineSignature ? onlineSignature.split("\0") : []);
    const joined = [...now].some((name) => !onlineRef.current.has(name));
    onlineRef.current = now;
    if (joined && archivedAskedRef.current) void loadArchivedTasks();
  }, [onlineSignature, loadArchivedTasks]);

  const archivePreview = useCallback(
    (id: string) =>
      request<ArchivePreview>(
        taskUrl(id, "/archive"),
        { method: "GET" },
        "Could not check what archiving would remove",
        // The dialog is showing this, and it is the dialog's whole subject.
        { inline: true },
      ),
    [],
  );

  const archiveTask = useCallback(
    async (id: string) => {
      const result = await request<ArchiveResponse>(
        taskUrl(id, "/archive"),
        { method: "POST" },
        "Could not archive the task",
      );
      // The row leaves `tasks` by way of the server's broadcast. Nothing
      // brings it into `archivedTasks`, though — that list is fetched, never
      // pushed — so a sidebar with the toggle on would watch the task vanish
      // from both. Refetch, but only if anything ever asked for the list.
      if (result.ok && archivedAskedRef.current) void loadArchivedTasks();
      // Success is normally silent — the row leaving the list is the feedback —
      // with one exception. A branch archive would not delete is a thing left
      // standing on the user's disk that they did not ask to keep, and the
      // dialog could only ever have predicted it from a status read moments
      // earlier. `branchKept` is the server's sentence saying why.
      if (result.ok && result.value.branchKept) {
        toast.success("Task archived", { description: result.value.branchKept });
      }
      return result;
    },
    [loadArchivedTasks],
  );

  const dropArchived = useCallback(
    (id: string) =>
      setSlices((prev) => {
        let next: Map<MachineKey, MachineSlice> | null = null;
        for (const [machine, slice] of prev) {
          if (!slice.archived.some((t) => t.id === id)) continue;
          next ??= new Map(prev);
          next.set(machine, { ...slice, archived: slice.archived.filter((t) => t.id !== id) });
        }
        return next ?? prev;
      }),
    [],
  );

  const deleteTaskForGood = useCallback(
    async (id: string) => {
      const result = await request<DeleteResponse>(
        taskUrl(id, "/delete"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The route requires this, and requires it in the *request* rather
          // than trusting that a dialog stood in front of it. Nothing here may
          // default it: a caller that reached this by a replayed fetch or a
          // shortcut nobody meant to press should not be able to spend a
          // user's work.
          body: JSON.stringify({ confirm: true }),
        },
        "Could not delete the task",
      );
      // Dropped locally, because no broadcast covers this list. Only on
      // success: a row that vanished optimistically would come back if the
      // delete failed, which for the one operation with no way back is the
      // wrong direction to be wrong in.
      if (result.ok) dropArchived(id);
      // Same exception as `archiveTask`, and here there was no preview at all
      // to have warned them: the delete dialog asks about the task, and the
      // branch it declines to remove is the one thing left over to report.
      if (result.ok && result.value.branchKept) {
        toast.success("Task deleted", { description: result.value.branchKept });
      }
      return result;
    },
    [dropArchived],
  );

  const unarchivePreview = useCallback(
    (id: string) =>
      request<UnarchivePreview>(
        taskUrl(id, "/unarchive"),
        { method: "GET" },
        "Could not check what unarchiving would restore",
        { inline: true },
      ),
    [],
  );

  const unarchiveTask = useCallback(
    async (id: string) => {
      const machine = machineOfTask(id);
      const result = await request<UnarchiveResponse>(
        taskUrl(id, "/unarchive"),
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
        "Could not unarchive the task",
      );
      if (result.ok) {
        const restored = result.value.task;
        // Seeded the way `createTask` seeds a row, and for its reason: the
        // caller navigates to this task next, and the route's missing-task
        // guard reads `tasks`. The broadcast that follows overwrites it either
        // way.
        updateTasks(machine, (prev) => seedTask(prev, restored, machine));
        // No broadcast covers this list, so the row leaves it here.
        dropArchived(id);
      } else if (archivedAskedRef.current) {
        // A failure is not proof the row is still archived: a restore git
        // refused fails after the server has flipped it to suspended, and the
        // broadcast has already put it in `tasks`. Refetched rather than
        // guessed, so the row is not left in both lists offering an Unarchive
        // that can only 409.
        void loadArchivedTasks();
      }
      return result;
    },
    [loadArchivedTasks, updateTasks, dropArchived],
  );

  const openShell = useCallback(
    (id: string) =>
      request<{ ptyId: string; task: TaskInfo }>(
        taskUrl(id, "/shell"),
        { method: "POST" },
        "Could not open a shell",
      ),
    [],
  );

  const closeShell = useCallback(
    (id: string, ptyId: string) =>
      request<{ task: TaskInfo }>(
        taskUrl(id, `/shell/${ptyId}`),
        { method: "DELETE" },
        "Could not close the shell",
      ),
    [],
  );

  // The id is the client's to mint: the socket has no reply channel, so a
  // server-assigned one would only come back with the next broadcast and the
  // caller could not tell which project in it was the one it just asked for.
  //
  // On the machine the dialog chose (TASK-159.5): its socket, and so its
  // table and its disk, which is where the path was browsed.
  // A project message goes over its machine's socket, which drops a frame it
  // cannot send: there is no reply to notice the absence by. A peer's socket
  // can be down while a dialog naming it is open (TASK-159.5), so that case is
  // said rather than lost with the form.
  const sendProjectMessage = useCallback(
    (machine: string | undefined, message: ClientMessage, what: string) => {
      const target = hubRef.current.get(machine);
      if (machine !== undefined && !target.isConnected) {
        toast.error(`Could not ${what}`, { description: `${machine} is not connected.` });
        return;
      }
      target.send(message);
    },
    [],
  );

  const createProject = useCallback(
    (name: string, initialPath: string, settings?: Partial<ProjectSettings>, machine?: string) => {
      const id = generateUUID();
      sendProjectMessage(
        machine,
        { type: "createProject", id, name, initialPath, settings },
        `create ${name}`,
      );
      return id;
    },
    [sendProjectMessage],
  );

  /** Rename a project, move it, and set what it decides for its tasks.
   *
   * `settings` is a patch: a field left out keeps what the project has, so the
   * rename dialog can send none of them without clearing a setup command it
   * never showed. There is no reply to wait for — the server re-broadcasts the
   * whole list, the same as create and delete. */
  const updateProject = useCallback(
    (
      id: string,
      name: string,
      initialPath: string,
      settings?: Partial<ProjectSettings>,
      machine?: string,
    ) =>
      sendProjectMessage(
        machine,
        { type: "updateProject", id, name, initialPath, settings },
        `save ${name}`,
      ),
    [sendProjectMessage],
  );

  const deleteProject = useCallback(
    (id: string, machine?: string) =>
      sendProjectMessage(machine, { type: "deleteProject", id }, "delete the project"),
    [sendProjectMessage],
  );

  const taskById = useCallback((id: string) => tasksRef.current.find((t) => t.id === id), []);

  const homeOf = useCallback(
    (machine?: string) => (slicesRef.current.get(machine) ?? EMPTY_SLICE).home,
    [],
  );

  const taskPending = useCallback(
    (id: string) => loaded && !settled && !tasksRef.current.some((t) => t.id === id),
    [loaded, settled],
  );

  const self = hub.machines?.self ?? "";

  const value = useMemo<TaskContextValue>(
    () => ({
      tasks,
      projects,
      unclaimed,
      home,
      homeOf,
      self,
      peers,
      machinesKnown,
      taskPending,
      loaded,
      isConnected,
      activity,
      taskById,
      createTask,
      renameTask,
      closeTask,
      resumeTask,
      resolveWip,
      deleteUnclaimedWorktree,
      archivedTasks,
      loadArchivedTasks,
      archivePreview,
      archiveTask,
      deleteTaskForGood,
      unarchivePreview,
      unarchiveTask,
      openShell,
      closeShell,
      setViewedTask,
      createProject,
      updateProject,
      deleteProject,
    }),
    [
      tasks,
      projects,
      unclaimed,
      home,
      homeOf,
      self,
      peers,
      machinesKnown,
      taskPending,
      loaded,
      isConnected,
      activity,
      taskById,
      createTask,
      renameTask,
      closeTask,
      resumeTask,
      resolveWip,
      deleteUnclaimedWorktree,
      archivedTasks,
      loadArchivedTasks,
      archivePreview,
      archiveTask,
      deleteTaskForGood,
      unarchivePreview,
      unarchiveTask,
      openShell,
      closeShell,
      setViewedTask,
      createProject,
      updateProject,
      deleteProject,
    ],
  );

  return <TaskContext.Provider value={value}>{children}</TaskContext.Provider>;
}

export function useTasks(): TaskContextValue {
  const value = useContext(TaskContext);
  if (!value) throw new Error("useTasks must be used within a TaskProvider");
  return value;
}
