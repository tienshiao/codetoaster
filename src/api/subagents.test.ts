import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { initDatabase } from "../lib/db";
import { taskManager } from "../lib/tasks/manager";
import { taskDir } from "../lib/agent/spawn";
import { taskRoutes } from "./tasks";
import { subagentRoutes } from "./subagents";
import { cleanupSessions, jsonl, line, makeSession, metaFor, writeAgent, type SessionFixture } from "../../test/subagent-fixtures";
import type { SubagentsResponse, SubagentTranscriptResponse } from "../types/subagents";

// Through a real Bun.serve, so the params, statuses and bodies under test are
// the ones a client gets. The task is a real one (the fake agent stands in);
// its transcript is pointed at a fixture directory by the SessionStart hook
// its agent would have sent.
let server: ReturnType<typeof Bun.serve>;
let base: string;
let dbDir: string;
const created: string[] = [];

beforeAll(() => {
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-subagentroutes-"));
  initDatabase(path.join(dbDir, "codetoaster.db"));
  taskManager.loadProjects();
  server = Bun.serve({
    port: 0,
    routes: { ...taskRoutes, ...subagentRoutes } as any,
    fetch: () => new Response("", { status: 404 }),
  });
  base = `http://localhost:${server.port}`;
});

afterEach(async () => {
  for (const task of [...taskManager.listTasks(), ...taskManager.listArchivedTasks()]) {
    await taskManager.deleteTask(task.id);
  }
  for (const id of created.splice(0)) fs.rmSync(taskDir(id), { recursive: true, force: true });
  cleanupSessions();
  await Bun.sleep(50);
});

afterAll(() => {
  server.stop(true);
  fs.rmSync(dbDir, { recursive: true, force: true });
});

async function taskWithSession(): Promise<{ id: string; session: SessionFixture }> {
  const res = await fetch(`${base}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(res.status).toBe(201);
  const { id } = await res.json();
  created.push(id);
  const session = makeSession();
  taskManager.applyHook(id, {
    hook_event_name: "SessionStart",
    source: "startup",
    session_id: session.sessionId,
    transcript_path: session.transcriptPath,
  });
  // Mid-turn, which is when an agent has subagents running. An idle one has
  // none, by `subagentStatus`.
  taskManager.applyHook(id, { hook_event_name: "UserPromptSubmit" });
  return { id, session };
}

async function list(id: string): Promise<Response> {
  return fetch(`${base}/api/tasks/${id}/subagents`);
}

async function transcript(id: string, agentId: string, query = ""): Promise<Response> {
  return fetch(`${base}/api/tasks/${id}/subagents/${agentId}/transcript${query}`);
}

describe("GET /api/tasks/:id/subagents", () => {
  test("lists the task's subagents with their status", async () => {
    const { id, session } = await taskWithSession();
    writeAgent(session, {
      id: "a1",
      meta: metaFor({ description: "Review", finished: true }),
      lines: [line.prompt("a1", "go"), line.text("a1", "done", "end_turn")],
    });
    writeAgent(session, {
      id: "a2",
      meta: metaFor({ parentAgentId: "a1", spawnDepth: 2 }),
      lines: [line.prompt("a2", "look")],
    });

    const res = await list(id);
    expect(res.status).toBe(200);
    const body: SubagentsResponse = await res.json();
    expect(body.live).toBe(true);
    expect(body.agents.map((a) => [a.id, a.status, a.parentAgentId])).toEqual([
      ["a1", "finished", null],
      ["a2", "running", "a1"],
    ]);
    expect(body.agents[0]).toMatchObject({ description: "Review", agentType: "general-purpose", depth: 1 });
  });

  test("a background Stop that leaves an agent out finishes it", async () => {
    const { id, session } = await taskWithSession();
    writeAgent(session, { id: "a1", meta: metaFor(), lines: [line.prompt("a1", "go")] });
    writeAgent(session, { id: "a2", meta: metaFor(), lines: [line.prompt("a2", "go")] });
    taskManager.applyHook(id, {
      hook_event_name: "Stop",
      background_tasks: [{ id: "a2", type: "subagent", status: "running" }],
    });
    const body: SubagentsResponse = await (await list(id)).json();
    expect(body.agents.map((a) => [a.id, a.status])).toEqual([
      ["a1", "finished"],
      ["a2", "running"],
    ]);
  });

  test("a task with no subagents, or no transcript, answers an empty list", async () => {
    const { id } = await taskWithSession();
    expect(await (await list(id)).json()).toEqual({ live: true, agents: [] });

    const res = await fetch(`${base}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const bare = await res.json();
    created.push(bare.id);
    expect(await (await list(bare.id)).json()).toEqual({ live: true, agents: [] });
  });

  test("a suspended task's unfinished subagents are stopped", async () => {
    const { id, session } = await taskWithSession();
    writeAgent(session, { id: "a1", meta: metaFor(), lines: [line.prompt("a1", "go")] });
    await fetch(`${base}/api/tasks/${id}/close`, { method: "POST" });
    const body: SubagentsResponse = await (await list(id)).json();
    expect(body.live).toBe(false);
    expect(body.agents.map((a) => a.status)).toEqual(["stopped"]);
  });

  test("a resumed session's agents from the process before it are stopped", async () => {
    const { id, session } = await taskWithSession();
    const old = writeAgent(session, { id: "a1", meta: metaFor(), lines: [line.prompt("a1", "go")] });
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(old.transcript, past, past);
    // A compaction is the same process carrying on: nothing it says moves the start.
    taskManager.applyHook(id, { hook_event_name: "SessionStart", source: "compact", session_id: session.sessionId, transcript_path: session.transcriptPath });
    taskManager.applyHook(id, { hook_event_name: "UserPromptSubmit" });
    const before: SubagentsResponse = await (await list(id)).json();
    expect(before.agents.map((a) => a.status)).toEqual(["stopped"]);

    // The fixture's first SessionStart was already after the write; a resume
    // with a newer agent written after it leaves that one running.
    taskManager.applyHook(id, { hook_event_name: "SessionStart", source: "resume", session_id: session.sessionId, transcript_path: session.transcriptPath });
    taskManager.applyHook(id, { hook_event_name: "UserPromptSubmit" });
    writeAgent(session, { id: "a2", meta: metaFor(), lines: [line.prompt("a2", "go")] });
    const after: SubagentsResponse = await (await list(id)).json();
    expect(after.agents.map((a) => [a.id, a.status])).toEqual([
      ["a1", "stopped"],
      ["a2", "running"],
    ]);
  });

  test("404s for a task that isn't there", async () => {
    const res = await list("no-such-task");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Unknown task "no-such-task"');
  });
});

describe("GET /api/tasks/:id/subagents/:agentId/transcript", () => {
  test("reads the conversation and resumes from the offset", async () => {
    const { id, session } = await taskWithSession();
    const files = writeAgent(session, {
      id: "a1",
      meta: metaFor(),
      lines: [line.prompt("a1", "go"), line.attachment("a1"), line.toolUse("a1", "t1", "Read", { file_path: "/x" })],
    });

    const res = await transcript(id, "a1");
    expect(res.status).toBe(200);
    const first: SubagentTranscriptResponse = await res.json();
    expect(first.entries.map((e) => e.kind)).toEqual(["prompt", "tool_use"]);
    expect(first).toMatchObject({ more: false, reset: false });

    fs.appendFileSync(files.transcript, jsonl([line.toolResult("a1", "t1", "contents")]));
    const second: SubagentTranscriptResponse = await (await transcript(id, "a1", `?from=${first.offset}`)).json();
    expect(second.entries).toMatchObject([{ kind: "tool_result", toolUseId: "t1", text: "contents" }]);
  });

  test("finds a workflow's agent", async () => {
    const { id, session } = await taskWithSession();
    writeAgent(session, { id: "w1", workflowId: "wf_1", lines: [line.prompt("w1", "go")] });
    const body: SubagentTranscriptResponse = await (await transcript(id, "w1")).json();
    expect(body.entries).toMatchObject([{ kind: "prompt", text: "go" }]);
  });

  test("400s for a malformed agent id or offset", async () => {
    const { id } = await taskWithSession();
    const badId = await transcript(id, "a.b");
    expect(badId.status).toBe(400);
    expect((await badId.json()).error).toBe('"a.b" is not an agent id');
    const badFrom = await transcript(id, "a1", "?from=-3");
    expect(badFrom.status).toBe(400);
    expect((await badFrom.json()).error).toBe('"from" must be a non-negative integer');
  });

  test("404s for an unknown task or agent", async () => {
    const { id } = await taskWithSession();
    expect((await transcript("no-such-task", "a1")).status).toBe(404);
    const res = await transcript(id, "zz");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe(`Task "${id}" has no subagent "zz"`);
  });
});
