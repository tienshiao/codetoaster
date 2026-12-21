import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * A Claude Code transcript directory with subagents in it, for the TASK-173
 * tests. The line shapes are cut down from real ones (Claude Code 2.1.330):
 * the fields the reader looks at are kept as Claude Code writes them, and the
 * noise it has to skip — request records, attachments, meta lines — is there
 * too, so a test that passes is passing against the mess, not a clean room.
 */

export interface SessionFixture {
  /** `<dir>/<sessionId>.jsonl`, what a task's `transcript_path` holds. */
  transcriptPath: string;
  /** `<dir>/<sessionId>/subagents`. */
  subagentsDir: string;
  sessionId: string;
  root: string;
}

const made: string[] = [];

export function makeSession(sessionId = "11111111-2222-3333-4444-555555555555"): SessionFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-subagents-"));
  made.push(root);
  const transcriptPath = path.join(root, `${sessionId}.jsonl`);
  fs.writeFileSync(transcriptPath, `${JSON.stringify({ type: "user", message: { role: "user", content: "hi" } })}\n`);
  return { transcriptPath, subagentsDir: path.join(root, sessionId, "subagents"), sessionId, root };
}

export function cleanupSessions(): void {
  for (const root of made.splice(0)) fs.rmSync(root, { recursive: true, force: true });
}

let clock = Date.parse("2026-12-14T16:00:00.000Z");
let counter = 0;
function stamp() {
  clock += 1000;
  counter += 1;
  return { uuid: `u-${counter}`, timestamp: new Date(clock).toISOString() };
}

export const line = {
  prompt: (agentId: string, text: string) => ({
    parentUuid: null, isSidechain: true, agentId, type: "user",
    message: { role: "user", content: text }, ...stamp(),
  }),
  metaUser: (agentId: string) => ({
    isSidechain: true, agentId, type: "user", isMeta: true,
    message: { role: "user", content: "<system-reminder>context</system-reminder>" }, ...stamp(),
  }),
  thinking: (agentId: string, text: string) => ({
    isSidechain: true, agentId, type: "assistant",
    message: { id: "msg_1", role: "assistant", stop_reason: null, content: [{ type: "thinking", thinking: text, signature: "sig" }] },
    ...stamp(),
  }),
  text: (agentId: string, text: string, stop_reason: string | null = null) => ({
    isSidechain: true, agentId, type: "assistant",
    message: { id: "msg_2", role: "assistant", stop_reason, content: [{ type: "text", text }] },
    ...stamp(),
  }),
  toolUse: (agentId: string, id: string, name: string, input: unknown) => ({
    isSidechain: true, agentId, type: "assistant",
    message: { id: "msg_3", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input, caller: {} }] },
    ...stamp(),
  }),
  toolResult: (agentId: string, toolUseId: string, content: unknown, extra: Record<string, unknown> = {}) => ({
    isSidechain: true, agentId, type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content }] },
    ...extra, ...stamp(),
  }),
  attachment: (agentId: string) => ({
    isSidechain: true, agentId, type: "attachment", attachment: { type: "date", date: "2026-12-14" }, ...stamp(),
  }),
  apiRequest: (agentId: string) => ({ type: "api-request", agentId, request: { big: "x".repeat(200) } }),
  dataFlow: (agentId: string) => ({ type: "data-flow-records", agentId, records: [] }),
};

export function jsonl(lines: unknown[]): string {
  return lines.map((l) => `${JSON.stringify(l)}\n`).join("");
}

export interface AgentFixture {
  id: string;
  meta?: Record<string, unknown> | string;
  lines?: unknown[];
  workflowId?: string;
}

/** Write one agent's files, creating the directories on the way. */
export function writeAgent(session: SessionFixture, agent: AgentFixture): { transcript: string; meta: string } {
  const dir = agent.workflowId
    ? path.join(session.subagentsDir, "workflows", agent.workflowId)
    : session.subagentsDir;
  fs.mkdirSync(dir, { recursive: true });
  const transcript = path.join(dir, `agent-${agent.id}.jsonl`);
  const meta = path.join(dir, `agent-${agent.id}.meta.json`);
  if (agent.meta !== undefined) {
    fs.writeFileSync(meta, typeof agent.meta === "string" ? agent.meta : JSON.stringify(agent.meta));
  }
  if (agent.lines) fs.writeFileSync(transcript, jsonl(agent.lines));
  return { transcript, meta };
}

/** A meta file as Claude Code writes one for a background general-purpose agent. */
export function metaFor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agentType: "general-purpose",
    isBuiltIn: true,
    description: "Review the diff",
    toolUseId: "toolu_01",
    spawnDepth: 1,
    requestShape: "background",
    requestNonInteractive: true,
    model: "claude-opus-5-5",
    ...overrides,
  };
}
