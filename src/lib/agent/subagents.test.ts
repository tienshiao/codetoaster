import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import {
  agentIdOfPath,
  endsTurn,
  entriesOfLine,
  findSubagentTranscript,
  listSubagents,
  MAX_TEXT,
  parseMeta,
  readTranscriptFrom,
  subagentStatus,
  subagentsDirFor,
  type ParentState,
} from "./subagents";
import type { SubagentEntry } from "../../types/subagents";
import { cleanupSessions, jsonl, line, makeSession, metaFor, writeAgent } from "../../../test/subagent-fixtures";

afterEach(cleanupSessions);

const busy: ParentState = { lifecycle: "live", agentState: "busy" };

describe("subagentsDirFor", () => {
  test("is the session's directory beside its transcript", () => {
    expect(subagentsDirFor("/p/abc.jsonl")).toBe(path.join("/p", "abc", "subagents"));
  });

  test("is null without a transcript", () => {
    expect(subagentsDirFor(null)).toBeNull();
    expect(subagentsDirFor("/p/not-a-transcript.txt")).toBeNull();
  });
});

describe("agentIdOfPath", () => {
  test("names the agent of its transcript, meta and sidecar files, at any depth", () => {
    expect(agentIdOfPath("agent-ac25.jsonl")).toBe("ac25");
    expect(agentIdOfPath("agent-ac25.meta.json")).toBe("ac25");
    expect(agentIdOfPath("agent-ac25.forked-skill.json")).toBe("ac25");
    expect(agentIdOfPath("workflows/wf_1/agent-b7.jsonl")).toBe("b7");
  });

  test("names nothing for other files", () => {
    expect(agentIdOfPath("workflows")).toBeUndefined();
    expect(agentIdOfPath("model-calls/x.json")).toBeUndefined();
  });
});

describe("parseMeta", () => {
  test("reads the fields it knows", () => {
    expect(
      parseMeta(metaFor({ name: "code-review", parentAgentId: "a1", spawnDepth: 2, inheritedWorktreePath: "/w", finished: true })),
    ).toEqual({
      agentType: "general-purpose",
      description: "Review the diff",
      name: "code-review",
      parentAgentId: "a1",
      depth: 2,
      model: "claude-opus-5-5",
      background: true,
      worktreePath: "/w",
      finished: true,
    });
  });

  test("reads an agent's own worktree as well as one it inherited", () => {
    expect(parseMeta(metaFor({ worktreePath: "/own" })).worktreePath).toBe("/own");
    expect(parseMeta(metaFor({ worktreePath: "/own", inheritedWorktreePath: "/w" })).worktreePath).toBe("/own");
    expect(parseMeta(metaFor({ worktreePath: "", inheritedWorktreePath: "/w" })).worktreePath).toBe("/w");
    expect(parseMeta(metaFor()).worktreePath).toBeNull();
  });

  test("answers nulls, not errors, for anything malformed", () => {
    expect(parseMeta(null)).toMatchObject({ agentType: null, depth: null, background: null, finished: false });
    expect(parseMeta({ agentType: 3, spawnDepth: "2", requestShape: "sideways", finished: "yes" })).toMatchObject({
      agentType: null,
      depth: null,
      background: null,
      finished: false,
    });
    expect(parseMeta({ requestShape: "foreground" }).background).toBe(false);
  });
});

describe("entriesOfLine", () => {
  test("turns each conversational block into an entry", () => {
    expect(entriesOfLine(line.prompt("a", "Do it"))).toMatchObject([{ kind: "prompt", text: "Do it" }]);
    expect(entriesOfLine(line.thinking("a", "hmm"))).toMatchObject([{ kind: "thinking", text: "hmm" }]);
    expect(entriesOfLine(line.text("a", "Done", "end_turn"))).toMatchObject([{ kind: "text", text: "Done" }]);
    const [use] = entriesOfLine(line.toolUse("a", "toolu_9", "Bash", { command: "ls" }));
    expect(use).toMatchObject({ kind: "tool_use", id: "toolu_9", name: "Bash" });
    expect(JSON.parse((use as { input: string }).input)).toEqual({ command: "ls" });
    expect(entriesOfLine(line.toolResult("a", "toolu_9", [{ type: "text", text: "out" }, { type: "image" }]))).toMatchObject([
      { kind: "tool_result", toolUseId: "toolu_9", text: "out\n[image]", isError: false },
    ]);
  });

  test("keys entries by line and block, so they are stable across reads", () => {
    const l = line.text("a", "x");
    expect(entriesOfLine(l)[0]!.key).toBe(entriesOfLine(l)[0]!.key);
    expect(entriesOfLine(l)[0]!.key).toBe(`${l.uuid}:0`);
  });

  test("drops what is not conversation", () => {
    for (const l of [line.metaUser("a"), line.attachment("a"), line.apiRequest("a"), line.dataFlow("a")]) {
      expect(entriesOfLine(l as Record<string, unknown>)).toEqual([]);
    }
    expect(entriesOfLine(line.thinking("a", "  "))).toEqual([]);
  });

  test("cuts long text and says so", () => {
    const [entry] = entriesOfLine(line.toolResult("a", "t", "x".repeat(30_000)));
    expect(entry).toMatchObject({ truncated: true });
    expect((entry as { text: string }).text.length).toBe(20_000);
  });

  test("marks an error result", () => {
    const l = line.toolResult("a", "t", "boom");
    (l.message.content[0] as Record<string, unknown>).is_error = true;
    expect(entriesOfLine(l)).toMatchObject([{ isError: true }]);
  });
});

describe("endsTurn", () => {
  test("is true when the last conversational line ended the turn", () => {
    expect(endsTurn([line.prompt("a", "go"), line.text("a", "done", "end_turn"), line.apiRequest("a")])).toBe(true);
    expect(endsTurn([line.toolResult("a", "t", "delivered", { toolEndsTurn: true }), line.attachment("a")])).toBe(true);
  });

  test("is false mid-turn", () => {
    expect(endsTurn([line.prompt("a", "go")])).toBe(false);
    expect(endsTurn([line.toolUse("a", "t", "Read", {})])).toBe(false);
    expect(endsTurn([line.text("a", "done", "end_turn"), line.toolResult("a", "t", "x")])).toBe(false);
    expect(endsTurn([])).toBe(false);
  });
});

describe("subagentStatus", () => {
  const known = new Set(["a1", "a2"]);
  const running = { id: "a1", finished: false, endedTurn: false };

  test("an ending in the files is finished whatever the parent says", () => {
    expect(subagentStatus({ ...running, finished: true }, busy, known)).toBe("finished");
    expect(subagentStatus({ ...running, endedTurn: true }, { lifecycle: "suspended", agentState: "exited" }, known)).toBe(
      "finished",
    );
  });

  test("a parent that is not running stops its unfinished subagents", () => {
    expect(subagentStatus(running, { lifecycle: "suspended", agentState: "idle" }, known)).toBe("stopped");
    expect(subagentStatus(running, { lifecycle: "live", agentState: "exited" }, known)).toBe("stopped");
    expect(subagentStatus(running, { lifecycle: "live", agentState: "could_not_resume" }, known)).toBe("stopped");
  });

  test("an idle parent has nothing running", () => {
    expect(subagentStatus(running, { lifecycle: "live", agentState: "idle" }, known)).toBe("finished");
  });

  test("a background Stop that lists our agents finishes the ones it leaves out", () => {
    const parent: ParentState = { lifecycle: "live", agentState: "background", backgroundIds: new Set(["a2"]) };
    expect(subagentStatus(running, parent, known)).toBe("finished");
    expect(subagentStatus({ ...running, id: "a2" }, parent, known)).toBe("running");
  });

  test("a background list naming none of ours is not read", () => {
    const parent: ParentState = { lifecycle: "live", agentState: "background", backgroundIds: new Set(["shell-1"]) };
    expect(subagentStatus(running, parent, known)).toBe("running");
    expect(subagentStatus(running, { lifecycle: "live", agentState: "background" }, known)).toBe("running");
  });

  test("a nested agent is read by the top-level agent it descends from", () => {
    const parent: ParentState = { lifecycle: "live", agentState: "background", backgroundIds: new Set(["a2"]) };
    expect(subagentStatus({ ...running, id: "c1", rootId: "a2" }, parent, known)).toBe("running");
    expect(subagentStatus({ ...running, id: "c2", rootId: "a1" }, parent, known)).toBe("finished");
    // Listed in its own right, under a top-level agent that is not.
    expect(subagentStatus({ ...running, id: "a2", rootId: "a1" }, parent, known)).toBe("running");
  });

  test("an unfinished agent an earlier process left behind is stopped", () => {
    const parent: ParentState = { ...busy, processStartedAt: 1_000 };
    expect(subagentStatus({ ...running, updatedAt: 999 }, parent, known)).toBe("stopped");
    expect(subagentStatus({ ...running, updatedAt: 999 }, { ...parent, agentState: "idle" }, known)).toBe("stopped");
    expect(subagentStatus({ ...running, updatedAt: 1_001 }, parent, known)).toBe("running");
    expect(subagentStatus({ ...running, updatedAt: 999, endedTurn: true }, parent, known)).toBe("finished");
  });

  test("a busy parent's unfinished subagent is running", () => {
    expect(subagentStatus(running, busy, known)).toBe("running");
    expect(subagentStatus(running, { lifecycle: "live", agentState: "needs_attention" }, known)).toBe("running");
  });
});

describe("listSubagents", () => {
  test("an absent directory is an empty list", async () => {
    const session = makeSession();
    expect(await listSubagents(session.subagentsDir, busy)).toEqual([]);
    expect(await listSubagents(null, busy)).toEqual([]);
  });

  test("reads a file again only once it has changed", async () => {
    const session = makeSession();
    const { transcript } = writeAgent(session, {
      id: "a1",
      meta: metaFor(),
      lines: [line.prompt("a1", "go"), line.text("a1", "done", "end_turn")],
    });
    const status = async () => (await listSubagents(session.subagentsDir, busy))[0]!.status;
    const settled = new Date(Date.now() + 60_000);
    fs.utimesSync(transcript, settled, settled);
    expect(await status()).toBe("finished");
    // Same size and time, so what it holds now is not looked at.
    fs.writeFileSync(transcript, " ".repeat(fs.statSync(transcript).size));
    fs.utimesSync(transcript, settled, settled);
    expect(await status()).toBe("finished");
    const later = new Date(settled.getTime() + 1000);
    fs.utimesSync(transcript, later, later);
    expect(await status()).toBe("running");
  });

  test("lists top-level, nested and workflow agents with their meta and status", async () => {
    const session = makeSession();
    writeAgent(session, {
      id: "a1",
      meta: metaFor({ finished: true }),
      lines: [line.prompt("a1", "go"), line.text("a1", "done", "end_turn")],
    });
    writeAgent(session, {
      id: "a2",
      meta: metaFor({ parentAgentId: "a1", spawnDepth: 2, inheritedWorktreePath: "/wt", requestShape: "foreground" }),
      lines: [line.prompt("a2", "look"), line.toolUse("a2", "t", "Read", {})],
    });
    writeAgent(session, { id: "w1", workflowId: "wf_9", meta: metaFor(), lines: [line.prompt("w1", "x")] });
    // Sidecar and stray files are not agents.
    fs.writeFileSync(path.join(session.subagentsDir, "agent-a1.forked-skill.json"), "{}");
    fs.mkdirSync(path.join(session.subagentsDir, "model-calls"));

    const agents = await listSubagents(session.subagentsDir, busy);
    const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
    expect(Object.keys(byId).sort()).toEqual(["a1", "a2", "w1"]);
    expect(byId.a1).toMatchObject({ status: "finished", depth: 1, parentAgentId: null, background: true, workflowId: null });
    expect(byId.a2).toMatchObject({ status: "running", depth: 2, parentAgentId: "a1", worktreePath: "/wt", background: false });
    expect(byId.w1).toMatchObject({ status: "running", workflowId: "wf_9" });
    expect(agents.every((a) => a.updatedAt > 0 && a.startedAt > 0)).toBe(true);
  });

  test("an agent with unreadable meta, or none yet, is still listed", async () => {
    const session = makeSession();
    writeAgent(session, { id: "a1", meta: "{not json", lines: [line.prompt("a1", "go")] });
    writeAgent(session, { id: "a2", lines: [line.prompt("a2", "go")] });
    writeAgent(session, { id: "a3", meta: metaFor() });
    const agents = await listSubagents(session.subagentsDir, busy);
    expect(agents.map((a) => a.id).sort()).toEqual(["a1", "a2", "a3"]);
    expect(agents.find((a) => a.id === "a1")).toMatchObject({ agentType: null, status: "running" });
  });

  test("reads the ending from the tail of a long transcript", async () => {
    const session = makeSession();
    const filler = Array.from({ length: 400 }, (_, i) => line.toolResult("a1", `t${i}`, "y".repeat(1000)));
    writeAgent(session, { id: "a1", meta: metaFor(), lines: [line.prompt("a1", "go"), ...filler, line.text("a1", "ok", "end_turn")] });
    const [agent] = await listSubagents(session.subagentsDir, busy);
    expect(agent!.status).toBe("finished");
  });

  test("a background list keeps the agents nested under a listed one running", async () => {
    const session = makeSession();
    writeAgent(session, { id: "a1", meta: metaFor(), lines: [line.prompt("a1", "go")] });
    writeAgent(session, { id: "a2", meta: metaFor(), lines: [line.prompt("a2", "go")] });
    writeAgent(session, { id: "c1", meta: metaFor({ parentAgentId: "a2", spawnDepth: 2 }), lines: [line.prompt("c1", "go")] });
    const parent: ParentState = { lifecycle: "live", agentState: "background", backgroundIds: new Set(["a2"]) };
    const agents = await listSubagents(session.subagentsDir, parent);
    expect(Object.fromEntries(agents.map((a) => [a.id, a.status]))).toEqual({ a1: "finished", a2: "running", c1: "running" });
  });

  test("an unfinished agent last written before the process started is stopped", async () => {
    const session = makeSession();
    const old = writeAgent(session, { id: "a1", meta: metaFor(), lines: [line.prompt("a1", "go")] });
    writeAgent(session, { id: "a2", meta: metaFor(), lines: [line.prompt("a2", "go")] });
    const startedAt = Date.now();
    fs.utimesSync(old.transcript, new Date(startedAt - 60_000), new Date(startedAt - 60_000));
    const agents = await listSubagents(session.subagentsDir, { ...busy, processStartedAt: startedAt - 1_000 });
    expect(Object.fromEntries(agents.map((a) => [a.id, a.status]))).toEqual({ a1: "stopped", a2: "running" });
  });
});

describe("findSubagentTranscript", () => {
  test("finds an agent at the top or in a workflow, and nothing else", () => {
    const session = makeSession();
    const top = writeAgent(session, { id: "a1", lines: [] });
    const wf = writeAgent(session, { id: "w1", workflowId: "wf_1", lines: [] });
    expect(findSubagentTranscript(session.subagentsDir, "a1")).toBe(top.transcript);
    expect(findSubagentTranscript(session.subagentsDir, "w1")).toBe(wf.transcript);
    expect(findSubagentTranscript(session.subagentsDir, "zz")).toBeUndefined();
    expect(findSubagentTranscript(session.subagentsDir, "../a1")).toBeUndefined();
  });
});

describe("readTranscriptFrom", () => {
  test("throws for a transcript that is gone rather than reading it as truncated", async () => {
    const session = makeSession();
    const { transcript } = writeAgent(session, { id: "a1", lines: [line.prompt("a1", "go")] });
    fs.rmSync(transcript);
    await expect(readTranscriptFrom(transcript, 10)).rejects.toThrow();
  });

  test("reads complete lines and hands back where to resume", async () => {
    const session = makeSession();
    const { transcript } = writeAgent(session, { id: "a1", lines: [line.prompt("a1", "go"), line.apiRequest("a1"), line.text("a1", "one")] });
    const first = await readTranscriptFrom(transcript, 0);
    expect(first.entries.map((e) => e.kind)).toEqual(["prompt", "text"]);
    expect(first).toMatchObject({ offset: fs.statSync(transcript).size, more: false, reset: false });

    // A line still being written is left for the next read.
    const torn = JSON.stringify(line.text("a1", "two"));
    fs.appendFileSync(transcript, torn.slice(0, 20));
    const second = await readTranscriptFrom(transcript, first.offset);
    expect(second).toMatchObject({ entries: [], offset: first.offset, more: false });

    fs.appendFileSync(transcript, `${torn.slice(20)}\n`);
    const third = await readTranscriptFrom(transcript, second.offset);
    expect(third.entries).toMatchObject([{ kind: "text", text: "two" }]);
  });

  test("stops at the cap on a line boundary and says there is more", async () => {
    const session = makeSession();
    const lines = Array.from({ length: 20 }, (_, i) => line.text("a1", `m${i}`));
    const { transcript } = writeAgent(session, { id: "a1", lines });
    const seen: string[] = [];
    let offset = 0;
    let more = true;
    let reads = 0;
    while (more) {
      const page = await readTranscriptFrom(transcript, offset, 1000);
      seen.push(...page.entries.map((e) => (e as { text: string }).text));
      offset = page.offset;
      more = page.more;
      reads += 1;
    }
    expect(reads).toBeGreaterThan(1);
    expect(seen).toEqual(lines.map((_, i) => `m${i}`));
  });

  test("skips a single line longer than the cap", async () => {
    const session = makeSession();
    const big = { type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: "z".repeat(5000) } };
    const { transcript } = writeAgent(session, { id: "a1", lines: [big, line.text("a1", "after")] });
    const first = await readTranscriptFrom(transcript, 0, 1000);
    expect(first.entries).toEqual([]);
    expect(first.more).toBe(true);
    const second = await readTranscriptFrom(transcript, first.offset, 1000);
    expect(second.entries).toMatchObject([{ text: "after" }]);
  });

  test("starts again from the top when the offset is past the end", async () => {
    const session = makeSession();
    const { transcript } = writeAgent(session, { id: "a1", lines: [line.text("a1", "x")] });
    fs.writeFileSync(transcript, jsonl([line.text("a1", "new")]));
    const page = await readTranscriptFrom(transcript, 10_000);
    expect(page).toMatchObject({ reset: true, entries: [{ text: "new" }] });
  });
});

test("input over the cap is shortened inside its strings, so it still parses", () => {
  const entry = (input: unknown) =>
    entriesOfLine({
      type: "assistant",
      uuid: "u",
      message: { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Write", input }] },
    })[0] as Extract<SubagentEntry, { kind: "tool_use" }>;
  const long = entry({ file_path: "a.ts", content: "x\n".repeat(MAX_TEXT) });
  expect(long.truncated).toBe(true);
  expect(JSON.parse(long.input)).toEqual({ file_path: "a.ts", content: "x\n".repeat(MAX_TEXT / 2) });
  // Many strings, none long: nothing to shorten, so the text is cut.
  const many = entry({ items: Array.from({ length: 20_000 }, () => "item") });
  expect(many).toMatchObject({ truncated: true });
  expect(many.input).toHaveLength(MAX_TEXT);
});
