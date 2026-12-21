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
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return "";
  }
  if (!parsed || typeof parsed !== "object") return "";
  const fields = parsed as Record<string, unknown>;
  for (const field of SUMMARY_FIELDS) {
    const value = fields[field];
    if (typeof value === "string" && value.trim()) return value.trim().split("\n")[0]!;
  }
  return "";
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
