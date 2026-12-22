import type { TaskState } from "@/frontend/components/v2/StatusDot";
import type { SubagentEntry, SubagentInfo, SubagentStatus } from "@/types/subagents";

/**
 * The pure halves of the subagent views (TASK-173): the list as a tree, a
 * status as a dot, a transcript as rows.
 */

/** One row of the Subagents section: an agent and how deep it sits. */
export interface SubagentRow {
  agent: SubagentInfo;
  depth: number;
}

/**
 * The flat list as a depth-first tree, oldest first at every level.
 *
 * `parentAgentId` names the agent that launched a nested one. One whose parent
 * is not in the list — never written, or a workflow's agents, whose launcher
 * is the task's agent — sits at the top rather than vanishing. A cycle, which
 * no real meta file can describe, cannot hang the walk: an agent is placed
 * once.
 */
export function subagentTree(agents: readonly SubagentInfo[]): SubagentRow[] {
  const ids = new Set(agents.map((agent) => agent.id));
  const children = new Map<string | null, SubagentInfo[]>();
  for (const agent of agents) {
    const parent = agent.parentAgentId && ids.has(agent.parentAgentId) ? agent.parentAgentId : null;
    const list = children.get(parent) ?? [];
    list.push(agent);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));

  const rows: SubagentRow[] = [];
  const placed = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const agent of children.get(parent) ?? []) {
      if (placed.has(agent.id)) continue;
      placed.add(agent.id);
      rows.push({ agent, depth });
      walk(agent.id, depth + 1);
    }
  };
  walk(null, 0);
  // Anything a cycle kept out of the walk still gets a row.
  for (const agent of agents) if (!placed.has(agent.id)) rows.push({ agent, depth: 0 });
  return rows;
}

/** A top-level agent with everything it started, at whatever depth. */
export interface SubagentGroup {
  agent: SubagentInfo;
  /** Depth first, each with its own depth, which starts at 1 here. */
  nested: SubagentRow[];
  /** Whether a nested agent is running, which is what opens the group. */
  nestedRunning: boolean;
}

export interface SubagentGroups {
  /** Groups with anything running, the most recently started first. By start,
   * which does not move: ordered by activity they would trade places with
   * every line written. */
  running: SubagentGroup[];
  /** The rest, the one that last wrote first. */
  finished: SubagentGroup[];
}

/**
 * The list as the section draws it (TASK-175). `filter` keeps the groups where
 * one agent has every word of it, in any of the fields a row is known by; a
 * group is kept whole, so a nested match shows what it was started for.
 */
export function subagentGroups(agents: readonly SubagentInfo[], filter = ""): SubagentGroups {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (agent: SubagentInfo) => {
    // The worktree by its name: the path before it is the same for all of them.
    const worktree = agent.worktreePath?.split("/").pop();
    const text = [agent.description, agent.name, agent.agentType, agent.workflowId, worktree, agent.id]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  };

  const groups: SubagentGroup[] = [];
  for (const row of subagentTree(agents)) {
    if (row.depth === 0) groups.push({ agent: row.agent, nested: [], nestedRunning: false });
    else {
      const group = groups.at(-1)!;
      group.nested.push(row);
      group.nestedRunning ||= row.agent.status === "running";
    }
  }

  const members = (group: SubagentGroup) => [group.agent, ...group.nested.map((row) => row.agent)];
  const lastWrite = (group: SubagentGroup) => Math.max(...members(group).map((agent) => agent.updatedAt));
  const kept = groups.filter((group) => members(group).some(matches));
  const isRunning = (group: SubagentGroup) => group.nestedRunning || group.agent.status === "running";
  return {
    running: kept.filter(isRunning).sort((a, b) => b.agent.startedAt - a.agent.startedAt),
    finished: kept.filter((group) => !isRunning(group)).sort((a, b) => lastWrite(b) - lastWrite(a)),
  };
}

/** How many are running: the rail's count. */
export function runningCount(agents: readonly SubagentInfo[] | undefined): number {
  return agents?.filter((agent) => agent.status === "running").length ?? 0;
}

/** The task-list dot each status reads as: running pulses like a busy agent,
 * finished rests like an idle one, stopped greys out like an exited one. */
export const STATUS_DOT: Record<SubagentStatus, TaskState> = {
  running: "busy",
  finished: "idle",
  stopped: "exited",
};

/** What a subagent is called: its description, else its name or type, else
 * its id. */
export function subagentLabel(agent: Pick<SubagentInfo, "id" | "description" | "name" | "agentType">): string {
  return agent.description || agent.name || agent.agentType || `agent ${agent.id.slice(0, 7)}`;
}

/** The input field a tool call is best summarised by, in order of how much it
 * says: the command run, the file touched, the pattern searched, the page
 * fetched, the task delegated. */
const SUMMARY_FIELDS = ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "skill"];

/** One line saying what a tool call did, from its JSON input; empty when no
 * field says anything useful. */
export function toolSummary(input: string): string {
  const fields = parseInput(input);
  if (!fields) return "";
  for (const field of SUMMARY_FIELDS) {
    const value = fields[field];
    if (typeof value !== "string" || !value.trim()) continue;
    const line = value.trim().split("\n")[0]!;
    return field === "file_path" || field === "path" ? pathTail(line) : line;
  }
  return "";
}

/** A path's last few segments. A row cuts what does not fit off the end, and
 * under a worktree's long prefix that is the file's name. */
function pathTail(path: string): string {
  const segments = path.split("/");
  return segments.length > 5 ? `…/${segments.slice(-4).join("/")}` : path;
}

/** A call's input as its fields, or null for one that is not a JSON object —
 * most often because the server cut it at its size cap. */
function parseInput(input: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(input);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** One field of a tool call's input, as text to read. `change` marks the two
 * sides of an edit. */
export interface ToolField {
  name: string;
  value: string;
  change?: "removed" | "added";
}

/** A tool call's input field by field, strings with their real line breaks
 * rather than JSON's escapes; null when it does not parse, for the caller to
 * show as it is. */
export function toolFields(input: string): ToolField[] | null {
  const fields = parseInput(input);
  if (!fields) return null;
  const edit = typeof fields.old_string === "string" && typeof fields.new_string === "string";
  return Object.entries(fields).map(([name, value]) => ({
    name,
    value: typeof value === "string" ? value : JSON.stringify(value, null, 2),
    ...(edit && name === "old_string" ? { change: "removed" as const } : {}),
    ...(edit && name === "new_string" ? { change: "added" as const } : {}),
  }));
}

/** The report a subagent hands its caller, when this call is the one that
 * delivers it. Many agents end this way rather than with a reply, so it is
 * the answer the reader came for and not one more tool call. */
export function reportOf(call: { name: string; input: string }): string | null {
  if (call.name !== "SubagentHandback") return null;
  const message = parseInput(call.input)?.message;
  return typeof message === "string" && message.trim() ? message : null;
}

/** Tools whose result is a model's prose, so markdown. Everything else —
 * command output, file contents — is shown to the character. */
const PROSE_TOOLS = new Set(["Agent", "Task", "WebFetch"]);

export function answersInProse(tool: string): boolean {
  return PROSE_TOOLS.has(tool);
}

/** The most table cells a text may ask for and still be drawn as markdown. */
const MAX_TABLE_CELLS = 20_000;

/** Whether `text` is safe to draw as markdown. A table pads every row to its
 * header's width, so a few kilobytes of a wide header over many short rows
 * ask for millions of cells and hang the page. Counted high: every line of
 * the text as a row of its widest table. */
export function drawableAsMarkdown(text: string): boolean {
  const lines = text.split("\n");
  let columns = 0;
  for (const line of lines) {
    if (line.includes("-") && /^[\s>|:-]+$/.test(line)) columns = Math.max(columns, line.split("|").length);
  }
  return columns * lines.length <= MAX_TABLE_CELLS;
}

/** A transcript as the pane draws it: a tool call carries its result, and a
 * result whose call is not in the transcript stands alone. */
export type TranscriptRow =
  | { kind: "entry"; entry: Exclude<SubagentEntry, { kind: "tool_use" }> }
  | {
      kind: "tool";
      call: Extract<SubagentEntry, { kind: "tool_use" }>;
      result?: Extract<SubagentEntry, { kind: "tool_result" }>;
      /** No result in the transcript, but the agent has written prose or
       * thinking since, so the result was delivered and is only missing from
       * what was read — a line too large to read (`readTranscriptFrom` skips
       * one past its cap), most often an image. Not waiting, then. */
      resultUnread?: boolean;
    };

export function transcriptRows(entries: readonly SubagentEntry[]): TranscriptRow[] {
  const calls = new Set<string>();
  const results = new Map<string, Extract<SubagentEntry, { kind: "tool_result" }>>();
  for (const entry of entries) {
    if (entry.kind === "tool_use") calls.add(entry.id);
    else if (entry.kind === "tool_result") results.set(entry.toolUseId, entry);
  }
  // The index of the last prose or thinking entry: a call before it without a
  // result had one, unread. Results alone do not count — a parallel batch's
  // results arrive one by one, and the rest of the batch is still waiting.
  let lastProse = -1;
  entries.forEach((entry, index) => {
    if (entry.kind === "text" || entry.kind === "thinking" || entry.kind === "prompt") lastProse = index;
  });
  const rows: TranscriptRow[] = [];
  entries.forEach((entry, index) => {
    if (entry.kind === "tool_use") {
      const result = results.get(entry.id);
      rows.push(
        result || index > lastProse
          ? { kind: "tool", call: entry, result }
          : { kind: "tool", call: entry, resultUnread: true },
      );
    } else if (entry.kind === "tool_result" && calls.has(entry.toolUseId)) {
      return;
    } else {
      rows.push({ kind: "entry", entry });
    }
  });
  return rows;
}
