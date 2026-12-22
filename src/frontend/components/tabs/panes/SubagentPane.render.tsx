import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { taskKeys } from "@/frontend/query-keys";
import { taskRoot } from "@/frontend/repo-root";
import { getViewState, resetViewStates, setViewField, viewRef } from "@/frontend/view-state-store";
import { SubagentsSection } from "@/frontend/components/SubagentsSection";
import { useExplorerRail } from "@/frontend/components/Explorer";
import type { SubagentEntry, SubagentInfo } from "@/types/subagents";
import { SubagentPane } from "./SubagentPane";

/**
 * The subagent views (TASK-173) against a stubbed server: the transcript tab
 * reads on from its offset when invalidated (what a `subagents` frame does),
 * holds the reader's place across a remount, says when the files are gone;
 * the section draws the tree and opens tabs; the rail counts what is running.
 *
 * Happy DOM lays nothing out, so `scrollHeight` is stubbed where the follow
 * behaviour depends on it.
 */

const root = taskRoot("t1");
const view = viewRef("t1", "subagent:a1");

/** The transcript as the server holds it: entries, each standing for one
 * line of the given byte length, so offsets are real numbers to resume from. */
let lines: SubagentEntry[] = [];
let agents: SubagentInfo[] = [];
let transcriptStatus = 200;
let requests: string[] = [];

const LINE = 100;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function agent(id: string, overrides: Partial<SubagentInfo> = {}): SubagentInfo {
  return {
    id,
    agentType: "general-purpose",
    description: `Agent ${id}`,
    name: null,
    parentAgentId: null,
    depth: 1,
    model: "claude-opus-5-5",
    background: true,
    worktreePath: null,
    workflowId: null,
    status: "running",
    startedAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const at = null;
const text = (key: string, value: string): SubagentEntry => ({ kind: "text", key, at, text: value });

beforeEach(() => {
  resetViewStates("t1");
  lines = [{ kind: "prompt", key: "p", at, text: "Find the bug" }];
  agents = [agent("a1")];
  transcriptStatus = 200;
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      requests.push(url);
      const [path, query = ""] = url.split("?");
      if (path!.endsWith("/subagents")) return json({ live: true, agents });
      if (path!.endsWith("/transcript")) {
        if (transcriptStatus === 404) return json({ error: "gone" }, 404);
        const from = Number(new URLSearchParams(query).get("from") ?? 0);
        const start = Math.floor(from / LINE);
        return json({ entries: lines.slice(start), offset: lines.length * LINE, more: false, reset: false });
      }
      return json({ error: "not stubbed" }, 404);
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

function mount(node: ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...render(node, { wrapper }) };
}

function transcriptRequests(): string[] {
  return requests.filter((url) => url.includes("/transcript"));
}

describe("SubagentPane", () => {
  test("reads on from its offset when a frame invalidates it, appending rather than refetching", async () => {
    const { client } = mount(<SubagentPane root={root} view={view} agentId="a1" />);
    expect(await screen.findByText("Find the bug")).toBeTruthy();
    expect(await screen.findByText("Agent a1")).toBeTruthy();
    expect(transcriptRequests()).toEqual(["/api/tasks/t1/subagents/a1/transcript?from=0"]);

    lines.push(text("t1", "Found it in parse.ts"));
    await act(() => client.invalidateQueries({ queryKey: taskKeys.subagentTranscript("t1", "a1") }));
    expect(await screen.findByText("Found it in parse.ts")).toBeTruthy();
    expect(transcriptRequests()[1]).toBe(`/api/tasks/t1/subagents/a1/transcript?from=${LINE}`);
    // The prompt is still there once, not read twice.
    expect(screen.getAllByText("Find the bug")).toHaveLength(1);
  });

  test("pairs a tool call with its result, collapsed until opened", async () => {
    lines.push(
      { kind: "tool_use", key: "u", at, id: "toolu_1", name: "Bash", input: JSON.stringify({ command: "bun test" }) },
      { kind: "tool_result", key: "r", at, toolUseId: "toolu_1", text: "3 pass", isError: false },
    );
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    const call = await screen.findByText("Bash");
    expect(screen.getByText("bun test")).toBeTruthy();
    expect(screen.queryByText("3 pass")).toBeNull();
    fireEvent.click(call.closest("button")!);
    expect(screen.getByText("3 pass")).toBeTruthy();
    expect(getViewState("subagent", view).expanded.has("u")).toBe(true);
  });

  test("a call the agent wrote past without a result reads as done, not waiting", async () => {
    lines.push(
      { kind: "tool_use", key: "u", at, id: "toolu_1", name: "Read", input: JSON.stringify({ file_path: "shot.png" }) },
      text("after", "That screenshot shows the bug."),
      { kind: "tool_use", key: "u2", at, id: "toolu_2", name: "Bash", input: JSON.stringify({ command: "bun test" }) },
    );
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    const read = await screen.findByText("Read");
    const row = read.closest("button")!;
    expect(row.querySelector('[title="done; its result is not shown here"]')).toBeTruthy();
    const bash = screen.getByText("Bash").closest("button")!;
    expect(bash.querySelector('[title="waiting for its result"]')).toBeTruthy();
    fireEvent.click(row);
    expect(screen.getByText(/Its result is not shown here/)).toBeTruthy();
  });

  const call = (name: string, input: unknown, key = "u"): SubagentEntry => ({
    kind: "tool_use",
    key,
    at,
    id: `toolu_${key}`,
    name,
    input: typeof input === "string" ? input : JSON.stringify(input),
  });

  test("replies are markdown, and nothing in them loads from elsewhere", async () => {
    lines.push(
      text("t", "Found **it**, see [the file](src/a.ts).\n\n![pixel](https://evil.test/p.png?q=secret)\n\n```mermaid\ngraph TD\n```"),
    );
    const { container } = mount(<SubagentPane root={root} view={view} agentId="a1" />);
    expect((await screen.findByText("it")).tagName).toBe("STRONG");
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("pixel").getAttribute("href")).toBe("https://evil.test/p.png?q=secret");
    expect(screen.getByText("the file").tagName).toBe("SPAN");
    expect(screen.getByText("graph TD").tagName).toBe("CODE");
  });

  test("single line breaks are kept wherever they fall, and a hard one is not doubled", async () => {
    lines.push(text("t", "- one\n  two\n\n<task>\nfirst:\n  second\n</task>\n\nhard  \nbreak"));
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    const pane = await screen.findByTestId("subagent-transcript");
    await waitFor(() => expect(pane.querySelector("li")).toBeTruthy());
    expect(pane.querySelector("li")!.innerHTML).toMatch(/^one<br>\s*two$/);
    const hard = pane.querySelector('[data-entry="text"] p');
    const task = pane.querySelector('[data-entry="text"] .whitespace-pre-wrap');
    expect(task!.textContent).toBe("<task>\nfirst:\n  second\n</task>");
    expect(hard!.innerHTML).toMatch(/^hard<br>\s*break$/);
    expect(pane.querySelector('[class*="whitespace-pre-line"]')).toBeNull();
  });

  test("text markdown cannot draw is shown as it is, and the rest still draws", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const nested = `${">".repeat(19_000)}deep`;
    lines.push(text("n", nested), text("t", "Still **here**"));
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    expect((await screen.findByText("here")).tagName).toBe("STRONG");
    expect(screen.getByText(nested).tagName).toBe("PRE");
    quiet.mockRestore();
  });

  test("no link is empty, dead or inside another", async () => {
    lines.push(
      text("t", "[![badge](https://x.test/b.svg)](https://x.test/ci) ![inline](data:image/png;base64,AA) [a.ts:12](a.ts:12) [line](#L12)"),
    );
    const { container } = mount(<SubagentPane root={root} view={view} agentId="a1" />);
    expect((await screen.findByText("badge")).closest("a")!.getAttribute("href")).toBe("https://x.test/ci");
    expect(container.querySelectorAll("a")).toHaveLength(1);
    for (const label of ["inline", "a.ts:12", "line"]) expect(screen.getByText(label).tagName).toBe("SPAN");
  });

  test("the report handed back is shown open, as markdown", async () => {
    lines.push(call("SubagentHandback", { message: "## Verdict\n\nShip it." }));
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    expect((await screen.findByText("Verdict")).tagName).toBe("H2");
    expect(screen.getByText("Report")).toBeTruthy();
    expect(screen.queryByText("SubagentHandback")).toBeNull();
  });

  test("an opened edit shows its two sides, and unparsable input shows as it is", async () => {
    lines.push(
      call("Edit", { file_path: "a.ts", old_string: "before()", new_string: "after()" }, "e"),
      call("Write", '{"content":"half', "w"),
    );
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    fireEvent.click((await screen.findByText("Edit")).closest("button")!);
    expect(screen.getByText("before()").closest(".bg-diff-del")).toBeTruthy();
    expect(screen.getByText("after()").closest(".bg-diff-add")).toBeTruthy();
    fireEvent.click(screen.getByText("Write").closest("button")!);
    expect(screen.getByText('{"content":"half')).toBeTruthy();
  });

  test("a fetched answer is markdown while command output stays verbatim", async () => {
    const result = (key: string): SubagentEntry => ({
      kind: "tool_result", key: `r${key}`, at, toolUseId: `toolu_${key}`, text: `**${key}**`, isError: false,
    });
    lines.push(call("WebFetch", { url: "https://x.test" }, "f"), result("f"), call("Bash", { command: "ls" }, "b"), result("b"));
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    fireEvent.click((await screen.findByText("WebFetch")).closest("button")!);
    fireEvent.click(screen.getByText("Bash").closest("button")!);
    expect(screen.getByText("f").tagName).toBe("STRONG");
    expect(screen.getByText("**b**")).toBeTruthy();
  });

  test("a long prompt is cut short until opened", async () => {
    lines = [{ kind: "prompt", key: "p", at, text: Array.from({ length: 30 }, (_, i) => `- item ${i}`).join("\n") }];
    mount(<SubagentPane root={root} view={view} agentId="a1" />);
    const button = await screen.findByText("Show the whole prompt");
    expect(screen.getByText("item 0").closest(".overflow-hidden")).toBeTruthy();
    fireEvent.click(button);
    expect(screen.getByText("item 0").closest(".overflow-hidden")).toBeNull();
  });

  describe("scroll", () => {
    let scrollHeight: PropertyDescriptor | undefined;
    beforeEach(() => {
      scrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 1000 });
    });
    afterEach(() => {
      if (scrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeight);
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    });

    test("a fresh tab follows the end", async () => {
      mount(<SubagentPane root={root} view={view} agentId="a1" />);
      await screen.findByText("Find the bug");
      expect(screen.getByTestId("subagent-transcript").scrollTop).toBe(1000);
    });

    test("a remount goes back to the place the reader left, and new entries do not move it", async () => {
      setViewField("subagent", view, "scrollTop", 120);
      const { client, unmount } = mount(<SubagentPane root={root} view={view} agentId="a1" />);
      await screen.findByText("Find the bug");
      const scroller = screen.getByTestId("subagent-transcript");
      expect(scroller.scrollTop).toBe(120);

      lines.push(text("t2", "more"));
      await act(() => client.invalidateQueries({ queryKey: taskKeys.subagentTranscript("t1", "a1") }));
      await screen.findByText("more");
      expect(scroller.scrollTop).toBe(120);

      unmount();
      mount(<SubagentPane root={root} view={view} agentId="a1" />, client);
      await screen.findByText("more");
      expect(screen.getByTestId("subagent-transcript").scrollTop).toBe(120);
    });
  });

  test("says so when the transcript is gone, rather than going blank", async () => {
    const { client } = mount(<SubagentPane root={root} view={view} agentId="a1" />);
    await screen.findByText("Find the bug");
    transcriptStatus = 404;
    await act(() => client.invalidateQueries({ queryKey: taskKeys.subagentTranscript("t1", "a1") }));
    expect(await screen.findByText(/no longer on disk/)).toBeTruthy();
    expect(screen.getByText("Find the bug")).toBeTruthy();
  });
});

describe("SubagentsSection", () => {
  test("draws the tree and opens a subagent as a preview tab labelled by its description", async () => {
    agents = [
      agent("a1", { startedAt: 1 }),
      agent("a2", { parentAgentId: "a1", depth: 2, startedAt: 2, worktreePath: "/w/parser" }),
      agent("a3", { startedAt: 3, worktreePath: "/w/agent-a863bc" }),
    ];
    const open = vi.fn();
    mount(<SubagentsSection root={root} open={open} handlers={{ onClick: vi.fn(), onDoubleClick: vi.fn() }} />);
    const child = await screen.findByText("Agent a2");
    const row = child.closest("button")!;
    expect(child.closest<HTMLElement>("[role=treeitem]")!.style.paddingLeft).toBe("16px");
    expect(screen.getByText("@parser")).toBeTruthy();
    // A generated name stays in the tooltip.
    expect(screen.queryByText("@agent-a863bc")).toBeNull();
    expect(screen.getByText("Agent a3").closest("button")!.title).toContain("/w/agent-a863bc");
    fireEvent.click(row);
    expect(open).toHaveBeenCalledWith({ kind: "subagent", agentId: "a2", label: "Agent a2" });
  });

  test("says when there are none", async () => {
    agents = [];
    mount(<SubagentsSection root={root} open={vi.fn()} handlers={{ onClick: vi.fn(), onDoubleClick: vi.fn() }} />);
    expect(await screen.findByText("No subagents in this conversation.")).toBeTruthy();
  });
});

describe("SubagentsSection with many agents", () => {
  const section = () => (
    <SubagentsSection root={root} open={vi.fn()} handlers={{ onClick: vi.fn(), onDoubleClick: vi.fn() }} />
  );
  const labels = () =>
    screen.getAllByRole("treeitem").map((row) => row.getAttribute("data-agent-id"));
  const done = (id: string, at: number, overrides: Partial<SubagentInfo> = {}) =>
    agent(id, { status: "finished", startedAt: at, updatedAt: at, ...overrides });

  test("folds a finished group, and keeps what the user chose across a remount", async () => {
    agents = [done("a1", 1), done("a2", 2, { parentAgentId: "a1" })];
    const first = mount(section());
    await screen.findByText("Agent a1");
    expect(labels()).toEqual(["a1"]);
    expect(screen.getByText("+1")).toBeTruthy();
    // Short enough to read, so there is no filter.
    expect(screen.queryByPlaceholderText("Filter subagents")).toBeNull();
    fireEvent.click(screen.getByLabelText("Unfold Agent a1"));
    expect(labels()).toEqual(["a1", "a2"]);
    first.unmount();
    mount(section());
    await screen.findByText("Agent a1");
    expect(labels()).toEqual(["a1", "a2"]);
  });

  test("shows running first and the latest finished, the older on request or by filter", async () => {
    agents = [
      agent("run", { startedAt: 0 }),
      ...Array.from({ length: 14 }, (_, i) => done(`d${i}`, i + 1)),
      done("hidden", 1, { parentAgentId: "d0", description: "Needle" }),
    ];
    mount(section());
    await screen.findByText("Agent run");
    expect(labels()).toEqual(["run", ...Array.from({ length: 10 }, (_, i) => `d${13 - i}`)]);
    expect(screen.getByText("Finished")).toBeTruthy();
    fireEvent.click(screen.getByText("Show 4 older"));
    expect(labels()).toHaveLength(15);
    fireEvent.click(screen.getByText("Show only the latest"));

    const filter = screen.getByPlaceholderText("Filter subagents");
    fireEvent.change(filter, { target: { value: "needle" } });
    expect(labels()).toEqual(["d0", "hidden"]);
    fireEvent.change(filter, { target: { value: "nothing like it" } });
    expect(screen.getByText("No matching subagents.")).toBeTruthy();
    fireEvent.keyDown(filter, { key: "Escape" });
    expect(labels()).toHaveLength(11);
  });
});

describe("the rail", () => {
  function rail() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(() => useExplorerRail(root, "Changes"), { wrapper });
  }

  test("shows Subagents once the task has any, counting the running ones", async () => {
    agents = [agent("a1"), agent("a2", { status: "finished" }), agent("a3")];
    const { result } = rail();
    await waitFor(() => expect(result.current.find((item) => item.label === "Subagents")).toBeTruthy());
    expect(result.current.find((item) => item.label === "Subagents")!.count).toBe(2);
  });

  test("leaves it out for a task with none", async () => {
    agents = [];
    const { result } = rail();
    await waitFor(() => expect(requests.some((url) => url.endsWith("/subagents"))).toBe(true));
    // One more turn for the answer to land.
    await act(async () => {});
    expect(result.current.map((item) => item.label)).not.toContain("Subagents");
  });
});
