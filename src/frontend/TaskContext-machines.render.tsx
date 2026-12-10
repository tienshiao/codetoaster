import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import type { ClientMessage, ProjectInfo, ServerMessage, TaskInfo } from "../lib/xtmux/types";
import type { SocketSubscriber } from "./pty-router";

/**
 * The task store with a peer (TASK-159.4): one subscriber per machine, each
 * frame applied to its own machine's slice, and the UI reading them merged.
 *
 * The hub is two hand-driven sockets — this machine's and `box`'s — so a test
 * can deliver a frame as one machine, drop one machine, and see where the
 * store's own sends went.
 */

type Fake = {
  isConnected: boolean;
  sent: ClientMessage[];
  subscriber: SocketSubscriber | null;
  send: (message: ClientMessage) => void;
  subscribe: (subscriber: SocketSubscriber) => () => void;
};

const stubs = vi.hoisted(() => {
  const fake = (): Fake => {
    const f: Fake = {
      isConnected: true,
      sent: [],
      subscriber: null,
      send: (message) => f.sent.push(message),
      subscribe: (subscriber) => {
        f.subscriber = subscriber;
        return () => {
          if (f.subscriber === subscriber) f.subscriber = null;
        };
      },
    };
    return f;
  };
  const local = fake();
  const box = fake();
  const keys = [undefined, "box"];
  return {
    local,
    box,
    hub: {
      machines: { self: "laptop", peers: ["box"] } as { self: string; peers: string[] } | null,
      keys,
      get: (machine: string | undefined) => (machine === "box" ? box : local),
    },
    retainLayouts: vi.fn(),
    playNotificationSound: vi.fn(),
  };
});

vi.mock("./PtyContext", () => ({ usePtyHub: () => stubs.hub }));
vi.mock("./hooks/use-notification-sound", () => ({
  playNotificationSound: stubs.playNotificationSound,
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("./layout-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./layout-store")>()),
  retainLayouts: stubs.retainLayouts,
}));

const { TaskProvider, useTasks } = await import("./TaskContext");
const { systemLoad, systemLoadOf } = await import("./system-load-store");
const { rootApi, taskRoot } = await import("./repo-root");
const { queryClient } = await import("./query-client");

function task(id: string, over: Partial<TaskInfo> = {}): TaskInfo {
  return {
    id,
    projectId: "general",
    ptyId: `${id}-pty`,
    shellPtyIds: [],
    title: `${id} · main`,
    titleSource: "derived",
    terminalTitle: "",
    agentState: "idle",
    profile: "claude",
    hooks: true,
    restarted: false,
    lifecycle: "live",
    cwd: "/repo",
    worktreePath: null,
    worktreeCwd: null,
    branch: null,
    lastMessage: null,
    clientCount: 0,
    size: { cols: 80, rows: 24 },
    createdAt: 0,
    lastActiveAt: 0,
    rankAt: 0,
    exited: false,
    hasNotification: false,
    worktreeState: "none",
    wipPending: false,
    worktree: null,
    ...over,
  };
}

const deliver = (fake: Fake, message: ServerMessage) =>
  act(() => fake.subscriber?.onMessage?.(message));

let store: ReturnType<typeof useTasks>;
function Capture() {
  store = useTasks();
  return null;
}

function mount() {
  render(
    <TaskProvider>
      <Capture />
    </TaskProvider>,
  );
}

beforeEach(() => {
  for (const fake of [stubs.local, stubs.box]) {
    fake.sent = [];
    fake.subscriber = null;
    fake.isConnected = true;
  }
  stubs.retainLayouts.mockReset();
  stubs.playNotificationSound.mockReset();
  vi.spyOn(document, "hasFocus").mockImplementation(() => true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("each machine is asked for its list on its own socket", () => {
  mount();
  expect(stubs.local.sent).toEqual([{ type: "list" }]);
  expect(stubs.box.sent).toEqual([{ type: "list" }]);
});

// A peer reads as connected only once its snapshot lands, so a provider that
// mounts over a peer socket already open — and never sees its `onConnect` —
// has to ask on subscribing, or the snapshot that would mark it never comes.
test("a peer not yet marked connected is asked on subscribe, and once only", () => {
  stubs.box.isConnected = false;
  mount();
  expect(stubs.box.sent).toEqual([{ type: "list" }]);

  deliver(stubs.box, { type: "tasks", list: [task("b")], projects: [] });
  stubs.box.isConnected = true;
  // A re-render that now reads it connected does not ask a second time.
  deliver(stubs.local, { type: "tasks", list: [task("a")], projects: [] });
  expect(stubs.box.sent).toEqual([{ type: "list" }]);
});

test("both machines' tasks are listed, a peer's stamped, by recency across both", () => {
  mount();
  deliver(stubs.local, { type: "tasks", list: [task("a", { rankAt: 3 })], projects: [], home: "/Users/me" });
  deliver(stubs.box, { type: "tasks", list: [task("b", { rankAt: 5 })], projects: [], home: "/home/me" });

  expect(store.tasks.map((t) => [t.id, t.machine])).toEqual([
    ["b", "box"],
    ["a", undefined],
  ]);
  expect(store.peers).toEqual([{ name: "box", online: true, settled: true }]);
  expect(store.self).toBe("laptop");
  expect(store.home).toBe("/Users/me");
  expect(store.homeOf("box")).toBe("/home/me");
  // And the peer's routes are the hub's proxy from here on.
  expect(rootApi(taskRoot("b"))).toBe("/api/m/box/tasks/b");
  expect(rootApi(taskRoot("a"))).toBe("/api/tasks/a");
});

test("a delta from one machine leaves the other's rows alone", () => {
  mount();
  deliver(stubs.local, { type: "tasks", list: [task("a")], projects: [] });
  deliver(stubs.box, { type: "tasks", list: [task("b")], projects: [] });
  const localRow = store.tasks.find((t) => t.id === "a");

  deliver(stubs.box, { type: "task", task: task("b", { agentState: "busy" }) });

  expect(store.tasks.find((t) => t.id === "b")!.agentState).toBe("busy");
  expect(store.tasks.find((t) => t.id === "a")).toBe(localRow);
});

test("a peer dropping keeps its rows, marked offline, until a fresh list replaces them", () => {
  mount();
  deliver(stubs.local, { type: "tasks", list: [task("a")], projects: [] });
  deliver(stubs.box, { type: "tasks", list: [task("b"), task("c")], projects: [] });

  act(() => stubs.box.subscriber?.onDisconnect?.());
  expect(store.tasks.map((t) => t.id).sort()).toEqual(["a", "b", "c"]);
  expect(store.peers).toEqual([{ name: "box", online: false, settled: true }]);
  // This machine is untouched by it.
  expect(store.loaded).toBe(true);

  act(() => stubs.box.subscriber?.onConnect?.());
  expect(stubs.box.sent.at(-1)).toEqual({ type: "list" });
  deliver(stubs.box, { type: "tasks", list: [task("c")], projects: [] });
  expect(store.tasks.map((t) => t.id).sort()).toEqual(["a", "c"]);
  expect(store.peers[0]!.online).toBe(true);
});

test("a notification from a peer is acknowledged on the peer's socket", () => {
  mount();
  deliver(stubs.box, { type: "tasks", list: [task("b")], projects: [] });
  act(() => store.setViewedTask("b"));
  stubs.box.sent = [];
  stubs.local.sent = [];

  deliver(stubs.box, { type: "notification", taskId: "b", title: "t", body: "b" });

  expect(stubs.box.sent).toEqual([{ type: "acknowledge", taskId: "b" }]);
  expect(stubs.local.sent).toEqual([]);
});

test("a peer's load frames go to its own store, never this machine's", () => {
  const append = vi.spyOn(systemLoad, "append");
  const boxAppend = vi.spyOn(systemLoadOf("box"), "append");
  const boxReset = vi.spyOn(systemLoadOf("box"), "reset");
  const localReset = vi.spyOn(systemLoad, "reset");
  mount();
  const sample = {
    at: 1,
    cpu: 0.5,
    load: [1, 1, 1] as [number, number, number],
    cores: 4,
    memory: { total: 1, used: 1, pressure: null, swap: null, breakdown: null },
    disk: [],
  };
  deliver(stubs.box, { type: "load", sample } as ServerMessage);
  expect(append).not.toHaveBeenCalled();
  expect(boxAppend).toHaveBeenCalledTimes(1);
  deliver(stubs.local, { type: "load", sample } as ServerMessage);
  expect(append).toHaveBeenCalledTimes(1);
  expect(boxAppend).toHaveBeenCalledTimes(1);

  // The peer dropping empties its meter, not this machine's.
  act(() => stubs.box.subscriber?.onDisconnect?.());
  expect(boxReset).toHaveBeenCalledTimes(1);
  expect(localReset).not.toHaveBeenCalled();
});

test("a task nobody knows is pending until the peer answers or fails", () => {
  mount();
  deliver(stubs.local, { type: "tasks", list: [task("a")], projects: [] });
  expect(store.taskPending("b")).toBe(true);
  expect(store.taskPending("a")).toBe(false);

  // Known unreachable: a link to one of its tasks has nothing to wait for.
  act(() => stubs.box.subscriber?.onDisconnect?.());
  expect(store.taskPending("b")).toBe(false);
});

test("stored layouts are not swept until every machine has given its list", () => {
  mount();
  deliver(stubs.local, { type: "tasks", list: [task("a")], projects: [] });
  // The peer has not answered: its tasks' layouts would be swept as strangers.
  expect(stubs.retainLayouts).not.toHaveBeenCalled();

  deliver(stubs.box, { type: "tasks", list: [task("b")], projects: [] });
  expect(stubs.retainLayouts).toHaveBeenCalled();
  const kept = stubs.retainLayouts.mock.calls.at(-1)![0] as Set<string>;
  expect(kept.has("a") && kept.has("b")).toBe(true);
});

function project(id: string): ProjectInfo {
  return {
    id,
    name: id,
    initialPath: "",
    taskIds: [],
    defaultModel: null,
    defaultProfile: null,
    defaultPermissionMode: null,
    defaultBaseRef: null,
    setupCommand: null,
    worktreeCopy: null,
    worktreeDefault: false,
  };
}

test("a task is created on the machine named, with the project's bare id", async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(task("new")), { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  mount();
  // Both machines have a `general`: the id cannot say which, the caller does.
  deliver(stubs.local, { type: "tasks", list: [], projects: [project("general")] });
  deliver(stubs.box, { type: "tasks", list: [], projects: [project("general")] });

  await act(async () => {
    await store.createTask({ machine: "box", projectId: "general", prompt: "hi" });
  });
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/m/box/tasks");
  // The machine picks the URL and stays off the wire.
  expect(JSON.parse(init.body as string)).toEqual({ projectId: "general", prompt: "hi" });
  // Seeded into box's slice, stamped as box's.
  expect(store.tasks.find((t) => t.id === "new")?.machine).toBe("box");

  await act(async () => {
    await store.createTask({ projectId: "general" });
  });
  expect((fetch.mock.calls[1] as unknown as [string])[0]).toBe("/api/tasks");
});

test("projects are created and edited on the machine named", () => {
  mount();
  for (const fake of [stubs.local, stubs.box]) fake.sent = [];

  let id = "";
  act(() => {
    id = store.createProject("Site", "~/site", { defaultModel: "" }, "box");
  });
  expect(stubs.local.sent).toEqual([]);
  expect(stubs.box.sent).toEqual([
    { type: "createProject", id, name: "Site", initialPath: "~/site", settings: { defaultModel: "" } },
  ]);

  stubs.box.sent = [];
  act(() => store.updateProject("general", "General", "", { setupCommand: "" }, "box"));
  expect(stubs.local.sent).toEqual([]);
  expect(stubs.box.sent).toEqual([
    { type: "updateProject", id: "general", name: "General", initialPath: "", settings: { setupCommand: "" } },
  ]);

  // Without a machine, this one's socket, as it always was.
  stubs.box.sent = [];
  act(() => {
    store.createProject("Here", "", undefined);
    store.updateProject("general", "General", "");
  });
  expect(stubs.local.sent.map((m) => m.type)).toEqual(["createProject", "updateProject"]);
  expect(stubs.box.sent).toEqual([]);
});

test("a project message for a peer that is not connected is said, not dropped unseen", async () => {
  const { toast } = await import("sonner");
  vi.mocked(toast.error).mockClear();
  mount();
  for (const fake of [stubs.local, stubs.box]) fake.sent = [];
  stubs.box.isConnected = false;
  try {
    act(() => {
      store.createProject("Site", "~/site", {}, "box");
      store.updateProject("general", "General", "", {}, "box");
      store.deleteProject("web", "box");
    });
    expect(stubs.box.sent).toEqual([]);
    expect(stubs.local.sent).toEqual([]);
    expect(vi.mocked(toast.error).mock.calls.map((c) => c[0])).toEqual([
      "Could not create Site",
      "Could not save General",
      "Could not delete the project",
    ]);
  } finally {
    stubs.box.isConnected = true;
  }
});

test("a peer project's layouts are kept apart from ours, and swept with it", () => {
  mount();
  deliver(stubs.local, { type: "tasks", list: [], projects: [project("general")] });
  deliver(stubs.box, { type: "tasks", list: [], projects: [project("general"), project("p2")] });

  const kept = stubs.retainLayouts.mock.calls.at(-1)![0] as Set<string>;
  expect([...kept].sort()).toEqual(["project:general", "project:general@box", "project:p2@box"]);
});

test("a peer task's change goes stale under its own project's root, not ours", () => {
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  mount();
  deliver(stubs.local, { type: "tasks", list: [], projects: [project("general")] });
  deliver(stubs.box, { type: "tasks", list: [task("b")], projects: [project("general")] });

  deliver(stubs.box, { type: "changed", taskId: "b", files: ["a.ts"], history: false });
  const ids = new Set(invalidate.mock.calls.map(([filters]) => (filters?.queryKey as unknown[])[1]));
  expect(ids.has("b")).toBe(true);
  expect(ids.has("project:general@box")).toBe(true);
  expect(ids.has("project:general")).toBe(false);
  invalidate.mockRestore();
});

test("a peer task's actions go to the peer through the hub", async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(task("b")), { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  mount();
  deliver(stubs.box, { type: "tasks", list: [task("b")], projects: [] });

  await act(async () => {
    await store.closeTask("b");
    await store.deleteUnclaimedWorktree("/w", "box");
  });
  expect(fetch.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
    "/api/m/box/tasks/b/close",
    "/api/m/box/worktrees/unclaimed",
  ]);

  stubs.box.sent = [];
  act(() => store.deleteProject("general", "box"));
  expect(stubs.box.sent).toEqual([{ type: "deleteProject", id: "general" }]);
});

test("the archived list is fetched from every machine online and merged", async () => {
  const fetch = vi.fn(async (url: string) =>
    new Response(
      JSON.stringify(
        url.startsWith("/api/m/box/")
          ? [task("bx", { lifecycle: "archived" })]
          : [task("ax", { lifecycle: "archived" })],
      ),
      { status: 200 },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  mount();
  deliver(stubs.local, { type: "tasks", list: [], projects: [] });
  deliver(stubs.box, { type: "tasks", list: [], projects: [] });

  await act(async () => {
    await store.loadArchivedTasks();
  });
  expect(store.archivedTasks.map((t) => [t.id, t.machine])).toEqual([
    ["ax", undefined],
    ["bx", "box"],
  ]);
  // And unarchiving the peer's goes to the peer.
  expect(rootApi(taskRoot("bx"))).toBe("/api/m/box/tasks/bx");
});

test("a peer that comes online after the archived list was asked for is asked then", async () => {
  const fetch = vi.fn(async (url: string) =>
    new Response(
      JSON.stringify(url.startsWith("/api/m/box/") ? [task("bx", { lifecycle: "archived" })] : []),
      { status: 200 },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  mount();
  deliver(stubs.local, { type: "tasks", list: [], projects: [] });
  // The sidebar's toggle was on at load: asked before the peer has answered.
  await act(async () => {
    await store.loadArchivedTasks();
  });
  expect(fetch.mock.calls.map((call) => call[0])).toEqual(["/api/tasks?lifecycle=archived"]);

  await act(async () => {
    deliver(stubs.box, { type: "tasks", list: [], projects: [] });
  });
  await vi.waitFor(() => expect(store.archivedTasks.map((t) => t.id)).toEqual(["bx"]));
  expect(fetch.mock.calls.map((call) => call[0])).toContain("/api/m/box/tasks?lifecycle=archived");
});
