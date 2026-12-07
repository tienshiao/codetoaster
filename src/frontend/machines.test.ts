import { afterEach, expect, test } from "bun:test";
import { apiBase, machineOfProject, machineOfTask, onThisMachine, setMachineIds, terminalUrl } from "./machines";
import { projectRoot, rootApi, rootGitImageUrl, taskRoot, worktreeRoot } from "./repo-root";

/**
 * Where a request for a task or project goes (TASK-159.4): this machine's
 * unprefixed routes, or the hub's proxy for a peer's. The no-peers case is the
 * one that must not move, so it is pinned first.
 */

afterEach(() => setMachineIds(new Map(), new Map()));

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
  setMachineIds(new Map([["t2", "box"]]), new Map([["p2", "box"]]));

  expect(rootApi(taskRoot("t1"))).toBe("/api/tasks/t1");
  expect(rootApi(taskRoot("t2"))).toBe("/api/m/box/tasks/t2");
  expect(rootApi(projectRoot("p2"))).toBe("/api/m/box/projects/p2");
  // A worktree root goes where its base does: the token is the peer's to read.
  expect(rootApi(worktreeRoot(taskRoot("t2"), "/w/sub"))).toMatch(/^\/api\/m\/box\/worktrees\//);
  expect(rootApi(worktreeRoot(taskRoot("t1"), "/w/sub"))).toMatch(/^\/api\/worktrees\//);
  // And every URL built on a root with it.
  expect(rootGitImageUrl(taskRoot("t2"), "HEAD", "a.png")).toBe(
    "/api/m/box/tasks/t2/image/git?ref=HEAD&file=a.png",
  );
});

test("an id nobody has named is this machine's", () => {
  setMachineIds(new Map([["t2", "box"]]), new Map());
  expect(machineOfTask("unknown")).toBeUndefined();
  expect(machineOfProject("general")).toBeUndefined();
});

test("onThisMachine hands back the same array when every item is local", () => {
  const local: Array<{ id: string; machine?: string }> = [{ id: "a" }, { id: "b" }];
  expect(onThisMachine(local)).toBe(local);
  expect(onThisMachine([{ id: "a" }, { id: "b", machine: "box" }])).toEqual([{ id: "a" }]);
});
