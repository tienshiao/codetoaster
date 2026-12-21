import * as fs from "fs";
import * as path from "path";
import type { TaskRow } from "../db";
import { agentIdOfPath } from "../agent/subagents";
import { sessionIdFromTranscript } from "../agent/transcripts";
import type { ServerMessage } from "../xtmux/types";
import { watchPool as defaultPool, type WatchPool, type WatchSubscription } from "./watch-pool";

/**
 * What tells a browser a task's subagents moved (TASK-173): one started, or
 * wrote a line, or finished.
 *
 * The watch is on the directory the task's transcript sits in, recursively,
 * rather than on `<sessionId>/subagents/` itself. That directory does not
 * exist until the first subagent starts, and a watch cannot be opened on a
 * directory that is not there; the transcript's own directory exists from the
 * agent's first line. It is shared through the watch pool, so tasks in one
 * checkout share the stream, and paths outside this session's `subagents/`
 * are dropped at the first comparison.
 *
 * Coalesced like the checkout watcher: a busy subagent writes a line every
 * second or two, and one frame per settle naming every agent that moved is
 * what the client needs. The frame names agents rather than carrying their
 * lines: the client asks for what it is showing, from where it got to.
 *
 * Held only while a client is connected, and only for live tasks with a
 * reported transcript, for the reasons `CheckoutWatchers` gives.
 */

export const SETTLE_MS = 200;
export const MAX_WAIT_MS = 1000;

export interface SubagentWatcherDeps {
  clientCount(): number;
  broadcast(message: Extract<ServerMessage, { type: "subagents" }>): void;
  pool?: WatchPool;
  settleMs?: number;
  maxWaitMs?: number;
}

interface Watch {
  /** The transcript the watch was opened for; a `/clear` or resume moves it. */
  transcriptPath: string;
  /** The row's lifecycle and agent state when last reconciled. */
  parentState: string;
  subscription: WatchSubscription;
  pending: Set<string>;
  settle: ReturnType<typeof setTimeout> | null;
  cap: ReturnType<typeof setTimeout> | null;
  failedAt?: number;
}

function parentStateOf(row: TaskRow): string {
  return `${row.lifecycle}/${row.agent_state}`;
}

export class SubagentWatchers {
  private readonly watches = new Map<string, Watch>();
  private static readonly WATCH_RETRY_MS = 30_000;

  constructor(private readonly deps: SubagentWatcherDeps) {}

  /** Bring every task's watch into line with `rows`, stopping those of tasks
   * that are not among them. */
  reconcileAll(rows: TaskRow[]): void {
    const ids = new Set(rows.map((row) => row.id));
    for (const taskId of [...this.watches.keys()]) {
      if (!ids.has(taskId)) this.stop(taskId);
    }
    for (const row of rows) this.reconcile(row);
  }

  /** One task's watch, brought into line: O(1) plus a `stat`, safe to run on
   * every row broadcast. */
  reconcile(row: TaskRow): void {
    const wanted = this.wantedFor(row);
    const current = this.watches.get(row.id);
    if (current) {
      // A subagent's status reads the parent's lifecycle and agent state
      // (`subagentStatus`), and neither writes a file: an agent going idle, or
      // being suspended, is said here instead, by a frame naming no agent —
      // which the client reads as "the list is stale". Before the stop below,
      // so a task leaving `live` still says so on its way out.
      // A `/clear` or a resume onto another session moves the transcript, and
      // with it the directory the list is read from, without necessarily
      // moving the state: that is said the same way, or the list keeps the old
      // session's agents.
      const state = parentStateOf(row);
      const moved = wanted !== null && wanted !== current.transcriptPath;
      if (state !== current.parentState || moved) {
        current.parentState = state;
        this.deps.broadcast({ type: "subagents", taskId: row.id, agents: [] });
      }
      const retryDue =
        current.failedAt !== undefined && Date.now() - current.failedAt >= SubagentWatchers.WATCH_RETRY_MS;
      if (wanted === current.transcriptPath && !retryDue) return;
      this.stop(row.id);
    }
    if (wanted) this.start(row.id, wanted, parentStateOf(row));
  }

  private wantedFor(row: TaskRow): string | null {
    if (this.deps.clientCount() === 0) return null;
    if (row.lifecycle !== "live") return null;
    const transcriptPath = row.transcript_path;
    if (!transcriptPath || !sessionIdFromTranscript(transcriptPath)) return null;
    return fs.existsSync(path.dirname(transcriptPath)) ? transcriptPath : null;
  }

  private start(taskId: string, transcriptPath: string, parentState: string): void {
    const dir = path.dirname(transcriptPath);
    const prefix = `${sessionIdFromTranscript(transcriptPath)}/subagents/`;
    let watch: Watch | undefined;
    try {
      const subscription = (this.deps.pool ?? defaultPool).open(
        dir,
        true,
        (filename) => {
          const rel = filename.split(path.sep).join("/");
          if (!rel.startsWith(prefix)) return;
          const agentId = agentIdOfPath(rel.slice(prefix.length));
          if (agentId && watch) this.note(taskId, watch, agentId);
        },
        (error) => {
          if (watch && this.watches.get(taskId) === watch) watch.failedAt = Date.now();
          console.error(`Task ${taskId}: subagent watch ended:`, error.message);
        },
      );
      watch = { transcriptPath, parentState, subscription, pending: new Set(), settle: null, cap: null };
      this.watches.set(taskId, watch);
    } catch (error) {
      // A directory that cannot be watched leaves the task without live
      // updates, not without a list: the routes still answer.
      console.error(`Task ${taskId}: cannot watch subagents:`, (error as Error).message);
    }
  }

  private note(taskId: string, watch: Watch, agentId: string): void {
    watch.pending.add(agentId);
    if (watch.settle) clearTimeout(watch.settle);
    watch.settle = setTimeout(() => this.flush(taskId, watch), this.deps.settleMs ?? SETTLE_MS);
    watch.cap ??= setTimeout(() => this.flush(taskId, watch), this.deps.maxWaitMs ?? MAX_WAIT_MS);
  }

  private flush(taskId: string, watch: Watch): void {
    if (watch.settle) clearTimeout(watch.settle);
    if (watch.cap) clearTimeout(watch.cap);
    watch.settle = null;
    watch.cap = null;
    if (watch.pending.size === 0 || this.watches.get(taskId) !== watch) return;
    const agents = [...watch.pending].sort();
    watch.pending.clear();
    this.deps.broadcast({ type: "subagents", taskId, agents });
  }

  stop(taskId: string): void {
    const watch = this.watches.get(taskId);
    if (!watch) return;
    this.watches.delete(taskId);
    if (watch.settle) clearTimeout(watch.settle);
    if (watch.cap) clearTimeout(watch.cap);
    watch.subscription.close();
  }

  stopAll(): void {
    for (const taskId of [...this.watches.keys()]) this.stop(taskId);
  }

  /** The tasks being watched. For tests. */
  watchedTaskIds(): string[] {
    return [...this.watches.keys()];
  }
}
