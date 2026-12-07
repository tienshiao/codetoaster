import { test, expect, vi, beforeEach } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import type { ProjectInfo, TaskInfo } from "@/lib/xtmux/types";
import type { MachineProject, MachineTask, PeerState } from "./TaskContext";
import { resetSidebarState } from "./sidebar-store";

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
  deleteProject: vi.fn(),
}));

vi.mock("@/frontend/TaskContext", () => ({
  useTasks: () => ({
    tasks: stubs.tasks,
    archivedTasks: [],
    projects: stubs.projects,
    unclaimed: [],
    renameTask: vi.fn(),
    loadArchivedTasks: vi.fn(async () => {}),
    archivePreview: vi.fn(),
    archiveTask: vi.fn(),
    deleteTaskForGood: vi.fn(),
    unarchivePreview: vi.fn(),
    unarchiveTask: vi.fn(),
    deleteUnclaimedWorktree: vi.fn(),
    createProject: vi.fn(),
    updateProject: vi.fn(),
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
    useTaskSidebar({ selectedTaskId: null, onSelectTask: vi.fn(), onNewTask: vi.fn() }),
  );
  return view.result.current as SidebarProps;
}

beforeEach(() => {
  resetSidebarState();
  localStorage.clear();
  stubs.deleteProject.mockReset();
  stubs.tasks = [task("a"), task("b", { machine: "box", rankAt: -1 })];
  stubs.projects = [project("general"), project("general", "box")];
  stubs.peers = [{ name: "box", online: true, settled: true }];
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

test("a peer's project offers only a delete, sent to its machine", () => {
  stubs.projects = [project("general"), project("p2", "box")];
  stubs.tasks = [task("b", { machine: "box", projectId: "p2" })];
  const state = mount();
  const peerGroup = state.groups.find((g) => g.id === "p2@box")!;
  render(<>{peerGroup.actions}</>);

  // The settings dialog browses this machine's disk and the composer starts
  // tasks here, so neither is offered for a peer's project yet.
  expect(screen.queryByRole("button", { name: "New task in p2" })).toBeNull();
  expect(screen.queryByRole("button", { name: "p2 settings" })).toBeNull();

  act(() => screen.getByRole("button", { name: "Delete p2" }).click());
  act(() => screen.getByRole("button", { name: "Delete" }).click());
  expect(stubs.deleteProject).toHaveBeenCalledWith("p2", "box");
});
