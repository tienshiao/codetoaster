import * as fs from "fs";
import * as path from "path";
import type { AgentState, Lifecycle } from "../db";
import type {
  SubagentEntry,
  SubagentInfo,
  SubagentStatus,
  SubagentTranscriptResponse,
} from "../../types/subagents";
import { sessionIdFromTranscript } from "./transcripts";

/**
 * A task's subagents, read off the files Claude Code writes for them
 * (TASK-173).
 *
 * Observed layout (Claude Code 2.1.330; undocumented and internal, so every
 * read here tolerates it being otherwise):
 *
 *   <dir>/<sessionId>.jsonl                       the task's own conversation
 *   <dir>/<sessionId>/subagents/
 *     agent-<id>.jsonl                            one subagent's conversation
 *     agent-<id>.meta.json                        what it is
 *     workflows/<workflowId>/agent-<id>.{jsonl,meta.json}
 *
 * Agents of every depth sit flat in the one directory; `parentAgentId` in the
 * meta says who launched a nested one. Lines are appended as each message
 * completes, never rewritten, which is what lets a reader follow a transcript
 * by byte offset.
 *
 * A Claude Code that moves or renames these files leaves the list empty. That
 * is the whole of the failure mode: nothing here throws for a missing or
 * malformed file.
 */

/** Agent ids are hex today (`ac25038d08dbdc5e2`). The class is wider than
 * that so a change of scheme does not hide every agent, and narrow enough to
 * be safe in a path: no dots, no separators. */
export const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Past this many characters a block's text is cut. A tool result can be a
 * whole file; the view is for following an agent, not for reading its reads. */
export const MAX_TEXT = 20_000;

/** The most one transcript read returns. A long subagent's transcript runs to
 * megabytes, mostly of prompt snapshots this drops; the client asks again from
 * where the answer stopped. */
export const MAX_READ_BYTES = 2 * 1024 * 1024;

/** How much of a transcript's end is read to decide whether it ended its
 * turn. The last conversational line is rarely far from the end, but an
 * attachment or a request record can follow it. */
const TAIL_BYTES = 256 * 1024;

/** The directory a session's subagents are written to, or null when the task
 * has never reported where its conversation is. */
export function subagentsDirFor(transcriptPath: string | null): string | null {
  const sessionId = sessionIdFromTranscript(transcriptPath);
  if (!transcriptPath || !sessionId) return null;
  return path.join(path.dirname(transcriptPath), sessionId, "subagents");
}

/** The subagent a path below the session's `subagents/` names, or undefined
 * for anything else. Used by the watcher, which hears every path under the
 * transcript directory. `relative` is relative to `subagents/`. */
export function agentIdOfPath(relative: string): string | undefined {
  const name = relative.split(/[\\/]/).pop() ?? "";
  const match = /^agent-([A-Za-z0-9_-]+)\./.exec(name);
  return match?.[1];
}

export interface SubagentFiles {
  id: string;
  /** Absent when only the meta has been written so far. */
  transcript?: string;
  meta?: string;
  workflowId: string | null;
}

/** Every subagent the directory holds, by id. */
export function listSubagentFiles(dir: string): SubagentFiles[] {
  const found = new Map<string, SubagentFiles>();
  collect(dir, null, found);
  for (const workflowId of readdir(path.join(dir, "workflows"))) {
    if (!AGENT_ID.test(workflowId)) continue;
    collect(path.join(dir, "workflows", workflowId), workflowId, found);
  }
  return [...found.values()];
}

function collect(dir: string, workflowId: string | null, into: Map<string, SubagentFiles>): void {
  for (const name of readdir(dir)) {
    const match = /^agent-([A-Za-z0-9_-]+)\.(jsonl|meta\.json)$/.exec(name);
    if (!match) continue;
    const [, id, kind] = match;
    if (!AGENT_ID.test(id!)) continue;
    const entry = into.get(id!) ?? { id: id!, workflowId };
    if (kind === "jsonl") entry.transcript = path.join(dir, name);
    else entry.meta = path.join(dir, name);
    into.set(id!, entry);
  }
}

function readdir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** The transcript file of one agent, or undefined when the directory holds no
 * such agent. Looks in `workflows/` only when it is not at the top. */
export function findSubagentTranscript(dir: string, agentId: string): string | undefined {
  if (!AGENT_ID.test(agentId)) return undefined;
  const top = path.join(dir, `agent-${agentId}.jsonl`);
  if (isFile(top)) return top;
  for (const workflowId of readdir(path.join(dir, "workflows"))) {
    if (!AGENT_ID.test(workflowId)) continue;
    const candidate = path.join(dir, "workflows", workflowId, `agent-${agentId}.jsonl`);
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The parts of a meta file the list shows, each only if it is the type it
 * should be. */
export interface SubagentMeta {
  agentType: string | null;
  description: string | null;
  name: string | null;
  parentAgentId: string | null;
  depth: number | null;
  model: string | null;
  background: boolean | null;
  worktreePath: string | null;
  /** `finished: true` is believed; anything else says nothing. Seen `null` on
   * runs that had plainly ended, so its absence is not "still running". */
  finished: boolean;
}

export function parseMeta(raw: unknown): SubagentMeta {
  const meta = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (value: unknown) => (typeof value === "string" && value ? value : null);
  const shape = str(meta.requestShape);
  return {
    agentType: str(meta.agentType),
    description: str(meta.description),
    name: str(meta.name),
    parentAgentId: str(meta.parentAgentId),
    depth: typeof meta.spawnDepth === "number" && Number.isFinite(meta.spawnDepth) ? meta.spawnDepth : null,
    model: str(meta.model),
    background: shape === "background" ? true : shape === "foreground" ? false : null,
    // Its own when it was launched into one; else the one its launcher runs in.
    worktreePath: str(meta.worktreePath) ?? str(meta.inheritedWorktreePath),
    finished: meta.finished === true,
  };
}

/** How many files' readings are kept. Each is a few fields, and past this the
 * oldest goes: a conversation nobody is looking at any more. */
const MAX_READINGS = 5000;

/**
 * What a file said, kept until its size or mtime moves. The list is read again
 * whenever any agent writes, and in a long conversation nearly all of them
 * finished long ago (TASK-175). A read that throws is not kept.
 */
class Readings<T> {
  private kept = new Map<string, { size: number; mtimeMs: number; value: T }>();

  async of(file: string, stat: fs.Stats, read: () => Promise<T>): Promise<T> {
    const held = this.kept.get(file);
    if (held && held.size === stat.size && held.mtimeMs === stat.mtimeMs) return held.value;
    const value = await read();
    this.kept.delete(file);
    this.kept.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value });
    if (this.kept.size > MAX_READINGS) this.kept.delete(this.kept.keys().next().value!);
    return value;
  }
}

const metas = new Readings<SubagentMeta>();
const endings = new Readings<boolean>();

async function readMeta(file: string | undefined): Promise<SubagentMeta> {
  if (!file) return parseMeta(undefined);
  try {
    return await metas.of(file, fs.statSync(file), async () => parseMeta(JSON.parse(await Bun.file(file).text())));
  } catch {
    return parseMeta(undefined);
  }
}

/** Whether a transcript line is part of the conversation, as opposed to the
 * request records, prompt snapshots and context attachments Claude Code also
 * writes there. */
function isConversational(line: Record<string, unknown>): boolean {
  return (line.type === "user" || line.type === "assistant") && line.isMeta !== true;
}

/**
 * Whether the conversation's last line says the agent's turn is over: an
 * assistant message that stopped on its own (`end_turn`), or a tool result
 * Claude Code marked as ending the turn (the report a background agent sends
 * its caller). Every finished transcript surveyed ended in one of the two.
 */
export function endsTurn(lines: ReadonlyArray<Record<string, unknown>>): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!isConversational(line)) continue;
    if (line.type === "user") return line.toolEndsTurn === true;
    const message = line.message as { stop_reason?: unknown } | undefined;
    return message?.stop_reason === "end_turn";
  }
  return false;
}

async function tailEndsTurn(file: string, stat: fs.Stats): Promise<boolean> {
  try {
    return await endings.of(file, stat, async () => {
      const start = Math.max(0, stat.size - TAIL_BYTES);
      const text = await Bun.file(file).slice(start, stat.size).text();
      // A tail that starts mid-file starts mid-line; that first fragment is
      // dropped rather than parsed.
      const raw = text.split("\n");
      if (start > 0) raw.shift();
      return endsTurn(parseLines(raw));
    });
  } catch {
    return false;
  }
}

function parseLines(raw: string[]): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  for (const text of raw) {
    if (!text.trim()) continue;
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object" && !Array.isArray(value)) lines.push(value);
    } catch {
      // A torn or foreign line is skipped, never fatal.
    }
  }
  return lines;
}

/** What the parent process says about its subagents, for `subagentStatus`. */
export interface ParentState {
  lifecycle: Lifecycle;
  agentState: AgentState;
  /** The ids the last `Stop` listed as still running or pending, when it
   * carried the list at all. */
  backgroundIds?: ReadonlySet<string>;
  /** When the running agent process reported its session started, ms since
   * the epoch, when it has. A resume keeps the session id and so the
   * `subagents/` directory: an agent last written before this belongs to a
   * process that is gone. */
  processStartedAt?: number;
}

/**
 * A subagent's status. The files alone cannot say it: a killed subagent never
 * writes an ending, and `finished` in the meta is missing on runs that plainly
 * ended. So the parent's state is read alongside them:
 *
 * - A transcript that ended its turn, or a meta that says finished, is
 *   finished.
 * - A parent that is not running cannot be running a subagent: stopped.
 * - One last written before the running process started was left behind by
 *   an earlier one (a resume reuses the directory): stopped.
 * - A parent that is `idle` reported a `Stop` with no background work left,
 *   which Claude Code sends only once every subagent has reported back:
 *   finished.
 * - A parent in `background` sent a `Stop` listing what is still running. When
 *   that list names subagents we know, one it does not name has finished. The
 *   list names the task's agent's own launches, so a nested agent is read by
 *   the top-level agent it descends from (`rootId`). A list naming none of ours
 *   says nothing (the ids may not be agent ids, or the work is a shell), so it
 *   is not read.
 * - Anything else — busy, waiting on a permission, compacting — is running.
 */
export function subagentStatus(
  agent: { id: string; finished: boolean; endedTurn: boolean; updatedAt?: number; rootId?: string },
  parent: ParentState,
  knownIds: ReadonlySet<string>,
): SubagentStatus {
  if (agent.finished || agent.endedTurn) return "finished";
  if (parent.lifecycle !== "live") return "stopped";
  if (parent.agentState === "exited" || parent.agentState === "could_not_resume") return "stopped";
  if (
    parent.processStartedAt !== undefined &&
    agent.updatedAt !== undefined &&
    agent.updatedAt < parent.processStartedAt
  ) {
    return "stopped";
  }
  if (parent.agentState === "idle") return "finished";
  if (parent.agentState === "background" && parent.backgroundIds) {
    const listsOurs = [...parent.backgroundIds].some((id) => knownIds.has(id));
    // Its own id too: a nested background agent may be listed in its own right.
    const listed = parent.backgroundIds.has(agent.id) || (agent.rootId !== undefined && parent.backgroundIds.has(agent.rootId));
    if (listsOurs && !listed) return "finished";
  }
  return "running";
}

/** The top-level agent each agent descends from, by `parentAgentId`; an agent
 * whose parent is unknown is its own root. A cycle stops at the first repeat. */
function rootIds(parents: ReadonlyMap<string, string | null>): Map<string, string> {
  const roots = new Map<string, string>();
  for (const id of parents.keys()) {
    let at = id;
    const seen = new Set<string>([at]);
    for (;;) {
      const up = parents.get(at);
      if (!up || !parents.has(up) || seen.has(up)) break;
      seen.add(up);
      at = up;
    }
    roots.set(id, at);
  }
  return roots;
}

/** The task's subagents, oldest first. An absent directory is an empty list. */
export async function listSubagents(dir: string | null, parent: ParentState): Promise<SubagentInfo[]> {
  if (!dir) return [];
  const files = listSubagentFiles(dir);
  const knownIds = new Set(files.map((file) => file.id));
  const read = await Promise.all(
    files.map(async (file) => {
      const meta = await readMeta(file.meta);
      let stat: fs.Stats | undefined;
      try {
        stat = file.transcript ? fs.statSync(file.transcript) : file.meta ? fs.statSync(file.meta) : undefined;
      } catch {
        // Gone since the listing.
      }
      if (!stat) return null;
      const endedTurn = file.transcript ? await tailEndsTurn(file.transcript, stat) : false;
      return { file, meta, stat, endedTurn };
    }),
  );
  const present = read.filter((entry) => entry !== null);
  const roots = rootIds(new Map(present.map(({ file, meta }) => [file.id, meta.parentAgentId])));
  return present
    .map(({ file, meta, stat, endedTurn }): SubagentInfo => ({
      id: file.id,
      agentType: meta.agentType,
      description: meta.description,
      name: meta.name,
      parentAgentId: meta.parentAgentId,
      depth: meta.depth,
      model: meta.model,
      background: meta.background,
      worktreePath: meta.worktreePath,
      workflowId: file.workflowId,
      status: subagentStatus(
        { id: file.id, finished: meta.finished, endedTurn, updatedAt: stat.mtimeMs, rootId: roots.get(file.id) },
        parent,
        knownIds,
      ),
      // `birthtimeMs` is 0 on a filesystem that does not record it.
      startedAt: stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs,
      updatedAt: stat.mtimeMs,
    }))
    .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
}

function clip(text: string): { text: string; truncated?: boolean } {
  return text.length > MAX_TEXT ? { text: text.slice(0, MAX_TEXT), truncated: true } : { text };
}

/**
 * A tool call's input as JSON, within bounds. Over the cap, its long strings
 * are cut rather than the JSON, which would no longer parse: a `Write` of a
 * large file, or a long report handed back, still reads as its fields
 * (TASK-174). Input large in some other way is cut as text.
 */
function clipInput(input: unknown): { text: string; truncated?: boolean } {
  const whole = JSON.stringify(input ?? {}, null, 2);
  if (whole.length <= MAX_TEXT) return { text: whole };
  const shorter = JSON.stringify(
    input,
    (_key, value: unknown) => (typeof value === "string" ? value.slice(0, MAX_TEXT) : value),
    2,
  );
  if (shorter.length > 3 * MAX_TEXT) return clip(whole);
  return { text: shorter, truncated: shorter.length < whole.length || undefined };
}

function timestampOf(line: Record<string, unknown>): number | null {
  if (typeof line.timestamp !== "string") return null;
  const at = Date.parse(line.timestamp);
  return Number.isFinite(at) ? at : null;
}

/** The text of a tool result's content, which is a string or a list of blocks. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const b = block as { type?: unknown; text?: unknown };
      if (b.type === "text" && typeof b.text === "string") return b.text;
      if (b.type === "image") return "[image]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/** The entries one transcript line contributes: none for anything that is not
 * conversation, one per content block otherwise. */
export function entriesOfLine(line: Record<string, unknown>): SubagentEntry[] {
  if (!isConversational(line)) return [];
  const message = line.message as { content?: unknown } | undefined;
  if (!message) return [];
  const at = timestampOf(line);
  const base = typeof line.uuid === "string" ? line.uuid : `${line.type}-${at ?? "?"}`;
  const content = message.content;

  if (typeof content === "string") {
    if (!content.trim()) return [];
    return [{ kind: line.type === "user" ? "prompt" : "text", key: `${base}:0`, at, ...clip(content) }];
  }
  if (!Array.isArray(content)) return [];

  const entries: SubagentEntry[] = [];
  content.forEach((block, index) => {
    if (!block || typeof block !== "object") return;
    const b = block as Record<string, unknown>;
    const key = `${base}:${index}`;
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
      entries.push({ kind: line.type === "user" ? "prompt" : "text", key, at, ...clip(b.text) });
    } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
      entries.push({ kind: "thinking", key, at, ...clip(b.thinking) });
    } else if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
      const { text: input, truncated } = clipInput(b.input);
      entries.push({ kind: "tool_use", key, at, id: b.id, name: b.name, input, truncated });
    } else if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
      entries.push({
        kind: "tool_result",
        key,
        at,
        toolUseId: b.tool_use_id,
        isError: b.is_error === true,
        ...clip(resultText(b.content)),
      });
    }
  });
  return entries;
}

/**
 * The entries of the complete lines from byte `from` on, at most
 * `MAX_READ_BYTES` of them.
 *
 * Only complete lines: the file is being appended to while it is read, and a
 * line still being written has no newline yet. The offset handed back is just
 * past the last newline read, so that line is read whole next time.
 *
 * A single line longer than the read cap — a prompt snapshot can be — is
 * skipped rather than read: it is never conversation worth that, and reading
 * it whole would put no bound on a request.
 */
export async function readTranscriptFrom(
  file: string,
  from: number,
  maxBytes: number = MAX_READ_BYTES,
): Promise<SubagentTranscriptResponse> {
  // `statSync`, not `Bun.file().size`: the latter answers 0 for a file that is
  // gone, which would read as truncated and tell the client to drop what it
  // holds. This throws instead, and the route answers 404.
  const size = fs.statSync(file).size;
  let reset = false;
  if (from > size) {
    from = 0;
    reset = true;
  }
  let end = Math.min(size, from + maxBytes);
  const bytes = new Uint8Array(await Bun.file(file).slice(from, end).arrayBuffer());
  let cut = bytes.lastIndexOf(0x0a);
  if (cut < 0) {
    if (end < size) {
      // One line longer than the cap: skip to its end without parsing it.
      const skipTo = await nextNewline(file, end, size);
      if (skipTo !== undefined) return { entries: [], offset: skipTo + 1, more: skipTo + 1 < size, reset };
    }
    // Nothing complete yet.
    return { entries: [], offset: from, more: false, reset };
  }
  const text = new TextDecoder().decode(bytes.subarray(0, cut));
  const entries = parseLines(text.split("\n")).flatMap(entriesOfLine);
  const offset = from + cut + 1;
  return { entries, offset, more: offset < size && end < size, reset };
}

async function nextNewline(file: string, start: number, size: number): Promise<number | undefined> {
  const CHUNK = 256 * 1024;
  for (let at = start; at < size; at += CHUNK) {
    const bytes = new Uint8Array(await Bun.file(file).slice(at, Math.min(size, at + CHUNK)).arrayBuffer());
    const index = bytes.indexOf(0x0a);
    if (index >= 0) return at + index;
  }
  return undefined;
}
