import type { ServerWebSocket } from "bun";
import type { AgentState, Lifecycle, TitleSource, WorktreeState } from "../db";
import type { BranchStatus } from "../worktree/status";
import type { TerminalTunnel } from "../federation/tunnel";

/** What a project decides on behalf of the tasks started in it.
 *
 * All of it is on the wire so the composer can *show* what "Project default"
 * will resolve to before anything is submitted. The resolution itself stays
 * the server's, in `createTask`, so the HTTP API and the CLI inherit it
 * without having to ask — the client sends only what the user actually
 * overrode.
 *
 * `null` is a real value here and means unset: it hands the choice back to
 * whatever Claude Code or git would have done anyway, which is why none of
 * these carry a default. An empty string is not a way of saying it — the
 * writer turns one back into `null` — because a project storing `""` as its
 * model would put an empty `--model` on the agent's argv. */
export interface ProjectSettings {
  defaultModel: string | null;
  defaultPermissionMode: string | null;
  /** Which agent this project's tasks run on: a *name* in the daemon's profile
   * registry, never a command (TASK-89). Null is unset and resolves to
   * `claude`, which is the one place a null here does not hand the choice back
   * to the agent — there is no such thing as a task running on nothing.
   *
   * Refused rather than stored when the registry does not hold the name: a
   * project whose default names a profile this daemon has never heard of would
   * fail every create started in it, at the point where the user has already
   * typed a prompt. */
  defaultProfile: string | null;
  /** What a new worktree branches from. Null means the project's HEAD, which
   * is what `git worktree add` does when told nothing. */
  defaultBaseRef: string | null;
  /** Run after a worktree is created, in the agent's own terminal (§5.6). */
  setupCommand: string | null;
  /** Ignored-but-needed files to copy into a new worktree, one per line — the
   * `.env` that `git add -A` will not carry through a WIP snapshot. */
  worktreeCopy: string | null;
  /** Whether the composer's worktree toggle starts on. A boolean here and an
   * INTEGER in SQLite, converted at the projection rather than left for every
   * reader to remember. */
  worktreeDefault: boolean;
}

export interface ProjectInfo extends ProjectSettings {
  id: string;
  name: string;
  initialPath: string;
  /** Ordered by hand, not by recency: this is the v1 sidebar's grouping, which
   * TASK-25 replaces with the recency list §7.5 describes. */
  taskIds: string[];
  /** Where the project sits in the sidebar (TASK-141): the highest `rankAt`
   * of any of its tasks, archived ones included, so archiving cannot move it.
   * Null for a project that has never had a task. Carried by the `tasks`
   * snapshot only, and absent from an older daemon: the client reads absent
   * as null. */
  rankAt?: number | null;
}

// Client -> Server messages
//
// Terminal traffic is addressed by ptyId, the id of the pseudo-terminal it
// belongs to. One client can hold several PTYs open at once (one per terminal
// tab), and never shows the same PTY twice — so clientId stays unique within a
// PTY's client map and no separate view id is needed, which is what makes
// `${clientId}:${ptyId}` a sufficient connection address
// (docs/v2-architecture.md §5.3).
//
// A task is addressed by taskId and its terminals by ptyId: the task is the
// durable thing, and it survives the process that runs it.
// Creating and renaming a task are not here: they run git, spawn processes and
// fail in ways that want a status code and a body, so they are HTTP
// (POST /api/tasks, PATCH /api/tasks/:id — §5.3). The socket carries terminal
// traffic and the push channel.
export type ClientMessage =
  | { type: "attach"; ptyId: string; cols?: number; rows?: number }
  // Without a ptyId, detaches the client from every PTY it holds.
  | { type: "detach"; ptyId?: string }
  | { type: "input"; ptyId: string; data: string }
  // null cols/rows mean "this client is no longer measuring this PTY" — a
  // terminal in a hidden tab, which must keep receiving output without
  // constraining smallest-wins negotiation with its stale layout.
  | { type: "resize"; ptyId: string; cols: number | null; rows: number | null }
  | { type: "list" }
  // Addressed by task, not by PTY: these are things done to the work, and a
  // task owns however many terminals it has open.
  | { type: "kill"; taskId: string }
  | { type: "acknowledge"; taskId: string }
  | { type: "reorder"; projects: Array<{ id: string; taskIds: string[] }> }
  | {
      type: "createProject";
      id: string;
      name: string;
      initialPath: string;
      /** What the project starts out deciding for its tasks. Optional because
       * the CLI and any other caller may have no opinion, but the dialog sends
       * all of it: a project created without its defaults has to be reopened
       * to finish, which is what having two different project forms cost
       * (TASK-81). Applied in the same write as the identity columns, so the
       * project is never broadcast without them. */
      settings?: Partial<ProjectSettings>;
    }
  | {
      type: "updateProject";
      id: string;
      name: string;
      initialPath: string;
      /** A patch, not a replacement: a field left out keeps what the project
       * has. The rename dialog sends none of these and must not silently
       * clear a setup command it never showed the user. */
      settings?: Partial<ProjectSettings>;
    }
  | { type: "deleteProject"; id: string };

// Server -> Client messages
export type ServerMessage =
  // Carries the task as well as the terminal: it is what tells a client which
  // task it is now looking at, and a client cannot map ptyId to taskId until
  // the list arrives — which is after this.
  | { type: "attached"; ptyId: string; taskId: string }
  | { type: "restore"; ptyId: string; data: string; size: { cols: number; rows: number }; cursor: { x: number; y: number }; cursorHidden: boolean; mouseEncoding: string }
  | { type: "data"; ptyId: string; data: string }
  | { type: "resize"; ptyId: string; cols: number; rows: number }
  | { type: "exit"; ptyId: string; code: number }
  // Addressed to the PTY that provoked it wherever there is one: `attach` and
  // `input` both name a ptyId, and their refusals ("Terminal … not found",
  // "Not attached to terminal …") are the only explanation the grid that
  // asked is going to get. A client showing several terminals cannot place an
  // unaddressed one — painting it into all of them is wrong and dropping it
  // leaves a dead terminal with no reason given — so ptyId is absent only for
  // failures that really are client-wide (bad JSON, an unknown type, a task or
  // project that does not exist).
  | { type: "error"; message: string; ptyId?: string }
  // The whole list, sent on connect and whenever the shape of it changes.
  //
  // `unclaimed` rides the snapshot rather than a message of its own because it
  // changes for the same reasons the list does — the boot sweep runs, or the
  // user deletes one — and it is never large.
  //
  // Always sent, and empty means "none found so far" rather than "not looked
  // yet". The two are worth conflating here and nowhere else: before the sweep
  // has run we have no evidence of an unclaimed checkout, and a band warning
  // about work we have not found would be worse than the moment of silence.
  // Optional only so an older client is not a parse error.
  // `home` rides the snapshot as the per-server constant it is, so a client can
  // write a path the way a shell would — `~/projects/thing`, not
  // `/Users/someone/projects/thing`. Once per snapshot rather than once per
  // task, and absent from the `task` delta below for the same reason: it cannot
  // change while the daemon is up.
  | {
      type: "tasks";
      list: TaskInfo[];
      projects: ProjectInfo[];
      unclaimed?: UnclaimedInfo[];
      home?: string;
    }
  // One row changed. A delta rather than a fresh snapshot, so a busy agent
  // does not re-send every task on every state transition.
  | { type: "task"; task: TaskInfo }
  // Liveness, and the stamps that edge left on the row. They ride this
  // message because activity is the one recency change that never sends a
  // row: without them the client's list would keep the ages and the order it
  // was last given until some unrelated create or close provoked a snapshot.
  // `at` is the age stamp (`lastActiveAt`), written on both edges. `rankAt` is
  // present only when the edge moved the task's rank — the agent waking after
  // a real quiet gap (TASK-116) — and absent on every other edge. A rank moved
  // by input arrives as a `task` delta instead, as does every shell stamp:
  // this frame is the agent's alone. Both are absent from an older daemon,
  // and from the bare falling edge a suspend, a delete or a discarded resume
  // attempt sends for an agent it killed mid-burst, which stamped nothing.
  | { type: "activity"; taskId: string; active: boolean; at?: number; rankAt?: number }
  | { type: "notification"; taskId: string; title: string; body: string }
  // The task's checkout changed underneath whatever a client is showing of it
  // (TASK-103). Coarse on purpose: it names what kind of thing moved and, when
  // the burst was small enough for the list to mean anything, which files —
  // `null` is "too many to name, assume everything". The client turns this
  // into query invalidations; nothing is re-read on the server's behalf.
  // `ignored` is the part of the burst the repository ignores (TASK-130),
  // apart from `files` because only the tree and an open tab ever show it;
  // absent when there is none. `gone` is the ones of those that were removed
  // rather than written.
  | {
      type: "changed";
      taskId: string;
      files: string[] | null;
      history: boolean;
      ignored?: string[];
      gone?: string[];
    }
  // Some of the task's subagents wrote to their files (TASK-173): one
  // started, added a line or finished. Names them and carries nothing else;
  // the client refetches the list, and the transcripts it is showing from the
  // offset it got to.
  | { type: "subagents"; taskId: string; agents: string[] }
  // Machine-wide load (TASK-149). The history goes to a socket once, as it
  // opens; every tick after that is one `load` to every client.
  | LoadHistoryMessage
  | LoadSampleMessage
  // Federation (TASK-159.5): this daemon's peer list changed, because
  // Tailscale discovery found a machine. Carries nothing; the client asks
  // `/api/machines` again, the same as it does on every connect.
  | { type: "machines" };

/** One tick of the daemon's machine-wide load sampler (TASK-149). */
export interface LoadSample {
  /** When it was taken, on the daemon's clock. */
  at: number;
  /** Busy share of all cores since the previous tick, 0–100 to one decimal.
   * Null when the interval could not be measured: the counters went
   * backwards, or the number of cores changed under them. */
  cpu: number | null;
  /** 1, 5 and 15-minute load averages, to two decimals. */
  load: [number, number, number];
  /** Logical cores, the yardstick a load average is read against. */
  cores: number;
  /** Machine memory (TASK-157), or null when this platform's reader is
   * unavailable or failed this tick. */
  memory: MemoryReading | null;
  /** Free space on each volume holding the daemon's data or a project
   * (TASK-157), in the order those were named. Empty when none could be read. */
  disk: DiskVolume[];
}

/** Machine-wide memory, in bytes (TASK-157). */
export interface MemoryReading {
  total: number;
  /** What the machine is using and cannot simply drop. On macOS Activity
   * Monitor's "Memory Used" (app + wired + compressed), not `total -
   * os.freemem()`, which counts the file cache as used. On Linux `MemTotal -
   * MemAvailable`. */
  used: number;
  /** The kernel's own verdict, where it gives one (macOS). Null elsewhere. */
  pressure: "normal" | "warn" | "critical" | null;
  /** Swap in use and its current size, or null where unknown. */
  swap: { used: number; total: number } | null;
  /** Activity Monitor's split of `used`, plus the reclaimable file cache
   * (macOS). Null elsewhere. */
  breakdown: { app: number; wired: number; compressed: number; cached: number } | null;
}

/** One filesystem and what lives on it (TASK-157). */
export interface DiskVolume {
  /** The device id, as a string: what ties a volume across samples. */
  id: string;
  /** What the daemon keeps there, as the user knows it: "CodeToaster data",
   * then project names. */
  holds: string[];
  /** Bytes. `free` is what an unprivileged process can still write — statfs's
   * available blocks, the figure SQLite runs out of — not including the
   * root-reserved or purgeable space a file manager may also count. */
  total: number;
  free: number;
}

/** The sampler's whole ring, oldest first: what a socket is sent on open, so a
 * freshly loaded page charts the last few minutes rather than nothing. */
export interface LoadHistoryMessage {
  type: "loadHistory";
  /** The tick, so a client can tell a gap (a sleeping laptop) from a sample
   * that simply has not arrived yet. */
  intervalMs: number;
  /** How many samples the daemon keeps: the window, in ticks. */
  capacity: number;
  samples: LoadSample[];
}

export interface LoadSampleMessage {
  type: "load";
  sample: LoadSample;
}

/** A checkout on disk that no task accounts for (§5.6, TASK-32).
 *
 * Not a task and deliberately not shaped like one: it has no id, no lifecycle
 * and nothing to open — the only thing that can be done with one is delete it,
 * and the path is what identifies it. Sent so the sidebar can offer that,
 * because a dirty orphan is the one thing the boot sweep will not clear up on
 * its own. */
export interface UnclaimedInfo {
  path: string;
  branch: string | null;
  /** Files `git status --porcelain` reports. `null` means the sweep could not
   * establish it — a directory git did not recognise — which is *why* it was
   * left alone, and the card has to say that rather than show "0". */
  dirty: number | null;
}

/** The git facts a task's card shows about its checkout (§5.6, TASK-32).
 *
 * Optional on the wire and null until computed, which is the whole of AC #5's
 * "without blocking render": these cost a handful of git processes per task, so
 * a row draws with whatever it has and fills in when the answer arrives. A
 * client must therefore treat absent and "nothing to report" as different —
 * absent is "not measured yet". */
export interface TaskWorktreeInfo {
  branch: string | null;
  /** Uncommitted files in the checkout, `null` when not established. */
  dirty: number | null;
  /** Commits the branch would take with it: on neither the base ref nor a
   * remote. */
  unpushed: number;
  /** The branch's work is already contained in the base ref — the 'archive?'
   * nudge (§5.6).
   *
   * Narrower than git's own "is an ancestor of", which is reflexive and so is
   * true of a branch that has never moved off the commit it was cut from. A
   * task that has done nothing is not a task to archive, so a branch still
   * standing on its base answers false here. */
  merged: boolean;
}

export interface TaskInfo {
  id: string;
  /** The project the task belongs to, straight off its row. Carried on the
   * task rather than left to be looked up in `ProjectInfo.taskIds`, because the
   * list is ordered by recency across projects now (§7.5) and grouping is a
   * toggle over it — so the client needs to know a task's project without the
   * grouping being what produced the list. */
  projectId: string;
  /** The terminal to attach to, or null once the task has no live process.
   * Kept separate from `id` because a resumed task gets a fresh PTY while
   * staying the same task. */
  ptyId: string | null;
  /** The task's shell terminals (§3), in the order they were opened, and empty
   * for a task with no live process at all.
   *
   * On the wire because a tab layout outlives the processes it names: it is
   * persisted per device and restored on load, while shell PTYs die with a
   * harvest, a close or a daemon restart. This is the positive statement a
   * client reconciles a restored layout against — see `pruneShellTabs`, which
   * is careful to act on a PTY being *known* dead rather than merely absent. */
  shellPtyIds: string[];
  /** The task's stable label — what §5.1 stores as `title`. */
  title: string;
  titleSource: TitleSource;
  /** What the program inside is currently calling itself (OSC 0/2). Live, and
   * projected over `title` at render time; see naming.ts. */
  terminalTitle: string;
  agentState: AgentState;
  /** The agent profile the task runs on (TASK-89), straight off its row.
   *
   * On the wire because it is what makes the card's state legible: a profile
   * without our hook settings reports nothing, so `agentState` is the
   * output-activity guess rather than the agent's own account of itself, and a
   * profile that cannot resume restarts its command on reopen instead of
   * bringing the conversation back. `'claude'` for every task created before
   * profiles existed, and for every one that named none. */
  profile: string;
  /** Whether this task's profile takes our settings file, and so whether its
   * agent can report hooks at all (TASK-89.4).
   *
   * False means `agentState` is TASK-12's heuristic — busy while the terminal
   * is producing output, idle when it goes quiet — rather than the agent's own
   * account of itself, and a client showing the state should say so. It is also
   * why such a task never passes through `unknown`: the grace timer that ends
   * there is only armed for a profile that could have answered it.
   *
   * Derived from the profile's templates rather than stored, so it is false for
   * a profile the daemon's configuration no longer names. */
  hooks: boolean;
  /** Whether the process behind this task is a *restart* rather than a resume
   * (TASK-89.4).
   *
   * True means the task was reopened on a profile that can neither resume a
   * conversation by id nor continue the directory's last one, so its command
   * was simply run again in its own directory: the terminal is live, the
   * conversation is not, and the pane says so. False for every ordinary resume,
   * including one whose ladder fell back to `--continue`.
   *
   * About the process and not the task, so it lives in the daemon's memory: a
   * suspend, a close, a delete or a daemon restart ends the process this
   * describes, and there is nothing left for it to be true of. */
  restarted: boolean;
  lifecycle: Lifecycle;
  /** Where the task's checkout stands (§5.6). `none` for a task running in the
   * project's own directory; the other three are about a worktree we made.
   *
   * On the wire because a reopen looks different depending on it: an `evicted`
   * task has a directory to rebuild before its agent can start, which is
   * seconds of work the user should be told is happening rather than left
   * wondering at. */
  worktreeState: WorktreeState;
  /** Whether this task's checkout owes the user a decision about a snapshot
   * (§5.6).
   *
   * True only for a *present* checkout that still has a WIP ref: the two
   * together mean a restore refused to apply the snapshot because the branch
   * had moved under it, and kept it rather than overwriting the newer commit.
   * An applied snapshot clears both, so the pair is the whole state — no flag
   * in memory, and it reads the same after a daemon restart. */
  wipPending: boolean;
  /** The checkout's git facts, or null until they have been measured. Only ever
   * set for a task that has a checkout of its own — a task running in the
   * project's directory has no branch of ours to report on. */
  worktree: TaskWorktreeInfo | null;
  /** Where the task's terminal actually is (§5.4).
   *
   * Straight off the row, which `refreshCwd` writes back when it notices the
   * agent has cd'd somewhere else — and which broadcasts a `task` delta when it
   * does, so this stays true without the client asking. On the wire and not
   * only bolted onto the `GET /api/tasks` response, because the socket snapshot
   * is what the UI renders from and chrome that is always on screen cannot go
   * and fetch it. */
  cwd: string;
  /** The checkout this task was given, or null for one running in the project's
   * own directory (§5.6). Remembered across an eviction, so it is where the
   * checkout *was* as much as where it is.
   *
   * On the wire so a client can tell a task with a checkout of ours from one
   * running in the project's own directory. */
  worktreePath: string | null;
  /** Where the task's agent belongs: its checkout joined with the project's
   * offset below the repository's toplevel (TASK-65), and null for a task with
   * no checkout at all.
   *
   * The value `cwd` is compared against, and the reason it is on the wire
   * rather than composed in the client: a worktree path is
   * `~/.codetoaster/worktrees/<project>/<uuid>`, which is not information — the
   * branch beside it says everything that path would. What is worth saying is
   * when the two disagree, because that is an agent that has cd'd out of where
   * it was put (§5.4). Comparing against `worktreePath` instead answers that
   * backwards for a project below the toplevel: the agent sitting exactly where
   * it belongs looks like it has wandered off. */
  worktreeCwd: string | null;
  /** The branch the task's checkout is on, or null for a task with no checkout
   * of its own.
   *
   * Off the row, and deliberately *not* read out of `worktree` below. That is a
   * measurement, and the server only measures a checkout that is on disk — so
   * an evicted task, or one whose first measurement has not landed yet, has a
   * branch in the database and `worktree: null` on the wire. A client reading
   * the branch off the measurement conflates "no branch" with "not measured",
   * which is the one thing `TaskWorktreeInfo` says not to do. */
  branch: string | null;
  /** The last thing the agent said, from the Stop hook. The task list shows it
   * under the title, which is how a list of thirty answers "which of these
   * want me?" without opening any of them (§7.5). Null until the agent has
   * finished a turn. */
  lastMessage: string | null;
  clientCount: number;
  size: { cols: number; rows: number };
  createdAt: number;
  lastActiveAt: number;
  /** The sort key: the list is `rankAt` descending. Unlike `lastActiveAt` it
   * advances only when the task wakes after a quiet gap, so busy tasks keep
   * their places relative to each other (TASK-116). */
  rankAt: number;
  exited: boolean;
  hasNotification: boolean;
}

/** What archiving a task would cost, asked without answering it (§5.6).
 *
 * Its own request — `GET /api/tasks/:id/archive` — and not a field on the task
 * list, because it runs git against a working tree: paying for that on every
 * row in the sidebar to answer a question about the one under the pointer is
 * not a trade the list can make. The confirmation reads it so it can state what
 * will be lost rather than hedge.
 *
 * Every field of `status` is separately unknowable and every one of them fails
 * closed — a git that did not exit 0 answers "we could not establish this",
 * never "it is safe" — so a dialog drawing these must draw only what is known,
 * the same rule `TaskWorktreeInfo` puts on the row.
 */
export interface ArchivePreview {
  /** Null for a task that never had a checkout of its own — it ran in the
   * project's directory, where nothing is ours to describe or to delete. */
  status: BranchStatus | null;
  branch: string | null;
  /** Whether the branch would be deleted, on what is true right now. */
  branchWouldBeDeleted: boolean;
  /** How long the snapshot archiving writes will be kept, in whole days.
   *
   * Sent rather than known: the confirmation's promise is that this is
   * recoverable *for a while*, and a client printing its own idea of how long
   * would go on printing it after the server's retention changed. The number
   * has to come from whatever will actually do the expiring. */
  wipRetentionDays: number;
}

/** How an unarchive gets the task's checkout back (TASK-139).
 *
 * - `none`          — the task ran in the project's own directory and never had
 *                     a checkout of its own; unarchiving only resumes the agent.
 * - `restore`       — the branch is still there, and the checkout is rebuilt on
 *                     it exactly as an evicted task's is.
 * - `from-snapshot` — the branch was deleted (archive does that to a merged or
 *                     pushed one) and is recreated at the commit the snapshot
 *                     was taken on, so the snapshot applies cleanly on top.
 * - `from-remote`   — deleted, no snapshot, and `origin/<branch>` still holds
 *                     it: recreated from there.
 * - `from-base`     — deleted and nothing else holds it: recreated at the task's
 *                     base ref. The branch's own commits and the task's
 *                     uncommitted work are gone, and the dialog has to say so. */
export type UnarchiveCheckout = "none" | "restore" | "from-snapshot" | "from-remote" | "from-base";

/** What became of the snapshot archiving took (§5.6).
 *
 * `kept` is a claim about git, not about the clock: the ref is there, so the
 * restore will apply it. `expiresAt` is when the retention sweep becomes free to
 * drop it, and can already be in the past on a daemon that has not restarted
 * since — the sweep runs at boot. `stale` is the restore's own guard read ahead
 * of time: the branch has moved off the commit the snapshot was taken on, so the
 * snapshot will be held back and offered rather than applied over newer work.
 *
 * `expired` is a snapshot the row says was taken and git no longer has — the
 * sweep dropped it, or someone deleted the ref. `none` is a task that never had
 * one: no checkout of its own, or one already gone from disk when it was
 * archived. */
export type UnarchiveSnapshot =
  | { state: "kept"; expiresAt: number | null; stale: boolean }
  | { state: "expired"; expiredAt: number | null }
  | { state: "none" };

/** What unarchiving a task would restore, asked before it is done.
 * `GET /api/tasks/:id/unarchive`; computed by the same code the `POST` acts on,
 * for the reason `ArchivePreview` is. */
export interface UnarchivePreview {
  checkout: UnarchiveCheckout;
  snapshot: UnarchiveSnapshot;
  branch: string | null;
  baseRef: string | null;
}

/** `POST /api/tasks/:id/unarchive`'s answer: the task, resumed. */
export interface UnarchiveResponse {
  task: TaskInfo;
}

/** What an archive found, and what it did about it (§5.6).
 *
 * Read *before* anything was destroyed, which is the point: the confirmation
 * quotes these numbers from a preview taken moments earlier, and a user who
 * came back to their laptop an hour later deserves to be told what was actually
 * true when the button took effect rather than when it was drawn. */
export interface ArchiveOutcome {
  status: BranchStatus | null;
  branch: string | null;
  branchDeleted: boolean;
  /** Why the branch is still there, in a sentence the dialog can print. Null
   * when there was no branch, or when it was deleted. */
  branchKept: string | null;
  /** Where the work went, kept for the retention window. */
  wipRef: string | null;
}

/** `POST /api/tasks/:id/archive`'s answer.
 *
 * The outcome is spread in only when there was one: `archived: false` is a
 * second click on a dialog two browsers were both showing, and inventing an
 * outcome for it would report a branch deletion this request did not make. So
 * every field of `ArchiveOutcome` is optional here, and `archived` is what says
 * whether to read them. */
export interface ArchiveResponse extends Partial<ArchiveOutcome> {
  archived: boolean;
  /** Absent only if the row went between the archive and the render of it. */
  task?: TaskInfo;
}

/** What a hard delete did about the branch. The rest of a delete has nothing to
 * report — the row, the checkout and the files are simply gone — but a branch
 * kept back is a thing left on the user's disk that they did not ask for and
 * would not otherwise hear about, and `codetoaster kill` is a command whose
 * whole output is one line. */
export interface DeleteOutcome {
  branch: string | null;
  branchDeleted: boolean;
  branchKept: string | null;
}

/** `POST /api/tasks/:id/delete`'s answer. Unlike archive there is no "already
 * done" case to distinguish: an unknown id is a 404, so a 200 means this
 * request is the one that deleted it. */
export interface DeleteResponse extends DeleteOutcome {
  deleted: true;
}

export interface ClientInfo {
  id: string;
  ws: ServerWebSocket<WebSocketData>;
  // null until the client has measured its terminal against a visible
  // container; sizeless clients don't constrain smallest-wins negotiation
  size: { cols: number; rows: number } | null;
}

export interface WebSocketData {
  clientId: string;
  /** Set on a `/terminal?machine=<peer>` socket, which is spliced to that
   * peer and is never one of this daemon's clients (TASK-159.3). */
  tunnel?: TerminalTunnel;
}
