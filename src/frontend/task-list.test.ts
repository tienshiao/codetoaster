import { test, expect } from "bun:test";
import {
  byRecency,
  groupByProject,
  selectTasks,
  taskMatchesFilter,
  type ListableTask,
} from "./task-list";

function task(id: string, overrides: Partial<ListableTask> = {}): ListableTask {
  return {
    id,
    projectId: "general",
    lifecycle: "live",
    lastMessage: null,
    ...overrides,
  };
}

const NO_NAMES = new Map<string, string>();

test("an empty filter keeps every row, in the order it arrived", () => {
  const tasks = [task("c"), task("a"), task("b")];
  const kept = selectTasks(tasks, { labels: NO_NAMES, projectNames: NO_NAMES });
  expect(kept.map((t) => t.id)).toEqual(["c", "a", "b"]);
});

test("the filter matches the displayed label, not the stored title", () => {
  // The whole point of matching on the projection: this task's stored title is
  // "codetoaster · v2" and nothing the user can see says so.
  const labels = new Map([["t1", "Fix the parser"]]);
  const kept = selectTasks([task("t1")], {
    labels,
    projectNames: NO_NAMES,
    filter: "parser",
  });
  expect(kept.map((t) => t.id)).toEqual(["t1"]);
});

test("the filter matches the project name and the last message too", () => {
  const tasks = [
    task("t1", { projectId: "web" }),
    task("t2", { projectId: "api", lastMessage: "Rebased onto main." }),
    task("t3", { projectId: "api" }),
  ];
  const projectNames = new Map([
    ["web", "Website"],
    ["api", "API"],
  ]);
  const options = { labels: NO_NAMES, projectNames };

  expect(selectTasks(tasks, { ...options, filter: "website" }).map((t) => t.id)).toEqual(["t1"]);
  expect(selectTasks(tasks, { ...options, filter: "rebased" }).map((t) => t.id)).toEqual(["t2"]);
});

test("the filter is case- and whitespace-insensitive", () => {
  const labels = new Map([["t1", "Fix The Parser"]]);
  const kept = selectTasks([task("t1")], {
    labels,
    projectNames: NO_NAMES,
    filter: "  PARSER ",
  });
  expect(kept).toHaveLength(1);
});

test("archived rows are hidden unless the toggle is on", () => {
  const tasks = [task("live"), task("gone", { lifecycle: "archived" })];
  const options = { labels: NO_NAMES, projectNames: NO_NAMES };

  expect(selectTasks(tasks, options).map((t) => t.id)).toEqual(["live"]);
  expect(selectTasks(tasks, { ...options, showArchived: true }).map((t) => t.id)).toEqual([
    "live",
    "gone",
  ]);
});

test("suspended rows are ordinary rows — the archived toggle does not touch them", () => {
  const tasks = [task("resting", { lifecycle: "suspended" })];
  expect(selectTasks(tasks, { labels: NO_NAMES, projectNames: NO_NAMES })).toHaveLength(1);
});

test("archived rows still have to clear the filter", () => {
  const labels = new Map([["gone", "Old experiment"]]);
  const kept = selectTasks([task("gone", { lifecycle: "archived" })], {
    labels,
    projectNames: NO_NAMES,
    showArchived: true,
    filter: "parser",
  });
  expect(kept).toHaveLength(0);
});

test("localOnly drops a peer's rows, archived ones included, and keeps this machine's", () => {
  const tasks = [
    task("here"),
    task("there", { machine: "box" }),
    task("here-gone", { lifecycle: "archived" }),
    task("there-gone", { lifecycle: "archived", machine: "box" }),
  ];
  const options = { labels: NO_NAMES, projectNames: NO_NAMES, showArchived: true };

  expect(selectTasks(tasks, options).map((t) => t.id)).toEqual([
    "here",
    "there",
    "here-gone",
    "there-gone",
  ]);
  expect(selectTasks(tasks, { ...options, localOnly: true }).map((t) => t.id)).toEqual([
    "here",
    "here-gone",
  ]);
});

test("taskMatchesFilter is total on an empty needle", () => {
  expect(taskMatchesFilter(task("t1"), "", "", "")).toBe(true);
});

test("grouping keys off projectId and orders groups by first appearance", () => {
  const tasks = [
    task("t1", { projectId: "api" }),
    task("t2", { projectId: "web" }),
    task("t3", { projectId: "api" }),
  ];
  const groups = groupByProject(
    tasks,
    new Map([
      ["web", "Website"],
      ["api", "API"],
    ]),
  );
  expect(groups.map((g) => [g.id, g.name, g.tasks.map((t) => t.id)])).toEqual([
    ["api", "API", ["t1", "t3"]],
    ["web", "Website", ["t2"]],
  ]);
});

test("a task whose project is gone still lists, headed by the raw id", () => {
  const groups = groupByProject([task("t1", { projectId: "deleted" })], NO_NAMES);
  expect(groups).toEqual([{ id: "deleted", name: "deleted", tasks: [task("t1", { projectId: "deleted" })] }]);
});

test("a project with no tasks gets a group, after the ones that have some", () => {
  const groups = groupByProject(
    [task("t1", { projectId: "api" })],
    new Map([
      ["api", "API"],
      ["fresh", "Just created"],
    ]),
    ["api", "fresh"],
  );
  expect(groups.map((g) => [g.name, g.tasks.length])).toEqual([
    ["API", 1],
    ["Just created", 0],
  ]);
});

// TASK-141: a project's place is the newer of the server's per-project rank
// (archived tasks included) and its visible tasks' own ranks.
function ranked(id: string, projectId: string, rankAt: number) {
  return { ...task(id, { projectId }), rankAt };
}

test("archiving a project's top task leaves the project where it was", () => {
  // `a-top` (rank 30) was archived: it is gone from the list, and `a`'s only
  // visible task is older than `b`'s. The server still ranks `a` at 30.
  const visible = [ranked("b1", "b", 20), ranked("a-old", "a", 10)];
  const groups = groupByProject(visible, NO_NAMES, [], new Map([["a", 30], ["b", 20]]));
  expect(groups.map((g) => g.id)).toEqual(["a", "b"]);
  // Without the server's rank it falls, which is the bug.
  expect(groupByProject(visible, NO_NAMES).map((g) => g.id)).toEqual(["b", "a"]);
});

test("a project whose every task is archived keeps its place above older ones", () => {
  const visible = [ranked("b1", "b", 20)];
  const groups = groupByProject(
    visible,
    NO_NAMES,
    ["a", "b", "fresh"],
    new Map<string, number | null>([["a", 30], ["b", 20], ["fresh", null]]),
  );
  // `a` stays first with no rows; `fresh` has never had a task and trails.
  expect(groups.map((g) => [g.id, g.tasks.length])).toEqual([["a", 0], ["b", 1], ["fresh", 0]]);
});

test("a task waking after an archive still brings its project to the top", () => {
  // The server's ranks are from the last snapshot; `b1` has since woken
  // (rank 40 by an activity frame) and must lift `b` there and then.
  const visible = [ranked("b1", "b", 40), ranked("a-old", "a", 10)];
  const groups = groupByProject(visible, NO_NAMES, [], new Map([["a", 30], ["b", 20]]));
  expect(groups.map((g) => g.id)).toEqual(["b", "a"]);
});

test("the order between snapshots matches the order a fresh snapshot gives", () => {
  const visible = [ranked("b1", "b", 40), ranked("a-old", "a", 10)];
  const between = groupByProject(visible, NO_NAMES, ["a", "b"], new Map([["a", 30], ["b", 20]]));
  // The next snapshot carries `b`'s new rank in the project ranks too.
  const fresh = groupByProject(visible, NO_NAMES, ["a", "b"], new Map([["a", 30], ["b", 40]]));
  expect(between.map((g) => g.id)).toEqual(fresh.map((g) => g.id));
});

test("grouping preserves recency order inside a group", () => {
  const tasks = [task("newest"), task("older"), task("oldest")];
  const [group] = groupByProject(tasks, NO_NAMES);
  expect(group!.tasks.map((t) => t.id)).toEqual(["newest", "older", "oldest"]);
});

/** `byRecency` — the server's order, re-applied to a list one frame disturbed. */

// The age stamp defaults to the rank so the older cases read as they did; the
// TASK-116 case below is the one that pulls them apart.
const stamped = (id: string, rankAt: number, lastActiveAt = rankAt) => ({ id, rankAt, lastActiveAt });

test("a task that just became more recent moves to the front", () => {
  // What a `task` delta or an `activity` stamp does to the list: one row's
  // stamp jumps past the others, everything else keeps its relative order.
  const sorted = byRecency([stamped("a", 30), stamped("b", 99), stamped("c", 10)]);
  expect(sorted.map((t) => t.id)).toEqual(["b", "a", "c"]);
});

test("ties keep the order they arrived in", () => {
  // Everything a fresh daemon has not touched shares a stamp, and so does
  // anything written inside the same millisecond. The stable sort is what
  // stops those rows shuffling on every delta.
  const sorted = byRecency([stamped("a", 5), stamped("b", 5), stamped("c", 5), stamped("d", 9)]);
  expect(sorted.map((t) => t.id)).toEqual(["d", "a", "b", "c"]);
});

test("an already-ordered list comes back as the same array", () => {
  // Identity, not just equality: the common delta changes a row's state and
  // not its rank, and a fresh array for that would re-render the sidebar and
  // move rows under a pointer that is mid-click.
  const tasks = [stamped("a", 30), stamped("b", 20), stamped("b2", 20), stamped("c", 10)];
  expect(byRecency(tasks)).toBe(tasks);
});

test("the rank decides the order, not the age stamp", () => {
  // TASK-116: two busy tasks whose last_active_at leapfrog each other several
  // times a minute. Their ranks tie or stand still, so neither moves — and the
  // list is the same instance, so nothing re-renders.
  const tasks = [stamped("a", 20, 100), stamped("b", 20, 500), stamped("c", 10, 900)];
  const sorted = byRecency(tasks);
  expect(sorted).toBe(tasks);
  expect(sorted.map((t) => t.id)).toEqual(["a", "b", "c"]);
});
