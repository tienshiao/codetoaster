import { describe, expect, test } from "bun:test";
import { drawableAsMarkdown, reportOf, toolFields, runningCount, subagentGroups, subagentLabel, subagentTree, toolSummary, transcriptRows } from "./subagents";
import type { SubagentEntry, SubagentInfo } from "@/types/subagents";

function agent(id: string, overrides: Partial<SubagentInfo> = {}): SubagentInfo {
  return {
    id,
    agentType: "general-purpose",
    description: null,
    name: null,
    parentAgentId: null,
    depth: 1,
    model: null,
    background: true,
    worktreePath: null,
    workflowId: null,
    status: "running",
    startedAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("subagentTree", () => {
  test("nests children under their parent, oldest first at each level", () => {
    const rows = subagentTree([
      agent("c", { parentAgentId: "a", startedAt: 3 }),
      agent("a", { startedAt: 1 }),
      agent("b", { startedAt: 2 }),
      agent("d", { parentAgentId: "a", startedAt: 2 }),
    ]);
    expect(rows.map((r) => [r.agent.id, r.depth])).toEqual([
      ["a", 0],
      ["d", 1],
      ["c", 1],
      ["b", 0],
    ]);
  });

  test("an agent whose parent is not listed sits at the top", () => {
    expect(subagentTree([agent("x", { parentAgentId: "gone" })]).map((r) => r.depth)).toEqual([0]);
  });

  test("a cycle still gives every agent one row", () => {
    const rows = subagentTree([agent("a", { parentAgentId: "b" }), agent("b", { parentAgentId: "a" })]);
    expect(rows.map((r) => r.agent.id).sort()).toEqual(["a", "b"]);
  });
});

test("runningCount counts the running ones", () => {
  expect(runningCount([agent("a"), agent("b", { status: "finished" }), agent("c", { status: "stopped" })])).toBe(1);
  expect(runningCount(undefined)).toBe(0);
});

test("subagentLabel prefers the description, then name, type and id", () => {
  expect(subagentLabel(agent("a1234567890", { description: "Review" }))).toBe("Review");
  expect(subagentLabel(agent("a1234567890", { name: "code-review" }))).toBe("code-review");
  expect(subagentLabel(agent("a1234567890"))).toBe("general-purpose");
  expect(subagentLabel(agent("a1234567890", { agentType: null }))).toBe("agent a123456");
});

describe("toolSummary", () => {
  test("takes the most telling field's first line", () => {
    expect(toolSummary(JSON.stringify({ command: "ls -la\necho" }))).toBe("ls -la");
    expect(toolSummary(JSON.stringify({ file_path: "/a/b.ts", limit: 3 }))).toBe("/a/b.ts");
    expect(toolSummary(JSON.stringify({ pattern: "foo", path: "src" }))).toBe("src");
  });

  test("is empty for input it cannot read", () => {
    expect(toolSummary("not json")).toBe("");
    expect(toolSummary("{}")).toBe("");
    expect(toolSummary("[1]")).toBe("");
  });
});

describe("transcriptRows", () => {
  const at = null;
  test("pairs a call with its result, and keeps an orphan result on its own", () => {
    const entries: SubagentEntry[] = [
      { kind: "prompt", key: "p", at, text: "go" },
      { kind: "tool_use", key: "u", at, id: "t1", name: "Read", input: "{}" },
      { kind: "tool_result", key: "r", at, toolUseId: "t1", text: "ok", isError: false },
      { kind: "tool_result", key: "o", at, toolUseId: "elsewhere", text: "?", isError: false },
      { kind: "tool_use", key: "u2", at, id: "t2", name: "Bash", input: "{}" },
    ];
    const rows = transcriptRows(entries);
    expect(rows.map((r) => (r.kind === "tool" ? `tool:${r.call.id}:${r.result?.text ?? "-"}` : r.entry.key))).toEqual([
      "p",
      "tool:t1:ok",
      "o",
      "tool:t2:-",
    ]);
  });
});

describe("transcriptRows and unread results", () => {
  const at = null;
  const use = (id: string): SubagentEntry => ({ kind: "tool_use", key: `u-${id}`, at, id, name: "Read", input: "{}" });
  const res = (id: string): SubagentEntry => ({ kind: "tool_result", key: `r-${id}`, at, toolUseId: id, text: "ok", isError: false });

  test("a call the agent has written past had its result, unread", () => {
    const rows = transcriptRows([use("t1"), { kind: "text", key: "x", at, text: "Looked at it." }]);
    expect(rows[0]).toMatchObject({ kind: "tool", resultUnread: true });
  });

  test("a call at the end, or in a batch whose results are still arriving, is waiting", () => {
    const rows = transcriptRows([{ kind: "text", key: "x", at, text: "Reading both." }, use("t1"), use("t2"), res("t1")]);
    expect(rows.map((r) => (r.kind === "tool" ? [r.call.id, !!r.result, !!r.resultUnread] : r.entry.key))).toEqual([
      "x",
      ["t1", true, false],
      ["t2", false, false],
    ]);
  });
});

describe("drawableAsMarkdown", () => {
  test("refuses only a table that would pad out to a huge one", () => {
    expect(drawableAsMarkdown("# Hi\n\n---\n" + "line\n".repeat(9000))).toBe(true);
    expect(drawableAsMarkdown("|a|b|c|\n|-|-|-|\n" + "|1|2|3|\n".repeat(1000))).toBe(true);
    expect(drawableAsMarkdown("|a".repeat(2000) + "\n" + "|-".repeat(2000) + "\n" + "|b\n".repeat(1500))).toBe(false);
  });
});

describe("tool input", () => {
  test("reads as fields, with real line breaks and an edit's sides marked", () => {
    const input = JSON.stringify({ file_path: "a.ts", old_string: "a\nb", new_string: "c", replace_all: false });
    expect(toolFields(input)).toEqual([
      { name: "file_path", value: "a.ts" },
      { name: "old_string", value: "a\nb", change: "removed" },
      { name: "new_string", value: "c", change: "added" },
      { name: "replace_all", value: "false" },
    ]);
  });

  test("is null when it is cut short or not an object", () => {
    expect(toolFields('{"content":"half')).toBeNull();
    expect(toolFields("[1]")).toBeNull();
  });

  test("a hand-back's message is the report, and nothing else is", () => {
    const input = JSON.stringify({ message: "## Done" });
    expect(reportOf({ name: "SubagentHandback", input })).toBe("## Done");
    expect(reportOf({ name: "SendMessage", input })).toBeNull();
    expect(reportOf({ name: "SubagentHandback", input: '{"message":"cut' })).toBeNull();
  });
});

test("a long path is summarised by its end, where the file's name is", () => {
  const of = (file_path: string) => toolSummary(JSON.stringify({ file_path }));
  expect(of("/Users/me/repo/.claude/worktrees/x/src/lib/agent/subagents.ts")).toBe("…/src/lib/agent/subagents.ts");
  expect(of("src/lib/db.ts")).toBe("src/lib/db.ts");
});

describe("subagentGroups", () => {
  const ids = (groups: { agent: SubagentInfo }[]) => groups.map((group) => group.agent.id);

  test("puts groups with anything running first, by start, and the rest by last write", () => {
    const { running, finished } = subagentGroups([
      agent("old", { status: "finished", startedAt: 1, updatedAt: 2 }),
      agent("late", { status: "finished", startedAt: 2, updatedAt: 3 }),
      agent("late-child", { parentAgentId: "late", status: "finished", startedAt: 3, updatedAt: 9 }),
      agent("stopped", { status: "stopped", startedAt: 4, updatedAt: 5 }),
      agent("parent", { status: "finished", startedAt: 5, updatedAt: 6 }),
      agent("child", { parentAgentId: "parent", startedAt: 6, updatedAt: 6 }),
      agent("new", { startedAt: 7, updatedAt: 7 }),
    ]);
    expect(ids(running)).toEqual(["new", "parent"]);
    expect(running.map((group) => group.nestedRunning)).toEqual([false, true]);
    expect(ids(finished)).toEqual(["late", "stopped", "old"]);
    expect(finished[0]!.nested.map((row) => [row.agent.id, row.depth])).toEqual([["late-child", 1]]);
  });

  test("filters by every word, on nested agents too, keeping the group whole", () => {
    const agents = [
      agent("a", { description: "TASK-150 compressed bundles", status: "finished" }),
      agent("b", { parentAgentId: "a", name: "code-review", status: "finished" }),
      agent("c", { description: "TASK-151 meter", worktreePath: "/repo/wt/meters", status: "finished" }),
    ];
    expect(ids(subagentGroups(agents, "task-150 bundles").finished)).toEqual(["a"]);
    const nested = subagentGroups(agents, "code-review").finished;
    expect(ids(nested)).toEqual(["a"]);
    expect(nested[0]!.nested).toHaveLength(1);
    expect(ids(subagentGroups(agents, "METERS").finished)).toEqual(["c"]);
    // The path above a worktree's own name says nothing about the agent.
    expect(ids(subagentGroups(agents, "repo").finished)).toEqual([]);
  });
});
