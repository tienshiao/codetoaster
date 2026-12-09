import { afterEach, expect, test } from "bun:test";
import {
  apiBase,
  findProjectByKey,
  machineLabel,
  machineOfProjectKey,
  machineOfTask,
  resolveProjectKey,
  awaitingPeerProject,
  projectKey,
  setMachineIds,
  terminalUrl,
} from "./machines";
import {
  baseRootId,
  machineOfRoot,
  projectRoot,
  rootApi,
  rootGitImageUrl,
  rootId,
  taskRoot,
  worktreeRoot,
} from "./repo-root";

/**
 * Where a request for a task or project goes (TASK-159.4): this machine's
 * unprefixed routes, or the hub's proxy for a peer's. The no-peers case is the
 * one that must not move, so it is pinned first.
 */

afterEach(() => setMachineIds(new Map()));

test("this machine keeps today's paths", () => {
  expect(apiBase()).toBe("/api");
  expect(rootApi(taskRoot("t1"))).toBe("/api/tasks/t1");
  expect(rootApi(projectRoot("p1"))).toBe("/api/projects/p1");
  expect(terminalUrl(undefined, { protocol: "http:", host: "localhost:3000" })).toBe(
    "ws://localhost:3000/terminal",
  );
});

test("a peer's routes go through the hub, its name encoded", () => {
  expect(apiBase("mac mini")).toBe("/api/m/mac%20mini");
  expect(terminalUrl("mac mini", { protocol: "https:", host: "hub:8443" })).toBe(
    "wss://hub:8443/terminal?machine=mac%20mini",
  );
});

test("a root follows its task or project to the machine that holds it", () => {
  setMachineIds(new Map([["t2", "box"]]));

  expect(rootApi(taskRoot("t1"))).toBe("/api/tasks/t1");
  expect(rootApi(taskRoot("t2"))).toBe("/api/m/box/tasks/t2");
  // A project names its machine itself, and the path its bare id.
  expect(rootApi(projectRoot("p2", "box"))).toBe("/api/m/box/projects/p2");
  expect(rootApi(projectRoot("general", "box"))).toBe("/api/m/box/projects/general");
  expect(rootApi(projectRoot("general"))).toBe("/api/projects/general");
  // A worktree root goes where its base does: the token is the peer's to read.
  expect(rootApi(worktreeRoot(taskRoot("t2"), "/w/sub"))).toMatch(/^\/api\/m\/box\/worktrees\//);
  expect(rootApi(worktreeRoot(taskRoot("t1"), "/w/sub"))).toMatch(/^\/api\/worktrees\//);
  expect(rootApi(worktreeRoot(projectRoot("general", "box"), "/w/sub"))).toMatch(
    /^\/api\/m\/box\/worktrees\//,
  );
  // And every URL built on a root with it.
  expect(rootGitImageUrl(taskRoot("t2"), "HEAD", "a.png")).toBe(
    "/api/m/box/tasks/t2/image/git?ref=HEAD&file=a.png",
  );
  expect(machineOfRoot(taskRoot("t2"))).toBe("box");
  expect(machineOfRoot(projectRoot("general", "box"))).toBe("box");
  expect(machineOfRoot(projectRoot("general"))).toBeUndefined();
});

test("a peer's project and this machine's with the same id are different roots", () => {
  const ours = rootId(projectRoot("general"));
  const theirs = rootId(projectRoot("general", "box"));
  // This machine's ids are what they were before machines, so nothing stored
  // under them moves.
  expect(ours).toBe("project:general");
  expect(projectRoot("general")).toEqual({ kind: "project", id: "general" });
  expect(theirs).toBe("project:general@box");
  expect(rootId(projectRoot("general", "studio"))).not.toBe(theirs);
  // A worktree of each keeps them apart too, and gives the right base back.
  const wtOurs = rootId(worktreeRoot(projectRoot("general"), "/w"));
  const wtTheirs = rootId(worktreeRoot(projectRoot("general", "box"), "/w"));
  expect(wtOurs).not.toBe(wtTheirs);
  expect(baseRootId(wtOurs)).toBe(ours);
  expect(baseRootId(wtTheirs)).toBe(theirs);
});

test("an id nobody has named is this machine's", () => {
  setMachineIds(new Map([["t2", "box"]]));
  expect(machineOfTask("unknown")).toBeUndefined();
});

test("a project key names its machine, and finds its project among repeats", () => {
  expect(projectKey("general", undefined)).toBe("general");
  expect(projectKey("general", "box")).toBe("general@box");
  expect(machineOfProjectKey("general")).toBeUndefined();
  expect(machineOfProjectKey("general@box")).toBe("box");

  const projects = [{ id: "general" }, { id: "general", machine: "box" }, { id: "web" }];
  expect(findProjectByKey(projects, "general")).toBe(projects[0]);
  expect(findProjectByKey(projects, "general@box")).toBe(projects[1]);
  expect(findProjectByKey(projects, "web@box")).toBeUndefined();
});

test("a machine is labelled only once there are peers", () => {
  expect(machineLabel(undefined, "laptop", false)).toBeUndefined();
  expect(machineLabel("box", "laptop", false)).toBeUndefined();
  expect(machineLabel(undefined, "laptop", true)).toBe("laptop");
  expect(machineLabel("box", "laptop", true)).toBe("box");
});

test("a stored key resolves to its project, and waits only on a peer still connecting", () => {
  const projects = [{ id: "general" }, { id: "general", machine: "box" }];
  expect(resolveProjectKey(projects, "general@box")).toBe(projects[1]);
  // Gone, or never anything: the first, which is this machine's.
  expect(resolveProjectKey(projects, "web@box")).toBe(projects[0]);
  expect(resolveProjectKey([], "general")).toBeUndefined();

  expect(awaitingPeerProject("general", [], false)).toBe(false);
  expect(awaitingPeerProject("general@box", [{ name: "box", settled: false }], true)).toBe(true);
  // The machine list itself not in yet.
  expect(awaitingPeerProject("general@box", [], false)).toBe(true);
  // In, and box is not on it: a stale key, not one to wait on.
  expect(awaitingPeerProject("general@box", [], true)).toBe(false);
  expect(awaitingPeerProject("general@box", [{ name: "box", settled: true }], true)).toBe(false);
});
