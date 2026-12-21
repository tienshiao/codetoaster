import { test, expect } from "bun:test";
import { basename, presentComposerTab, presentTab } from "./tab-labels";

test("at the composer the agent tab reads as a new task, and nothing else changes", () => {
  expect(presentComposerTab({ kind: "agent" })).toEqual({
    kind: "agent",
    label: "New task",
    title: "Start a task in this project",
    closable: false,
  });
  const file = { kind: "file", path: "src/a.ts", line: 3 } as const;
  expect(presentComposerTab(file)).toEqual(presentTab(file));
  expect(presentComposerTab({ kind: "diffAll" })).toEqual(presentTab({ kind: "diffAll" }));
});

test("basename takes the last segment and tolerates a trailing slash", () => {
  expect(basename("src/lib/xtmux/pty.ts")).toBe("pty.ts");
  expect(basename("README.md")).toBe("README.md");
  expect(basename("src/lib/")).toBe("lib");
  expect(basename("")).toBe("");
});

test("the agent tab is prose and cannot be closed", () => {
  const agent = presentTab({ kind: "agent" });
  expect(agent.kind).toBe("agent");
  expect(agent.closable).toBe(false);
});

test("every other kind is closable", () => {
  const others = [
    presentTab({ kind: "shell", ptyId: "pty-1" }),
    presentTab({ kind: "diffAll" }),
    presentTab({ kind: "history" }),
    presentTab({ kind: "diff", path: "a/b.ts" }),
    presentTab({ kind: "file", path: "a/b.ts" }),
    presentTab({ kind: "commit", sha: "0123456789abcdef" }),
  ];
  expect(others.every((t) => t.closable)).toBe(true);
});

test("a path is shown by its basename and disambiguated by the tooltip", () => {
  const diff = presentTab({ kind: "diff", path: "src/lib/xtmux/pty.ts" });
  expect(diff.label).toBe("pty.ts");
  expect(diff.detail).toBeUndefined();
  expect(diff.title).toBe("src/lib/xtmux/pty.ts");
});

test("a file opened at a line says so, because the line is why it reopened", () => {
  const at = presentTab({ kind: "file", path: "src/server.ts", line: 42 });
  expect(at.label).toBe("server.ts");
  expect(at.detail).toBe(":42");
  expect(at.title).toBe("src/server.ts:42");

  const plain = presentTab({ kind: "file", path: "src/server.ts" });
  expect(plain.detail).toBeUndefined();
  expect(plain.title).toBe("src/server.ts");
});

test("a commit is labelled by the abbreviation git itself uses", () => {
  const commit = presentTab({ kind: "commit", sha: "6ca79d1f0a2b3c4d5e6f" });
  expect(commit.label).toBe("6ca79d1");
  expect(commit.title).toBe("6ca79d1f0a2b3c4d5e6f");
});

test("a subagent is labelled by its description, or by a short id when reopened from its key", () => {
  const labelled = presentTab({ kind: "subagent", agentId: "ac25038d08dbdc5e2", label: "Review the diff" });
  expect(labelled).toMatchObject({ kind: "subagent", label: "Review the diff", closable: true });
  expect(labelled.title).toContain("ac25038d08dbdc5e2");
  expect(presentTab({ kind: "subagent", agentId: "ac25038d08dbdc5e2" }).label).toBe("agent ac25038");
});

test("the kind is carried through, since it is the strip's only colour", () => {
  expect(presentTab({ kind: "diffAll" }).kind).toBe("diffAll");
  expect(presentTab({ kind: "history" }).kind).toBe("history");
  expect(presentTab({ kind: "shell", ptyId: "p" }).kind).toBe("shell");
});

test("a tab on another worktree names it, after any line, and its path is in the tooltip", () => {
  const file = presentTab({ kind: "file", path: "src/a.ts", line: 3, worktree: "/repo/wt/agent-a" });
  expect(file.label).toBe("a.ts");
  expect(file.detail).toBe(":3 @agent-a");
  expect(file.title).toContain("/repo/wt/agent-a");

  const diff = presentTab({ kind: "diff", path: "src/a.ts", worktree: "/w/6f1c2b8e-0000-4000-8000-000000000001" });
  expect(diff.detail).toBe("@6f1c2b8e-0000-4…");
  expect(presentTab({ kind: "diff", path: "src/a.ts" }).detail).toBeUndefined();
});
