import { test, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "./v2/AppShell";
import {
  ArchivedRowActions,
  NewProjectButton,
  SuspendTaskDialog,
  TaskRowActions,
  UnclaimedActions,
} from "./TaskSidebar";
import type { ArchivePreview, UnarchivePreview } from "@/lib/xtmux/types";

/** The project dialog's path field asks the server for directories, so it needs
 * a client even here, where nothing types enough to make it fetch. What the
 * field then *does* is tested in `PathField.render.tsx`. */
function renderNewProject(onCreate: (name: string, path: string) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NewProjectButton onCreate={onCreate} />
    </QueryClientProvider>,
  );
}

/**
 * The sidebar's behaviours that only exist once something is mounted: what
 * the suspend confirmation says, whether a row's controls can be reached without a
 * pointer, and whether the dialogs actually commit. A rendering test, so
 * Vitest's, not `bun test`'s — see CLAUDE.md, "Testing".
 *
 * The arrangement itself is not here. Recency, the filter, the archived
 * predicate and the grouping are pure functions in `task-list.ts`, tested
 * there against inputs rather than against the DOM.
 */

/** A preview with nothing interesting in it. The counts are what individual
 * tests vary; everything else is scaffolding. */
function previewOf(over: Partial<ArchivePreview> = {}): ArchivePreview {
  return {
    status: { exists: true, dirty: 0, unpushed: 0, merged: false, pushed: false, atBase: false },
    branch: "task/fix-the-parser",
    branchWouldBeDeleted: false,
    wipRetentionDays: 30,
    ...over,
  };
}

function mountActions(preview: () => Promise<ArchivePreview | null> = async () => previewOf()) {
  const onRename = vi.fn();
  const onArchive = vi.fn();
  const onArchivePreview = vi.fn(preview);
  render(
    <TaskRowActions
      taskId="t1"
      label="Fix the parser"
      onRename={onRename}
      onArchivePreview={onArchivePreview}
      onArchive={onArchive}
    />,
  );
  return { onRename, onArchive, onArchivePreview };
}

// TASK-140: suspending lives in the command palette as Suspend now; the row
// keeps rename and archive and nothing that reads like an ending.
test("a task row offers rename and archive, and no close", () => {
  mountActions();
  screen.getByRole("button", { name: "Rename Fix the parser" });
  screen.getByRole("button", { name: "Archive Fix the parser" });
  expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
});

// The palette's Suspend now asks this for a busy task; which one asks is the
// palette's test, what it says is this one.
test("the suspend confirmation names what it does and says the task resumes", () => {
  const onConfirm = vi.fn();
  render(<SuspendTaskDialog open label="Fix the parser" onConfirm={onConfirm} onClose={vi.fn()} />);
  const dialog = screen.getByRole("dialog", { name: "Suspend this task?" });
  expect(subjectOf(dialog).textContent).toBe("Fix the parser");
  screen.getByText(/^It is still working\. .*resumes when it is opened\.$/);
  fireEvent.click(screen.getByRole("button", { name: "Suspend" }));
  expect(onConfirm).toHaveBeenCalled();
});

/**
 * TASK-148: every task-scoped confirmation names its task in the dialog's
 * subject element, apart from the prose, so the target reads at a glance. The
 * name is no longer in the sentence at all — said twice, the sentence would
 * still be where the eye goes looking for it.
 */
function subjectOf(dialog: HTMLElement): HTMLElement {
  const subject = dialog.querySelector<HTMLElement>("[data-dialog-subject]");
  expect(subject).not.toBeNull();
  return subject!;
}

test("the archive confirmation names the task apart from the sentence", async () => {
  mountActions();
  fireEvent.click(screen.getByRole("button", { name: "Archive Fix the parser" }));
  const dialog = await screen.findByRole("dialog", { name: "Archive this task?" });
  expect(subjectOf(dialog).textContent).toBe("Fix the parser");
  screen.getByText(/^It leaves the list, /);
});

test("the delete-for-good confirmation names the task apart from the sentence", () => {
  mountArchived();
  fireEvent.click(screen.getByRole("button", { name: "Delete Fix the parser" }));
  const dialog = screen.getByRole("dialog", { name: "Delete this task for good?" });
  expect(subjectOf(dialog).textContent).toBe("Fix the parser");
  screen.getByText(/^The task and the snapshot .* cannot be undone\.$/);
});

test("the unarchive confirmation names the task apart from the sentence", async () => {
  mountArchived();
  fireEvent.click(screen.getByRole("button", { name: "Unarchive Fix the parser" }));
  const dialog = screen.getByRole("dialog", { name: "Unarchive this task?" });
  expect(subjectOf(dialog).textContent).toBe("Fix the parser");
  screen.getByText("It returns to the list. What comes back:");
  await screen.findByText("Its checkout is rebuilt on codetoaster/fix-the-parser.");
});

// AC #3: a stored name can be a whole opening prompt. The element clamps it,
// and the full text stays on hover. Whether the clamp *draws* is layout, which
// Happy DOM has none of — that half is a browser check.
test("a long task name is clamped in the dialog and kept whole on hover", () => {
  const long =
    "Rewrite the parser so that a quoted path with a rename and a binary marker on the same hunk header still round-trips through the diff view without losing the old name";
  render(<SuspendTaskDialog open label={long} onConfirm={vi.fn()} onClose={vi.fn()} />);
  const subject = subjectOf(screen.getByRole("dialog", { name: "Suspend this task?" }));
  expect(subject.textContent).toBe(long);
  expect(subject.getAttribute("title")).toBe(long);
  // The clamp sits on an inner element with no vertical padding. On the padded
  // box itself, `overflow: hidden` clips at the padding edge and the top of the
  // third line showed through the bottom padding.
  expect(subject.classList.contains("line-clamp-2")).toBe(false);
  const clamped = subject.querySelector<HTMLElement>(".line-clamp-2");
  expect(clamped).not.toBeNull();
  // `anywhere`, not `break-word`: only it lowers the min-content width, so an
  // unbreakable path in the name cannot widen the panel past the viewport.
  expect(clamped!.classList.contains("wrap-anywhere")).toBe(true);
  expect(clamped!.textContent).toBe(long);
  expect([...clamped!.classList].some((c) => /^(p|py|pt|pb)-/.test(c))).toBe(false);
});

test("rename is seeded with the label on screen and trims what it sends", () => {
  const { onRename } = mountActions();
  fireEvent.click(screen.getByRole("button", { name: "Rename Fix the parser" }));

  const field = screen.getByLabelText("Title") as HTMLInputElement;
  expect(field.value).toBe("Fix the parser");

  fireEvent.change(field, { target: { value: "  Fix the lexer  " } });
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  expect(onRename).toHaveBeenCalledWith("t1", "Fix the lexer");
});

test("a rename to nothing is refused", () => {
  const { onRename } = mountActions();
  fireEvent.click(screen.getByRole("button", { name: "Rename Fix the parser" }));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  expect(onRename).not.toHaveBeenCalled();
});

test("Escape dismisses a dialog without doing what it asked", () => {
  const { onRename } = mountActions();
  fireEvent.click(screen.getByRole("button", { name: "Rename Fix the parser" }));
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onRename).not.toHaveBeenCalled();
});

/**
 * Archive (§5.6). The confirmation is the feature — the button is the easy part
 * — so what is asserted is that the dialog cannot be confirmed before it has
 * said what confirming costs, and that what it says comes from the preview.
 */
test("archive waits for the preview before it will let anything be confirmed", async () => {
  let answer: (preview: ArchivePreview) => void = () => {};
  const { onArchive } = mountActions(
    () => new Promise<ArchivePreview | null>((resolve) => (answer = resolve)),
  );
  fireEvent.click(screen.getByRole("button", { name: "Archive Fix the parser" }));

  screen.getByText("Checking what this would remove…");
  const confirm = screen.getByRole("button", { name: "Archive" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(onArchive).not.toHaveBeenCalled();

  answer(previewOf({ status: { exists: true, dirty: 3, unpushed: 2, merged: false, pushed: false, atBase: false } }));
  await screen.findByText("3 uncommitted files will be saved to a snapshot, kept for 30 days.");
  screen.getByText("The branch has 2 unpushed commits.");
  screen.getByText(
    "The branch task/fix-the-parser will be kept, since deleting it would take that work with it.",
  );

  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(onArchive).toHaveBeenCalledWith("t1");
});

test("a preview that fails says so and still lets the archive through", async () => {
  const { onArchive } = mountActions(async () => null);
  fireEvent.click(screen.getByRole("button", { name: "Archive Fix the parser" }));

  // Fail closed on the *claim*, not on the action: refusing to archive because
  // git was slow is the worse failure.
  await screen.findByText(/could not be established/);
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(onArchive).toHaveBeenCalledWith("t1");
});

test("cancelling the archive leaves the task alone", async () => {
  const { onArchive } = mountActions();
  fireEvent.click(screen.getByRole("button", { name: "Archive Fix the parser" }));
  await screen.findByRole("dialog", { name: "Archive this task?" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onArchive).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

// AC #5 (TASK-139): the confirmation says archiving can be undone, and until
// when — the sentence is `archiveSummary`'s, tested there with a fixed clock.
test("the archive confirmation says the task can be unarchived, and until when", async () => {
  mountActions();
  fireEvent.click(screen.getByRole("button", { name: "Archive Fix the parser" }));
  await screen.findByText(/^It can be unarchived at any time, and its uncommitted work comes back with it until .+\.$/);
});

function unarchivePreviewOf(over: Partial<UnarchivePreview> = {}): UnarchivePreview {
  return {
    checkout: "restore",
    snapshot: { state: "kept", expiresAt: null, stale: false },
    branch: "codetoaster/fix-the-parser",
    baseRef: "main",
    ...over,
  };
}

function mountArchived(
  preview: () => Promise<UnarchivePreview | string | null> = async () => unarchivePreviewOf(),
) {
  const onDelete = vi.fn();
  const onUnarchive = vi.fn();
  const onUnarchivePreview = vi.fn(preview);
  render(
    <ArchivedRowActions
      taskId="t1"
      label="Fix the parser"
      onDelete={onDelete}
      onUnarchivePreview={onUnarchivePreview}
      onUnarchive={onUnarchive}
    />,
  );
  return { onDelete, onUnarchive, onUnarchivePreview };
}

// AC #1 and #4: the way back asks first, and what it says comes from the
// preview — including what cannot be restored.
test("unarchive waits for the preview, says what comes back, and confirms", async () => {
  let answer: (preview: UnarchivePreview) => void = () => {};
  const { onUnarchive, onUnarchivePreview } = mountArchived(
    () => new Promise<UnarchivePreview | null>((resolve) => (answer = resolve)),
  );
  fireEvent.click(screen.getByRole("button", { name: "Unarchive Fix the parser" }));
  expect(onUnarchivePreview).toHaveBeenCalledWith("t1");

  screen.getByRole("dialog", { name: "Unarchive this task?" });
  screen.getByText("Checking what can be restored…");
  const confirm = screen.getByRole("button", { name: "Unarchive" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);

  answer(
    unarchivePreviewOf({
      checkout: "from-base",
      snapshot: { state: "expired", expiredAt: null },
    }),
  );
  await screen.findByText(
    "codetoaster/fix-the-parser is gone and nothing else holds it, so it is recreated from main. Its own commits cannot be restored.",
  );
  screen.getByText("Its uncommitted work cannot be restored: the snapshot is gone.");

  fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
  expect(onUnarchive).toHaveBeenCalledWith("t1");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a failed unarchive preview says so and still lets the unarchive through", async () => {
  const { onUnarchive } = mountArchived(async () => null);
  fireEvent.click(screen.getByRole("button", { name: "Unarchive Fix the parser" }));
  await screen.findByText(/could not be established/);
  fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
  expect(onUnarchive).toHaveBeenCalledWith("t1");
});

test("a refused unarchive preview quotes the server's reason, not a promise", async () => {
  const reason = "The branch codetoaster/fix-the-parser is gone, and its base main no longer names a commit to recreate it from";
  mountArchived(async () => reason);
  fireEvent.click(screen.getByRole("button", { name: "Unarchive Fix the parser" }));
  await screen.findByText(reason);
  screen.getByText("Unarchiving will be refused until that changes.");
  expect(screen.queryByText(/still brings back what it can/)).toBeNull();
});

test("cancelling the unarchive leaves the task archived", async () => {
  const { onUnarchive } = mountArchived();
  fireEvent.click(screen.getByRole("button", { name: "Unarchive Fix the parser" }));
  await screen.findByText("Its checkout is rebuilt on codetoaster/fix-the-parser.");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onUnarchive).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("an archived row offers unarchive and delete, and delete confirms first", () => {
  const { onDelete, onUnarchive } = mountArchived();

  // No rename and no close: there is nothing running and nothing the label is
  // used for once the row is out of the list.
  expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
    "Unarchive Fix the parser",
    "Delete Fix the parser",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Delete Fix the parser" }));
  expect(onUnarchive).not.toHaveBeenCalled();
  expect(onDelete).not.toHaveBeenCalled();

  screen.getByRole("dialog", { name: "Delete this task for good?" });
  fireEvent.click(screen.getByRole("button", { name: "Delete for good" }));
  expect(onDelete).toHaveBeenCalledWith("t1");
});

test("a row's actions are focusable, so they are not hover-only", () => {
  render(
    <AppShell
      tasks={[
        {
          id: "t1",
          title: "Fix the parser",
          actions: <button type="button">Archive Fix the parser</button>,
        },
      ]}
    />,
  );
  // A `display: none` control cannot take focus, which is why the shell hides
  // the cluster with opacity: this is the assertion that would fail if it went
  // back to `hidden`.
  const action = screen.getByRole("button", { name: "Archive Fix the parser" });
  action.focus();
  expect(document.activeElement).toBe(action);
});

/** The ancestors of `el` that carry `cls`. Walked rather than asserted on one
 * known parent, because the trap is any ancestor at all: opacity and
 * `pointer-events` each paint a whole subtree, `position: fixed` included. */
function ancestorsWith(el: HTMLElement, cls: string): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.classList.contains(cls)) found.push(node);
  }
  return found;
}

test("a row's dialog is not inside the cluster that fades with the hover", () => {
  render(
    <AppShell
      tasks={[
        {
          id: "t1",
          title: "Fix the parser",
          actions: (
            <TaskRowActions
              taskId="t1"
              label="Fix the parser"
              onRename={vi.fn()}
              onArchivePreview={async () => previewOf()}
              onArchive={vi.fn()}
            />
          ),
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Archive Fix the parser" }));

  // Left in the cluster, the dialog and its scrim drop to `opacity: 0` the
  // moment focus leaves the row — clicking the dialog's own title is enough —
  // and the invisible scrim then eats every click in the app.
  const dialog = screen.getByRole("dialog", { name: "Archive this task?" });
  expect(ancestorsWith(dialog, "opacity-0")).toHaveLength(0);
  // The same trap on the hit-target axis: `pointer-events` reaches the whole
  // subtree too, so the portal must keep the dialog outside that as well — or
  // leaving the row leaves a scrim that swallows every click without drawing
  // itself.
  expect(ancestorsWith(dialog, "pointer-events-none")).toHaveLength(0);
});

/**
 * The strips hide with `opacity-0` but, until this fix, kept their hit target
 * with it — opacity hides the paint and nothing else. On a pointer that is
 * nearly harmless: the pointer has to be on the row to miss anyway. On touch
 * the reveal never comes, so an invisible strip stays live: a tap on the right
 * end of a project header, meaning to collapse the group, hit the "new task"
 * button and opened the composer.
 *
 * The fix pairs `pointer-events-none` with the opacity, re-enabled by the same
 * variants that do the painting. Happy-DOM has neither hover nor layout, so
 * what is asserted is the pairing itself, not the moment a pointer arrives.
 */
test("a hidden strip has no hit target, and the reveal hands it back", () => {
  render(
    <AppShell
      groups={[
        {
          id: "p1",
          name: "Website",
          actions: <button type="button">New task in Website</button>,
          tasks: [
            {
              id: "t1",
              title: "Fix the parser",
              actions: <button type="button">Archive Fix the parser</button>,
            },
          ],
        },
      ]}
      grouped
    />,
  );

  const strips: [string, string, string][] = [
    [
      "Archive Fix the parser",
      "group-hover/row:pointer-events-auto",
      "group-focus-within/row:pointer-events-auto",
    ],
    [
      "New task in Website",
      "group-hover/project:pointer-events-auto",
      "group-focus-within/project:pointer-events-auto",
    ],
  ];
  for (const [button, hover, focusWithin] of strips) {
    // The nearest `opacity-0` ancestor of a button in a strip is the strip
    // itself.
    const strip = ancestorsWith(screen.getByRole("button", { name: button }), "opacity-0")[0];
    expect(strip).toBeDefined();
    // Invisible and unclickable: the pair the fix establishes.
    expect(strip!.classList.contains("pointer-events-none")).toBe(true);
    // And the same variants that make it visible must hand the hit target
    // back — a row a pointer can see is a row a pointer can touch.
    expect(strip!.classList.contains(hover)).toBe(true);
    expect(strip!.classList.contains(focusWithin)).toBe(true);
  }
});

test("a project header is still the toggle beneath its hidden strip", () => {
  const onToggle = vi.fn();
  render(
    <AppShell
      groups={[
        {
          id: "p1",
          name: "Website",
          onToggle,
          actions: <button type="button">New task in Website</button>,
        },
      ]}
      grouped
    />,
  );
  // The other half of the touch fix: with the strip's hit target gone, the
  // tap on the header's right end falls through to the header itself.
  // Happy-DOM dispatches to the named element, so this pins that the header
  // beneath is still a live button — the geometric fall-through is a real
  // device's call (TASK-33).
  const header = screen.getByRole("button", { name: "Website" });
  fireEvent.click(header);
  expect(onToggle).toHaveBeenCalledTimes(1);
  // And that the header did not get swept into the deadening: the strip is a
  // sibling of the group's content, so nothing on the header's own ancestor
  // chain may carry the class that makes the strip untappable.
  expect(ancestorsWith(header, "pointer-events-none")).toHaveLength(0);
});

test("a row's actions sit outside its button, not inside it", () => {
  render(
    <AppShell
      tasks={[{ id: "t1", title: "Fix the parser", actions: <button type="button">Close</button> }]}
    />,
  );
  const row = screen.getByRole("option", { name: /Fix the parser/ });
  expect(row.contains(screen.getByRole("button", { name: "Close" }))).toBe(false);
});

test("the shell draws the flat list by default and the groups when told to", () => {
  const tasks = [{ id: "t1", title: "Flat row" }];
  const groups = [{ id: "p1", name: "Website", tasks: [{ id: "t1", title: "Grouped row" }] }];

  const view = render(<AppShell tasks={tasks} groups={groups} />);
  expect(screen.queryByRole("option", { name: /Grouped row/ })).toBeNull();
  screen.getByRole("option", { name: /Flat row/ });

  view.rerender(<AppShell tasks={tasks} groups={groups} grouped />);
  expect(screen.queryByRole("option", { name: /Flat row/ })).toBeNull();
  screen.getByRole("option", { name: /Grouped row/ });
});

/**
 * The unclaimed band (§5.6, TASK-32 AC #2).
 *
 * Its whole reason for existing is that the boot sweep *would not* delete these
 * — a dirty orphan, or a directory git could not account for — so the only way
 * they go is by someone deciding. Two things follow, and both are tested here:
 * the band is not there at all when there is nothing to decide, and the delete
 * asks first.
 */
const worktreePath = "/Users/x/.codetoaster/worktrees/p1/t1";

test("the unclaimed band is absent when there is nothing unclaimed", () => {
  const view = render(<AppShell tasks={[{ id: "t1", title: "Fix the parser" }]} />);
  expect(screen.queryByText("Unclaimed worktrees")).toBeNull();

  // An empty list and no list are the same absence — the sweep having run and
  // found none looks exactly like it not having run, and neither is a section
  // header over nothing.
  view.rerender(<AppShell tasks={[{ id: "t1", title: "Fix the parser" }]} unclaimed={[]} />);
  expect(screen.queryByText("Unclaimed worktrees")).toBeNull();
});

test("an unclaimed checkout shows its branch, its path and its dirty count", () => {
  render(
    <AppShell
      unclaimed={[{ path: worktreePath, branch: "fix/parser", dirty: 3, actions: null }]}
    />,
  );

  screen.getByText("Unclaimed worktrees");
  screen.getByText("fix/parser");
  screen.getByText(worktreePath);
  screen.getByText("3 uncommitted");
});

test("a checkout git could not read says so rather than showing none", () => {
  render(<AppShell unclaimed={[{ path: worktreePath, branch: null, dirty: null }]} />);

  // Both nulls are real answers and neither is zero: a detached head is a state
  // a checkout can be in, and an unreadable one is *why* the sweep left this
  // directory standing.
  screen.getByText("detached");
  screen.getByText("changes unreadable");
  expect(screen.queryByText(/uncommitted/)).toBeNull();
});

test("deleting an unclaimed worktree confirms first, and cancelling leaves it", () => {
  const onDelete = vi.fn();
  render(<UnclaimedActions path={worktreePath} branch="fix/parser" onDelete={onDelete} />);

  fireEvent.click(screen.getByRole("button", { name: "Delete fix/parser" }));
  expect(onDelete).not.toHaveBeenCalled();

  screen.getByRole("dialog", { name: "Delete this worktree?" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onDelete).not.toHaveBeenCalled();
});

test("confirming the delete reports the path, which is what identifies it", () => {
  const onDelete = vi.fn();
  render(<UnclaimedActions path={worktreePath} branch="fix/parser" onDelete={onDelete} />);

  fireEvent.click(screen.getByRole("button", { name: "Delete fix/parser" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete worktree" }));
  expect(onDelete).toHaveBeenCalledWith(worktreePath);
});

test("creating a project reports name and path, and only once submitted", () => {
  const onCreate = vi.fn();
  renderNewProject(onCreate);

  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Website" } });
  fireEvent.change(screen.getByLabelText("Repository path"), {
    target: { value: "~/projects/website" },
  });
  expect(onCreate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  // The whole form, the same shape editing a project sends (TASK-81): untouched
  // defaults travel as blank, which the server normalizes to NULL columns. On
  // this machine: with no peers there is no machine to choose (TASK-159.5).
  expect(onCreate).toHaveBeenCalledWith(
    "Website",
    "~/projects/website",
    {
      defaultModel: "",
      defaultProfile: "",
      defaultBaseRef: "",
      worktreeDefault: false,
      setupCommand: "",
      worktreeCopy: "",
    },
    undefined,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a project with no name cannot be created", () => {
  const onCreate = vi.fn();
  renderNewProject(onCreate);

  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  expect(onCreate).not.toHaveBeenCalled();
});

/**
 * The sidebar footer's Settings control (TASK-68).
 *
 * It used to be an `IconButton` with a `<span>Settings</span>` next to it —
 * the word looked like the button's label and behaved as dead text, so the
 * only way into settings was a 13px glyph with no focus ring around what a
 * user was actually aiming at.
 */
test("Settings is one control, and its label is part of it", () => {
  const onOpenSettings = vi.fn();
  render(<AppShell onOpenSettings={onOpenSettings} />);

  // One button, named by its visible word rather than by an aria-label that
  // duplicates it — so there is one tab stop, not a button beside dead text.
  const settings = screen.getByRole("button", { name: "Settings" });
  fireEvent.click(settings);
  expect(onOpenSettings).toHaveBeenCalledTimes(1);

  // The word is *inside* the control. This is the assertion that fails if it
  // goes back to being a sibling of it.
  expect(settings.textContent).toContain("Settings");
});
