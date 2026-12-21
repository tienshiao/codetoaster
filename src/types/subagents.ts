/**
 * A task's subagents, read off the files Claude Code writes for them
 * (TASK-173). Shared by the server that reads the files and the Explorer
 * section and tab that show them.
 */

/** Where a subagent is in its life, as far as the files and the parent's hooks
 * can tell. `stopped` is a subagent that never said it finished but whose
 * parent process is gone: it will not finish now, and calling it `finished`
 * would claim an ending nobody saw. */
export type SubagentStatus = "running" | "finished" | "stopped";

/** One subagent. Every field Claude Code supplies is nullable: the meta file
 * is an internal format, and an agent whose meta is missing or unreadable
 * still has a transcript worth showing. */
export interface SubagentInfo {
  /** Claude Code's agent id, the `<id>` of `agent-<id>.jsonl`. */
  id: string;
  /** `general-purpose`, `Explore`, a plugin's agent… */
  agentType: string | null;
  /** The short description the parent gave the Agent call. */
  description: string | null;
  /** The name it was launched under (a skill's, for `/code-review`). */
  name: string | null;
  /** The subagent that launched this one; null for one the task's own agent
   * launched. */
  parentAgentId: string | null;
  /** 1 for the task's agent's own subagents, 2 for theirs, and so on. */
  depth: number | null;
  model: string | null;
  /** Launched to run in the background rather than block its caller. */
  background: boolean | null;
  /** The checkout it runs in when it was given a worktree of its own. */
  worktreePath: string | null;
  /** The Workflow run it belongs to, for an agent a workflow started. */
  workflowId: string | null;
  status: SubagentStatus;
  /** When its transcript was created, ms since the epoch. */
  startedAt: number;
  /** When its transcript was last written. */
  updatedAt: number;
}

export interface SubagentsResponse {
  /** Whether the task's agent is running at all. */
  live: boolean;
  /** Oldest first. A tree is the client's to build, from `parentAgentId`. */
  agents: SubagentInfo[];
}

/** One block of a subagent's conversation. A transcript line carries one
 * block, so a line maps to at most a few of these, each keyed by the line's
 * uuid and its index within it. */
export type SubagentEntry =
  | { kind: "prompt"; key: string; at: number | null; text: string; truncated?: boolean }
  | { kind: "text"; key: string; at: number | null; text: string; truncated?: boolean }
  | { kind: "thinking"; key: string; at: number | null; text: string; truncated?: boolean }
  | {
      kind: "tool_use";
      key: string;
      at: number | null;
      /** The tool call's id, which its result names. */
      id: string;
      name: string;
      /** The call's input, as JSON. */
      input: string;
      truncated?: boolean;
    }
  | {
      kind: "tool_result";
      key: string;
      at: number | null;
      toolUseId: string;
      text: string;
      isError: boolean;
      truncated?: boolean;
    };

export interface SubagentTranscriptResponse {
  /** The entries of the complete lines between the requested offset and
   * `offset`. */
  entries: SubagentEntry[];
  /** The byte offset to ask from next: just past the last complete line read. */
  offset: number;
  /** True when the read stopped short of the end of the file, so the client
   * should ask again from `offset` straight away. */
  more: boolean;
  /** True when the requested offset was past the end of the file — it was
   * replaced or truncated — and this answer starts again from the top, so the
   * client should drop what it holds rather than append. */
  reset: boolean;
}
