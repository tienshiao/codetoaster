import { test, expect, vi, beforeEach, afterEach } from "vitest";
import type { ReactNode } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProjectInfo, TaskInfo } from "@/lib/xtmux/types";
import type { MachineProject, MachineTask, PeerState } from "./TaskContext";
import { resetSidebarState } from "./sidebar-store";
import { openSelect, selectValue } from "../../test/v2-select";

/**
 * The sidebar with more than one machine (TASK-159.4): every row and project
 * header says which machine it is on, a peer that has gone quiet is shown as
 * offline rather than dropped, and two daemons' `general` projects are two
 * groups. With no peers, none of it appears.
 */

function task(id: string, over: Partial<MachineTask> = {}): MachineTask {
  return {
    id,
    projectId: "general",
    ptyId: `${id}-pty`,
    shellPtyIds: [],
    title: id,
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
  } satisfies TaskInfo;
}

function project(id: string, machine?: string): MachineProject {
  return {
    id,
    name: id === "general" ? "General" : id,
    initialPath: "",
    taskIds: [],
    defaultModel: null,
    defaultProfile: null,
    defaultPermissionMode: null,
    defaultBaseRef: null,
    setupCommand: null,
    worktreeCopy: null,
    worktreeDefault: false,
    ...(machine ? { machine } : {}),
  } satisfies ProjectInfo;
}

const stubs = vi.hoisted(() => ({
  tasks: [] as MachineTask[],
  projects: [] as MachineProject[],
  peers: [] as PeerState[],
  unclaimed: [] as { path: string; branch: string | null; machine?: string }[],
  deleteProject: vi.fn(),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  onNewTask: vi.fn(),
}));

vi.mock("@/frontend/TaskContext", () => ({
  useTasks: () => ({
    tasks: stubs.tasks,
    archivedTasks: [],
    projects: stubs.projects,
    unclaimed: stubs.unclaimed,
    renameTask: vi.fn(),
    loadArchivedTasks: vi.fn(async () => {}),
    archivePreview: vi.fn(),
    archiveTask: vi.fn(),
    deleteTaskForGood: vi.fn(),
    unarchivePreview: vi.fn(),
    unarchiveTask: vi.fn(),
    deleteUnclaimedWorktree: vi.fn(),
    createProject: stubs.createProject,
    updateProject: stubs.updateProject,
    deleteProject: stubs.deleteProject,
    self: "laptop",
    peers: stubs.peers,
  }),
  taskStateOf: () => "idle",
}));

const { useTaskSidebar } = await import("./components/TaskSidebar");
type SidebarProps = Required<import("./components/TaskSidebar").TaskSidebarProps>;

function mount(): SidebarProps {
  const view = renderHook(() =>
    useTaskSidebar({ selectedTaskId: null, onSelectTask: vi.fn(), onNewTask: stubs.onNewTask }),
  );
  return view.result.current as SidebarProps;
}

/** Every machine answers the dialogs' reads: no agents, an empty folder. */
const fetchStub = vi.fn(async (url: string) =>
  Response.json(
    String(url).includes("/profiles") ? [] : { parent: "/", directories: [], home: "/home/u" },
  ),
);

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  resetSidebarState();
  localStorage.clear();
  fetchStub.mockClear();
  vi.stubGlobal("fetch", fetchStub);
  stubs.deleteProject.mockReset();
  stubs.createProject.mockReset();
  stubs.updateProject.mockReset();
  stubs.onNewTask.mockReset();
  stubs.tasks = [task("a"), task("b", { machine: "box", rankAt: -1 })];
  stubs.projects = [project("general"), project("general", "box")];
  stubs.peers = [{ name: "box", online: true, settled: true }];
  stubs.unclaimed = [];
});

test("with no peers there is no machine anywhere in the list", () => {
  stubs.tasks = [task("a")];
  stubs.projects = [project("general")];
  stubs.peers = [];
  const state = mount();

  expect(state.tasks.every((row) => !("machine" in row) && !("offline" in row))).toBe(true);
  expect(state.groups.map((g) => g.id)).toEqual(["general"]);
  expect(state.groups.every((g) => !("machine" in g))).toBe(true);
});

test("every row and header is labelled with its machine, this one's included", () => {
  const state = mount();

  expect(state.tasks.map((row) => [row.id, row.machine, row.offline])).toEqual([
    ["a", "laptop", false],
    ["b", "box", false],
  ]);
  // Two Generals, kept apart: ours under its own id, the peer's re-keyed.
  expect(state.groups.map((g) => [g.id, g.name, g.machine])).toEqual([
    ["general", "General", "laptop"],
    ["general@box", "General", "box"],
  ]);
  expect(state.groups.map((g) => g.tasks?.map((t) => t.id))).toEqual([["a"], ["b"]]);
});

test("an offline peer's rows and header stay, marked", () => {
  stubs.peers = [{ name: "box", online: false, settled: true }];
  const state = mount();

  expect(state.tasks.find((row) => row.id === "b")).toMatchObject({ offline: true });
  expect(state.tasks.find((row) => row.id === "a")).toMatchObject({ offline: false });
  expect(state.groups.find((g) => g.id === "general@box")).toMatchObject({ offline: true });
});

// ── this machine only (TASK-166) ────────────────────────────────────────────

test("with no peers there is no this-machine toggle", () => {
  stubs.tasks = [task("a")];
  stubs.projects = [project("general")];
  stubs.peers = [];
  const state = mount();

  expect(state.onToggleLocalOnly).toBeUndefined();
  expect(state.localOnly).toBeUndefined();
});

test("the this-machine toggle narrows rows, groups and checkouts to this machine, and back", () => {
  // An empty peer project too: it would otherwise get a header of its own.
  stubs.projects = [project("general"), project("general", "box"), project("p3", "box")];
  stubs.unclaimed = [
    { path: "/here/wt", branch: "x" },
    { path: "/there/wt", branch: "y", machine: "box" },
  ];
  const view = renderHook(() =>
    useTaskSidebar({ selectedTaskId: null, onSelectTask: vi.fn(), onNewTask: stubs.onNewTask }),
  );
  const state = () => view.result.current as SidebarProps;

  expect(state().localOnly).toBe(false);
  expect(state().tasks.map((row) => row.id)).toEqual(["a", "b"]);

  act(() => state().onToggleLocalOnly());
  expect(state().localOnly).toBe(true);
  expect(state().tasks.map((row) => row.id)).toEqual(["a"]);
  expect(state().groups.map((g) => g.id)).toEqual(["general"]);
  expect(state().unclaimed.map((w) => w.path)).toEqual(["/here/wt"]);

  act(() => state().onToggleLocalOnly());
  expect(state().localOnly).toBe(false);
  expect(state().tasks.map((row) => row.id)).toEqual(["a", "b"]);
  expect(state().groups.map((g) => g.id)).toEqual(["general", "general@box", "p3@box"]);
  expect(state().unclaimed).toHaveLength(2);
});

test("a stored this-machine setting filters nothing once there are no peers", () => {
  // `beforeEach` has dropped the hydrated copy, so the hook reads this.
  localStorage.setItem("codetoaster:sidebar", JSON.stringify({ localOnly: true }));
  stubs.peers = [];
  // A task stamped with a machine no longer listed as a peer still draws.
  stubs.tasks = [task("a"), task("b", { machine: "box", rankAt: -1 })];
  const state = mount();

  expect(state.tasks.map((row) => row.id)).toEqual(["a", "b"]);
});

/** The project dialogs fetch the chosen machine's agents and directories, so
 * the actions render under a query client with `fetch` answering both. */
function renderActions(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function asked(): string[] {
  return (fetchStub.mock.calls as unknown as [string][]).map(([url]) => String(url));
}

test("a peer's project is started in, configured and deleted on its own machine", async () => {
  stubs.projects = [project("general"), project("p2", "box")];
  stubs.tasks = [task("b", { machine: "box", projectId: "p2" })];
  const state = mount();
  const peerGroup = state.groups.find((g) => g.id === "p2@box")!;
  renderActions(<>{peerGroup.actions}</>);

  // New task names the project by its key, so the composer finds box's p2
  // and not some other machine's project of the same id.
  act(() => screen.getByRole("button", { name: "New task in p2" }).click());
  expect(stubs.onNewTask).toHaveBeenCalledWith({ projectId: "p2@box" });

  // Settings open on box: its agents are the ones offered, and the dialog
  // says where the project is without offering to move it.
  act(() => screen.getByRole("button", { name: "p2 settings" }).click());
  await waitFor(() => expect(asked()).toContain("/api/m/box/profiles"));
  expect(asked()).not.toContain("/api/profiles");
  expect(selectValue("Machine")).toBe("box");
  expect(screen.getByRole("combobox", { name: "Machine" }).hasAttribute("disabled")).toBe(true);
  act(() => screen.getByRole("button", { name: "Save" }).click());
  expect(stubs.updateProject).toHaveBeenCalledTimes(1);
  expect(stubs.updateProject.mock.calls[0]![0]).toBe("p2");
  expect(stubs.updateProject.mock.calls[0]![4]).toBe("box");

  act(() => screen.getByRole("button", { name: "Delete p2" }).click());
  act(() => screen.getByRole("button", { name: "Delete" }).click());
  expect(stubs.deleteProject).toHaveBeenCalledWith("p2", "box");
});

test("a project on a peer that is not answering offers only a delete", () => {
  stubs.peers = [{ name: "box", online: false, settled: true }];
  stubs.projects = [project("general"), project("p2", "box")];
  stubs.tasks = [task("b", { machine: "box", projectId: "p2" })];
  const state = mount();
  renderActions(<>{state.groups.find((g) => g.id === "p2@box")!.actions}</>);

  expect(screen.queryByRole("button", { name: "New task in p2" })).toBeNull();
  expect(screen.queryByRole("button", { name: "p2 settings" })).toBeNull();
  expect(screen.getByRole("button", { name: "Delete p2" })).toBeTruthy();
});

test("a new project can be made on a peer, whose disk is the one browsed", async () => {
  stubs.peers = [
    { name: "box", online: true, settled: true },
    { name: "studio", online: false, settled: true },
  ];
  const state = mount();
  renderActions(<>{state.headerActions}</>);
  act(() => screen.getByRole("button", { name: "New project" }).click());

  // This machine first, by its name; a peer that is not answering is listed
  // but cannot be chosen.
  expect(selectValue("Machine")).toBe("laptop");
  openSelect("Machine");
  expect(screen.getByRole("option", { name: "studio · offline" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fireEvent.click(screen.getByRole("option", { name: "box" }));
  expect(selectValue("Machine")).toBe("box");
  await waitFor(() => expect(asked()).toContain("/api/m/box/profiles"));

  // Browsing lists box's folders, not this machine's.
  act(() => screen.getByRole("button", { name: "Browse" }).click());
  await waitFor(() =>
    expect(asked()).toContain("/api/m/box/directories?path=%2F&all=1"),
  );
  expect(asked().some((url) => url.startsWith("/api/directories"))).toBe(false);
  act(() => screen.getByRole("button", { name: "Cancel" }).click());

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Site" } });
  act(() => screen.getByRole("button", { name: "Create" }).click());
  expect(stubs.createProject).toHaveBeenCalledTimes(1);
  expect(stubs.createProject.mock.calls[0]!.slice(0, 2)).toEqual(["Site", ""]);
  expect(stubs.createProject.mock.calls[0]![3]).toBe("box");
});

test("with no peers the project dialog asks nothing about machines", () => {
  stubs.tasks = [task("a")];
  stubs.projects = [project("general")];
  stubs.peers = [];
  const state = mount();
  renderActions(<>{state.headerActions}</>);
  act(() => screen.getByRole("button", { name: "New project" }).click());

  expect(screen.queryByRole("combobox", { name: "Machine" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Site" } });
  act(() => screen.getByRole("button", { name: "Create" }).click());
  expect(stubs.createProject.mock.calls[0]![3]).toBeUndefined();
  expect(asked().every((url) => !url.startsWith("/api/m/"))).toBe(true);
});
