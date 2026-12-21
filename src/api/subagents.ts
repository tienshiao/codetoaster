import { taskManager } from "../lib/tasks/manager";
import {
  AGENT_ID,
  findSubagentTranscript,
  listSubagents,
  readTranscriptFrom,
  subagentsDirFor,
} from "../lib/agent/subagents";
import type { SubagentsResponse } from "../types/subagents";
import { parseNonNegInt } from "./utils";

/**
 * A task's subagents and their conversations (TASK-173), read off the files
 * Claude Code writes beside the task's transcript. Read fresh per request:
 * the client asks again when a `subagents` frame says something moved.
 *
 * A peer's task is reached through the federation proxy, which forwards any
 * `/api/…` path, so nothing here knows about machines.
 */

function notFound(message: string): Response {
  return Response.json({ error: message }, { status: 404 });
}

export const subagentRoutes = {
  "/api/tasks/:id/subagents": {
    // A task that never reported a transcript — not started yet, or an agent
    // that is not Claude Code — has no subagents to find: an empty list, the
    // same as a session that has launched none.
    async GET(req: Request & { params: { id: string } }) {
      const row = taskManager.getTask(req.params.id);
      if (!row) return notFound(`Unknown task "${req.params.id}"`);
      const body: SubagentsResponse = {
        live: row.lifecycle === "live",
        agents: await listSubagents(subagentsDirFor(row.transcript_path), {
          lifecycle: row.lifecycle,
          agentState: row.agent_state,
          backgroundIds: taskManager.backgroundTaskIds(row.id),
          processStartedAt: taskManager.sessionStartedAt(row.id),
        }),
      };
      return Response.json(body);
    },
  },

  "/api/tasks/:id/subagents/:agentId/transcript": {
    // `from` is a byte offset into the transcript, the `offset` of the last
    // answer; absent is the start. The answer holds only complete lines.
    async GET(req: Request & { params: { id: string; agentId: string } }) {
      const { id, agentId } = req.params;
      if (!AGENT_ID.test(agentId)) {
        return Response.json({ error: `"${agentId}" is not an agent id` }, { status: 400 });
      }
      const from = parseNonNegInt(new URL(req.url).searchParams.get("from"), 0);
      if (from === null) {
        return Response.json({ error: `"from" must be a non-negative integer` }, { status: 400 });
      }
      const row = taskManager.getTask(id);
      if (!row) return notFound(`Unknown task "${id}"`);
      const dir = subagentsDirFor(row.transcript_path);
      const file = dir ? findSubagentTranscript(dir, agentId) : undefined;
      if (!file) return notFound(`Task "${id}" has no subagent "${agentId}"`);
      try {
        return Response.json(await readTranscriptFrom(file, from));
      } catch {
        // Removed between finding it and reading it.
        return notFound(`Task "${id}" has no subagent "${agentId}"`);
      }
    },
  },
};
