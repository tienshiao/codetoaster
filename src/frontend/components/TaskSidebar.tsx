import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  FolderPlus,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { taskStateOf, useTasks, type MachineProject } from "@/frontend/TaskContext";
import { keyedTasks, machineLabel as labelMachine, projectKey } from "@/frontend/machines";
import { archiveSummary } from "@/frontend/archive-summary";
import { groupByProject, selectTasks } from "@/frontend/task-list";
import {
  getSidebarState,
  patchSidebarState,
  toggleSidebarFlag,
  toggleSidebarGroup,
  type SidebarState,
} from "@/frontend/sidebar-store";
import { meaningfulTitle, sessionDisplayNames } from "@/lib/xtmux/naming";
import { ago } from "@/frontend/utils/taskTimes";
import { detailsOf } from "@/frontend/task-details";
import { flashClass } from "@/frontend/change-pulse-store";
import { useReorderGuard } from "@/frontend/reorder-guard";
import type { ArchivePreview, ProjectSettings, TaskInfo } from "@/lib/xtmux/types";
import type { AppShellProps, ShellTask } from "@/frontend/components/v2/AppShell";
import { Dialog } from "@/frontend/components/v2/Dialog";
import { IconButton } from "@/frontend/components/v2/IconButton";
import { TextInput } from "@/frontend/components/v2/TextInput";
import { ProjectSettingsDialog } from "@/frontend/components/ProjectSettingsDialog";
import {
  UnarchiveTaskDialog,
  unarchivePreviewAnswer,
  type UnarchiveTaskDialogProps,
} from "@/frontend/components/UnarchiveTaskDialog";
import { usePreviewOnOpen } from "@/frontend/hooks/use-preview-on-open";
import {
  BLANK_PROJECT,
  ProjectDialog,
  type MachineChoices,
} from "@/frontend/components/ProjectDialog";

/**
 * The chat-history / resume list (§7.5): the shell's left column, fed by
 * `TaskContext`.
 *
 * The arrangement itself is not here — it is in `task-list.ts`, as functions
 * over rows, so the filter, the archived predicate and the grouping can be
 * tested without a DOM. What is here is the React around it: the toggles, the
 * projection of a task onto a row, and the per-row controls, which have to be
 * components because each owns a dialog.
 *
 * `AppShell` stays layout-only, so this hands it props rather than markup.
 */

/**
 * The row's second line.
 *
 * `lastMessage` first, because that is what answers "which of these want me?"
 * — it is the last thing the agent said, from the `Stop` hook. The OSC
 * terminal title is the fallback, and only when it is not already the label:
 * once the projection has promoted a title to the row's name, repeating it
 * underneath says nothing. That happens when the title is ambiguous across
 * tasks — two agents both reporting "Fix the parser" — where the label falls
 * back to the stored title (the task's opening prompt, or `<dir> · <branch>`)
 * and the terminal title is the more specific of the two.
 */
function previewOf(task: TaskInfo, label: string): string | undefined {
  if (task.lastMessage) return task.lastMessage;
  const title = meaningfulTitle(task.terminalTitle);
  return title && title !== label ? title : undefined;
}

/**
 * The body of the archive confirmation: what this particular task would cost.
 *
 * The preview is fetched when the dialog opens rather than held on the row,
 * because answering it runs git against a working tree — see `ArchivePreview`.
 * Three states, and the middle one is why this is a component at all:
 *
 * - **checking** — the confirm is disabled, because the dialog has not yet said
 *   anything for the user to confirm *against*.
 * - **failed** — the confirm comes back, and the text says plainly that the
 *   cost could not be established. Fail closed on the claim, not on the
 *   action: refusing to archive because git was slow is the worse failure, and
 *   the archive itself reports what it actually did afterwards.
 * - **answered** — `archiveSummary`'s sentences.
 */
function ArchiveBody({ preview, failed }: { preview: ArchivePreview | null; failed: boolean }) {
  if (failed) {
    return (
      <p className="text-xs text-muted-foreground">
        What this would remove could not be established, so nothing here is
        promised. Archiving still snapshots the work first, and reports what it
        did.
      </p>
    );
  }
  if (!preview) {
    return <p className="text-xs text-muted-foreground">Checking what this would remove…</p>;
  }
  return (
    <ul className="flex list-none flex-col gap-1 text-xs text-muted-foreground">
      {archiveSummary(preview).map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

export interface ArchiveTaskDialogProps {
  open: boolean;
  taskId: string;
  label: string;
  /** What archiving would cost, fetched when the dialog opens. Resolving to
   * null is a failure the dialog says out loud rather than a blank. */
  onArchivePreview: (id: string) => Promise<ArchivePreview | null>;
  onArchive: (id: string) => void;
  onClose: () => void;
}

/**
 * The archive confirmation, with its cost fetched on open.
 *
 * Its own component rather than a dialog inside `TaskRowActions`, because two
 * surfaces ask the same question — the row's archive button and the command
 * palette's Archive task — and the preview fetch, its cancellation and the
 * "checking / failed / answered" states are the part that must not be written
 * twice.
 */
export function ArchiveTaskDialog({
  open,
  taskId,
  label,
  onArchivePreview,
  onArchive,
  onClose,
}: ArchiveTaskDialogProps) {
  // The counts are what the user is being shown, so they are asked on every
  // open; `usePreviewOnOpen` holds the rules.
  const { preview, failed: previewFailed } = usePreviewOnOpen(open, taskId, onArchivePreview);

  return (
    <Dialog
      open={open}
      title="Archive this task?"
      subject={label}
      description="It leaves the list, and the archived toggle is where it can be found again. What that costs:"
      confirmLabel="Archive"
      confirmVariant="destructive"
      // Nothing to confirm against until the dialog has said what it costs.
      confirmDisabled={!preview && !previewFailed}
      onConfirm={() => onArchive(taskId)}
      onClose={onClose}
    >
      <ArchiveBody preview={preview} failed={previewFailed} />
    </Dialog>
  );
}

/**
 * The suspend confirmation, for a task whose agent is still working.
 *
 * The command palette's Suspend now is the only surface that asks it since the
 * row's X went (TASK-140); it stays here beside `ArchiveTaskDialog`, which the
 * palette imports from the same place.
 */
export function SuspendTaskDialog({
  open,
  label,
  onConfirm,
  onClose,
}: {
  open: boolean;
  label: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      title="Suspend this task?"
      subject={label}
      description="It is still working. Suspending stops the agent and its shells; the task keeps its row and resumes when it is opened."
      confirmLabel="Suspend"
      confirmVariant="destructive"
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}

interface TaskRowActionsProps {
  taskId: string;
  label: string;
  onRename: (id: string, title: string) => void;
  /** What archiving would cost, fetched when the dialog opens. Resolving to
   * null is a failure the dialog says out loud rather than a blank. */
  onArchivePreview: (id: string) => Promise<ArchivePreview | null>;
  onArchive: (id: string) => void;
}

/**
 * Rename and archive, as siblings of the row rather than children of it — see
 * `ShellTask.actions`. Plain buttons and not a menu behind an ellipsis: a menu
 * would need a popover the v2 system does not have yet, and would put every
 * action two keystrokes away instead of one.
 *
 * No close (TASK-140). It sat beside archive as an X, read as something final,
 * and did what the harvester does by itself after 30 idle minutes: suspend.
 * Its remaining uses — the memory back now, a runaway agent stopped — are the
 * command palette's Suspend now, which says what it does.
 */
export function TaskRowActions({
  taskId,
  label,
  onRename,
  onArchivePreview,
  onArchive,
}: TaskRowActionsProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);

  return (
    <>
      <IconButton
        icon={Pencil}
        label={`Rename ${label}`}
        size="sm"
        // Seeded with the label on screen, not the stored title: renaming a
        // task that is showing its terminal title should start from that.
        onClick={() => setRenaming(label)}
      />
      <IconButton
        icon={Archive}
        label={`Archive ${label}`}
        size="sm"
        onClick={() => setArchiving(true)}
      />

      <ArchiveTaskDialog
        open={archiving}
        taskId={taskId}
        label={label}
        onArchivePreview={onArchivePreview}
        onArchive={onArchive}
        onClose={() => setArchiving(false)}
      />

      <Dialog
        open={renaming !== null}
        title="Rename task"
        confirmLabel="Rename"
        confirmDisabled={!renaming?.trim()}
        onConfirm={() => onRename(taskId, renaming!.trim())}
        onClose={() => setRenaming(null)}
      >
        <TextInput
          id={`rename-${taskId}`}
          label="Title"
          value={renaming ?? ""}
          onChange={(e) => setRenaming(e.target.value)}
          data-1p-ignore
        />
      </Dialog>
    </>
  );
}

/**
 * The two controls an archived row carries: unarchive, and delete for good.
 *
 * Not rename, and not close — there is nothing running and nothing the label
 * is used for once the row is out of the list. Unarchive is the way back
 * (TASK-139) and asks first, because what it can restore depends on what has
 * happened to the branch and the snapshot since, and the dialog says which.
 *
 * The delete confirmation is unconditional and the wording is blunt. Archiving
 * is the recoverable half of §5.6 — the snapshot is still there, and this is
 * what throws it away.
 */
export function ArchivedRowActions({
  taskId,
  label,
  onDelete,
  onUnarchivePreview,
  onUnarchive,
}: {
  taskId: string;
  label: string;
  onDelete: (id: string) => void;
  onUnarchivePreview: UnarchiveTaskDialogProps["onUnarchivePreview"];
  onUnarchive: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [unarchiving, setUnarchiving] = useState(false);
  return (
    <>
      <IconButton
        icon={ArchiveRestore}
        label={`Unarchive ${label}`}
        size="sm"
        onClick={() => setUnarchiving(true)}
      />
      <UnarchiveTaskDialog
        open={unarchiving}
        taskId={taskId}
        label={label}
        onUnarchivePreview={onUnarchivePreview}
        onUnarchive={onUnarchive}
        onClose={() => setUnarchiving(false)}
      />
      <IconButton
        icon={Trash2}
        label={`Delete ${label}`}
        size="sm"
        onClick={() => setConfirming(true)}
      />
      <Dialog
        open={confirming}
        title="Delete this task for good?"
        subject={label}
        description="The task and the snapshot of the work archiving saved will be deleted. Nothing else has a copy, and this cannot be undone."
        confirmLabel="Delete for good"
        confirmVariant="destructive"
        onConfirm={() => onDelete(taskId)}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}

/**
 * The delete on an unclaimed-worktree card.
 *
 * It always confirms, where `TaskRowActions` only confirms for a busy task:
 * closing a task keeps its row and can be undone by resuming, while this
 * removes a directory and every uncommitted change in it, and the checkout is
 * unclaimed precisely because nothing else in the app knows what that work was.
 * There is no version of this that is cheap enough to fire on one click.
 */
export function UnclaimedActions({
  path,
  branch,
  onDelete,
}: {
  path: string;
  branch: string | null;
  onDelete: (path: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  // The branch names it to a human; the path is what actually identifies it,
  // and two checkouts of the same branch are exactly the situation this list
  // exists to sort out. Both, then.
  const label = branch ?? path;
  return (
    <>
      <IconButton
        icon={Trash2}
        label={`Delete ${label}`}
        size="sm"
        onClick={() => setConfirming(true)}
      />
      <Dialog
        open={confirming}
        title="Delete this worktree?"
        description={`${path} will be removed from disk, along with any uncommitted work in it. Nothing else has a copy, and this cannot be undone.`}
        confirmLabel="Delete worktree"
        confirmVariant="destructive"
        onConfirm={() => onDelete(path)}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}

interface ProjectActionsProps {
  /** Stamped with its machine when it is a peer's (TASK-159.4). */
  project: MachineProject;
  /** The page's machines, when it has peers, for the settings dialog to say
   * which one this project is on. */
  machines?: MachineChoices;
  /** Absent while the project's machine is not answering: a settings save
   * sent to a dropped peer's socket would go nowhere. A peer's project is
   * otherwise edited like ours, browsing the peer's disk (TASK-159.5). */
  onSave?: (name: string, initialPath: string, settings: Partial<ProjectSettings>) => void;
  onDelete: (id: string) => void;
  /** General is the fallback every orphaned task moves to, so deleting it would
   * leave them nowhere. The server refuses, and offering a button that opens a
   * dialog that does nothing would be worse than not offering one. Its
   * settings are still worth reaching: it has no repository, but it still
   * decides a default model. */
  deletable: boolean;
  /** Start a task in this project: the composer, opened with the project the
   * press was made under already chosen. First among the header's controls
   * because it is the one that is used, and the only one that is not
   * administrative. Absent with `onSave`, for the same reason. */
  onNewTask?: () => void;
}

function ProjectActions({
  project,
  machines,
  onSave,
  onDelete,
  deletable,
  onNewTask,
}: ProjectActionsProps) {
  const [confirming, setConfirming] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const name = project.name;
  return (
    <>
      {onNewTask ? (
        <IconButton icon={Plus} label={`New task in ${name}`} size="sm" onClick={onNewTask} />
      ) : null}
      {onSave ? (
        <>
          <IconButton
            icon={SlidersHorizontal}
            label={`${name} settings`}
            size="sm"
            onClick={() => setSettingsOpen(true)}
          />
          <ProjectSettingsDialog
            project={project}
            machines={machines}
            open={settingsOpen}
            onSave={onSave}
            onClose={() => setSettingsOpen(false)}
          />
        </>
      ) : null}
      {deletable ? (
      <IconButton
        icon={Trash2}
        label={`Delete ${name}`}
        size="sm"
        onClick={() => setConfirming(true)}
      />
      ) : null}
      <Dialog
        open={confirming}
        title="Delete this project?"
        description={`"${name}" will be deleted. Its tasks are not: they move to General.`}
        confirmLabel="Delete"
        confirmVariant="destructive"
        onConfirm={() => onDelete(project.id)}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}

/**
 * The one affordance for adding a repo, which v1 had and nothing else in v2
 * does. Self-contained — button plus dialog — so it can be handed to the shell
 * as a header slot without the shell learning what a project is.
 *
 * The dialog is `ProjectDialog`, the same one editing a project opens. It used
 * to be a form of its own asking for a name and a path, which is how projects
 * came into being with none of their five defaults set and had to be reopened
 * to finish (TASK-81).
 */
export function NewProjectButton({
  onCreate,
  machines,
}: {
  /** `machine` is the one the dialog chose, absent for this one. */
  onCreate: (
    name: string,
    initialPath: string,
    settings: Partial<ProjectSettings>,
    machine: string | undefined,
  ) => void;
  /** The page's machines, when it has peers: the dialog then asks which one
   * to make the project on (TASK-159.5). Absent, it asks nothing and the
   * project is this machine's. */
  machines?: MachineChoices;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <IconButton
        icon={FolderPlus}
        label="New project"
        size="sm"
        onClick={() => setOpen(true)}
      />
      <ProjectDialog
        open={open}
        title="New project"
        confirmLabel="Create"
        initial={BLANK_PROJECT}
        // A constant is enough: the dialog is closed between openings, so the
        // key passes through null and the blank values are read again.
        seedKey="new"
        onSubmit={onCreate}
        onClose={() => setOpen(false)}
        machines={machines}
      />
    </>
  );
}

export interface TaskSidebarOptions {
  selectedTaskId: string | null;
  onSelectTask: (id: string) => void;
  /** What the header's New task button does, and each project group header's.
   * Passed in rather than decided here: it is a navigation, and the sidebar
   * knows about tasks, not about addresses. The group headers name their
   * project — by its `projectKey`, which is the bare id for this machine's and
   * `<id>@<machine>` for a peer's (TASK-159.5); the header at the top names
   * none. */
  onNewTask: (options?: { projectId?: string }) => void;
  /** The clock the reorder lockout and cues are dated by (TASK-146). A test's
   * to set; the rows' ages still read the wall clock. */
  now?: () => number;
}

/** Exactly the left-column half of `AppShellProps`. Spread, so adding a control
 * to the sidebar does not mean threading another prop through the route. */
export type TaskSidebarProps = Pick<
  AppShellProps,
  | "tasks"
  | "groups"
  | "grouped"
  | "taskFilter"
  | "onTaskFilterChange"
  | "onToggleGrouping"
  | "showArchived"
  | "onToggleArchived"
  | "localOnly"
  | "onToggleLocalOnly"
  | "onNewTask"
  | "taskListLocked"
  | "headerActions"
  | "unclaimed"
>;

export function useTaskSidebar({
  selectedTaskId,
  onSelectTask,
  onNewTask,
  now = Date.now,
}: TaskSidebarOptions): TaskSidebarProps {
  const {
    tasks,
    archivedTasks,
    projects,
    unclaimed,
    renameTask,
    loadArchivedTasks,
    archivePreview,
    archiveTask,
    deleteTaskForGood,
    unarchivePreview,
    unarchiveTask,
    deleteUnclaimedWorktree,
    createProject,
    updateProject,
    deleteProject,
    self,
    peers,
  } = useTasks();

  // Machines (TASK-159.4). Nothing here applies with no peers: every row and
  // project is then this machine's, keyed and drawn exactly as before.
  const federated = peers.length > 0;
  const offline = useMemo(
    () => new Set(peers.filter((p) => !p.online).map((p) => p.name)),
    [peers],
  );
  // The list keys a project by its id, and a peer's can collide with ours —
  // every daemon has a `general` — so a peer's projects, and its tasks' links
  // to them, are re-keyed for the list's purposes. The project and task
  // objects the actions act on are the stamped originals.
  const listedTasks = useMemo(() => keyedTasks(tasks), [tasks]);
  const listedArchived = useMemo(() => keyedTasks(archivedTasks), [archivedTasks]);
  const projectByKey = useMemo(
    () => new Map(projects.map((p) => [projectKey(p.id, p.machine), p])),
    [projects],
  );
  const machineLabel = (machine: string | undefined) => labelMachine(machine, self, federated);
  // What the project dialogs offer and say about machines (TASK-159.5);
  // absent with no peers, and the dialogs then ask nothing about them.
  const machineChoices = useMemo<MachineChoices | undefined>(
    () => (federated ? { self, peers } : undefined),
    [federated, self, peers],
  );
  // The filter, the grouping, the archived toggle and the closed groups live in
  // `sidebar-store`, not in this component (TASK-67). `/` and `/t/$slug` are
  // separate route components that each render their own `TaskShell`, so a
  // `useState` here is thrown away the moment the user acts on what they were
  // looking at — filter the list, click the task you found, and the box is empty
  // on the screen you used it to reach.
  //
  // Read with the initialiser rather than in an effect, so the first paint is
  // already the stored arrangement. An effect would draw the ungrouped default
  // and then swap it, which is the flash the store exists to avoid.
  const [sidebar, setSidebar] = useState(getSidebarState);
  const { filter, grouped, showArchived, closedGroups } = sidebar;
  // This machine's tasks only (TASK-166). Applied only while there are peers:
  // the stored setting outlives them, and with none there is no button to
  // turn it off — though with none every row is this machine's anyway.
  const localOnly = federated && sidebar.localOnly;
  /** Every write goes through the store, which merges against the live value
   * rather than against whatever this render closed over — two writes fired
   * from one event cannot then undo each other. A *toggle* has to read the
   * live value too, so it goes through `toggleSidebarFlag` rather than
   * negating what this render destructured. */
  const update = useCallback(
    (patch: Partial<SidebarState>) => setSidebar(patchSidebarState(patch)),
    [],
  );

  const handleRename = useCallback(
    (id: string, title: string) => void renameTask(id, title),
    [renameTask],
  );
  const handleArchive = useCallback((id: string) => void archiveTask(id), [archiveTask]);
  const handleDeleteForGood = useCallback(
    (id: string) => void deleteTaskForGood(id),
    [deleteTaskForGood],
  );
  /** The dialog wants "the answer, or nothing"; the context answers with a
   * result carrying the failure it has already declined to toast. Flattened
   * here so `TaskRowActions` stays a component over plain values and can be
   * rendered in a test without one. */
  const handleArchivePreview = useCallback(
    async (id: string) => {
      const result = await archivePreview(id);
      return result.ok ? result.value : null;
    },
    [archivePreview],
  );

  const handleUnarchivePreview = useCallback(
    async (id: string) => unarchivePreviewAnswer(await unarchivePreview(id)),
    [unarchivePreview],
  );
  /** Unarchive, then open the task: the user asked for it back, and the row
   * they clicked has just left the list they were looking at. A failure is
   * the request's toast and leaves them where they are. */
  const handleUnarchive = useCallback(
    (id: string) => {
      void unarchiveTask(id).then((result) => {
        if (result.ok) onSelectTask(id);
      });
    },
    [unarchiveTask, onSelectTask],
  );

  // On every turn-on, not once: these rows are fetched rather than pushed, so
  // a list loaded before three tasks were archived would go on showing the
  // three it knew about.
  useEffect(() => {
    if (showArchived) void loadArchivedTasks();
  }, [showArchived, loadArchivedTasks]);
  const handleDeleteUnclaimed = useCallback(
    (path: string, machine?: string) => void deleteUnclaimedWorktree(path, machine),
    [deleteUnclaimedWorktree],
  );
  const handleDeleteProject = useCallback(
    (id: string, machine?: string) => deleteProject(id, machine),
    [deleteProject],
  );

  /** One message for the whole dialog — the name, the path and the defaults
   * (TASK-61). `updateProject` takes all three because renaming, moving and
   * reconfiguring are the same write, and splitting them would give a failure
   * a way to land half of it. On the project's own machine (TASK-159.5). */
  const handleSaveProject = useCallback(
    (
      id: string,
      name: string,
      initialPath: string,
      settings: Partial<ProjectSettings>,
      machine: string | undefined,
    ) => updateProject(id, name, initialPath, settings, machine),
    [updateProject],
  );

  // The label is projected, not stored: an explicit rename, else the live
  // terminal title when it carries real content *and is unique*, else the
  // stable name. Claude Code sits on a bare "Claude Code" until it has a task,
  // so without this every agent task in the list reads identically — which is
  // the failure the projection exists to prevent (naming.ts).
  //
  // Over the live list only. `sessionDisplayNames` demotes a terminal title
  // that is not unique, and it counts stored names alongside titles — so
  // folding the archived rows in would let an archived task's stored name make
  // a live task's title ambiguous, and every label on screen could change the
  // moment the toggle went on. An archived task has no live terminal anyway, so
  // the projection would only ever hand back its stored title, which is what
  // its row uses directly.
  //
  // Directly, but still through this map: `selectTasks` matches the filter
  // against whatever this holds and falls back to the task *id* when it holds
  // nothing, so an archived row left out of it would be searchable only by its
  // UUID — type the name of the task you archived and it disappears from the
  // list you turned the toggle on to find it in. So the stored titles are added
  // after the projection has run, where they cannot make a live task's terminal
  // title ambiguous.
  const labels = useMemo(() => {
    const projected = sessionDisplayNames(
      tasks.map((t) => ({
        id: t.id,
        name: t.title,
        nameSource: t.titleSource,
        title: t.terminalTitle,
      })),
    );
    for (const t of archivedTasks) if (!projected.has(t.id)) projected.set(t.id, t.title);
    return projected;
  }, [tasks, archivedTasks]);

  const projectNames = useMemo(
    () => new Map([...projectByKey].map(([key, p]) => [key, p.name])),
    [projectByKey],
  );

  // Recency across projects, flat, and in the order the server sent: `TaskInfo`
  // arrives sorted `rank_at DESC`, so re-sorting here could only
  // disagree with it.
  //
  // Archived rows are appended rather than merged by recency: they are their
  // own answer to a different question, and re-sorting the whole list would
  // reorder the live rows under the pointer the moment the toggle went on.
  // `selectTasks` keeps its `archived` predicate all the same — it is the
  // guarantee that an archived row never draws while the toggle is off,
  // whoever concatenated what.
  //
  // Concatenated by id and not blindly, because for a moment the two lists can
  // hold the same task. They are corrected by different transports — `tasks` by
  // the socket's delta, `archivedTasks` by a fetch — so an archive whose fetch
  // lands before the delta that drops the live row has the task in both, and
  // the row would draw twice under one React key. The live copy wins: it is the
  // one the socket is about to correct.
  const visible = useMemo(() => {
    let all = listedTasks;
    if (showArchived) {
      const live = new Set(listedTasks.map((t) => t.id));
      all = [...listedTasks, ...listedArchived.filter((t) => !live.has(t.id))];
    }
    return selectTasks(all, { labels, projectNames, filter, showArchived, localOnly });
  }, [listedTasks, listedArchived, labels, projectNames, filter, showArchived, localOnly]);

  const rows = useMemo(() => {
    // Read inside the memo, not in the render body: as a dependency it changes
    // on every render, which would rebuild the whole list on every keystroke
    // and every activity delta — the memo would never hit. Ages are coarse
    // enough that recomputing them whenever the list actually changes is the
    // resolution this display has anyway.
    const now = Date.now();
    return visible.map((task): ShellTask => {
      const label = labels.get(task.id) ?? task.title;
      const state = taskStateOf(task);
      const where = federated
        ? {
            machine: machineLabel(task.machine),
            offline: task.machine !== undefined && offline.has(task.machine),
          }
        : {};
      if (task.lifecycle === "archived") {
        // No `onClick`, and that is the sidebar agreeing with the server rather
        // than being cautious: `resumeTask` and `openTask` both refuse an
        // archived row, so a row that navigated would land on a slug the route
        // then bounced straight back off. Unarchive is the door, and it opens
        // the task once it is back.
        return {
          id: task.id,
          title: label,
          state,
          archived: true,
          ...where,
          meta: ago(task.lastActiveAt, now),
          indent: false,
          // An archived row gets a card too: it is the row whose title is
          // hardest to place — no preview line under it, and the reason to be
          // looking at it at all is usually "which one was that".
          details: detailsOf(task, label, state, projectNames),
          actions: (
            <ArchivedRowActions
              taskId={task.id}
              label={label}
              onDelete={handleDeleteForGood}
              onUnarchivePreview={handleUnarchivePreview}
              onUnarchive={handleUnarchive}
            />
          ),
        };
      }
      return {
        id: task.id,
        title: label,
        state,
        // Not on the archived branch above: that row's dot is `exited` because
        // the task is archived, which is a fact about the lifecycle and not a
        // guess about a process — nothing was inferred from any output.
        hooks: task.hooks,
        preview: previewOf(task, label),
        ...where,
        meta: ago(task.lastActiveAt, now),
        selected: task.id === selectedTaskId,
        indent: false,
        // Two separate statements, and they answer different questions. The
        // flag is "this task has a checkout of its own", which the row knows
        // the moment the task exists; the facts are what git says about it,
        // which arrive later and may never arrive at all. Collapsing them would
        // make an unmeasured checkout indistinguishable from no checkout.
        worktree: task.worktreeState !== "none",
        worktreeFacts: task.worktree,
        details: detailsOf(task, label, state, projectNames),
        // Selecting is all the sidebar does, including for a suspended task:
        // `AgentPane` resumes one when it mounts, and a second resume path
        // here would race it (§7.5, AC #4).
        onClick: () => onSelectTask(task.id),
        actions: (
          <TaskRowActions
            taskId={task.id}
            label={label}
            onRename={handleRename}
            onArchivePreview={handleArchivePreview}
            onArchive={handleArchive}
          />
        ),
      };
    });
  }, [
    visible,
    labels,
    projectNames,
    selectedTaskId,
    onSelectTask,
    handleRename,
    handleArchivePreview,
    handleArchive,
    handleDeleteForGood,
    handleUnarchivePreview,
    handleUnarchive,
    federated,
    self,
    offline,
  ]);

  // Each project's rank for the group order (TASK-141): the server's, which
  // counts archived tasks so an archive does not move the project, folded with
  // every live task's own. Every live task, not just the rows the filter kept:
  // the server's rank is only as fresh as the last snapshot, and a hidden task
  // that woke since would otherwise move its project only when the next
  // snapshot happened to land, mid-filter.
  const projectRanks = useMemo(() => {
    const ranks = new Map<string, number | null>(
      [...projectByKey].map(([key, p]) => [key, p.rankAt ?? null]),
    );
    for (const t of listedTasks) {
      const rank = ranks.get(t.projectId);
      if (rank == null || t.rankAt > rank) ranks.set(t.projectId, t.rankAt);
    }
    return ranks;
  }, [projectByKey, listedTasks]);

  const projectGroups = useMemo(() => {
    // A project with nothing in it is still worth a header — until it has a
    // task it has no other way onto the screen — but not while a filter is
    // running: it can never match one, so it would only be a row of noise
    // between the rows that did.
    //
    // Nor a peer's, while the list is narrowed to this machine.
    const empties = filter.trim()
      ? []
      : [...projectByKey]
          .filter(([, p]) => !localOnly || p.machine === undefined)
          .map(([key]) => key);
    return groupByProject(visible, projectNames, empties, projectRanks);
  }, [visible, projectByKey, projectRanks, projectNames, filter, localOnly]);

  // The rows in the order the list draws them, which is what a reorder is
  // measured on (TASK-146, `reorder-guard.ts`): a group header moving or
  // appearing shifts everything under it, and a closed group's rows are not
  // under any pointer. Keyed apart so a header can never collide with a row.
  const drawn = useMemo(
    () =>
      grouped
        ? projectGroups.flatMap((group) => [
            `group:${group.id}`,
            ...(closedGroups[group.id] ? [] : group.tasks.map((t) => t.id)),
          ])
        : rows.map((row) => row.id),
    [grouped, projectGroups, closedGroups, rows],
  );
  // What the user changes about the list, as against what the server does:
  // a sequence change alongside one of these, with `tasks` unchanged, is the
  // user's own and does not lock.
  //
  // The archived rows count as the view only while they first arrive: the
  // toggle goes on, and its fetch lands a beat later into a section that was
  // showing nothing. After that they are data like the live rows. A delete for
  // good resolving, or the refetch after an archive, pulls the rows below up
  // under a pointer that has just come back from the dialog, which is the
  // removal case this guard exists for.
  const archivedShown = showArchived && archivedTasks.length > 0;
  const reorder = useReorderGuard(
    drawn,
    [grouped, filter, showArchived, localOnly, closedGroups, archivedShown],
    [tasks],
    { now },
  );
  const cuedRows = useMemo(
    () =>
      reorder.cues.size === 0
        ? rows
        : rows.map((row) => {
            const cue = reorder.cues.get(row.id);
            return cue ? { ...row, className: flashClass(cue.seq) } : row;
          }),
    [rows, reorder.cues],
  );

  const groups = useMemo(() => {
    const rowById = new Map(cuedRows.map((row) => [row.id, row]));
    const plainById = new Map(rows.map((row) => [row.id, row]));
    return projectGroups.map((group) => {
      // A header the reorder moved lights its whole group — header and rows
      // as one block, which is what moved, and the only thing there is to
      // light when the group is collapsed. Its rows then carry no cue of their
      // own, or a row would be washed twice over.
      const cue = reorder.cues.get(`group:${group.id}`);
      const byId = cue ? plainById : rowById;
      const project = projectByKey.get(group.id);
      // A group whose project has gone still has tasks, and they say where.
      const machine = project ? project.machine : group.tasks[0]?.machine;
      return {
      id: group.id,
      name: group.name,
      ...(federated
        ? { machine: machineLabel(machine), offline: machine !== undefined && offline.has(machine) }
        : {}),
      className: cue ? flashClass(cue.seq) : undefined,
      open: !closedGroups[group.id],
      count: group.tasks.length,
      attention: group.tasks.some((t) => taskStateOf(t) === "attention"),
      onToggle: () => setSidebar(toggleSidebarGroup(group.id)),
      // Indented here and not in `rows`, because the same row is drawn both
      // ways and only one of them has a chevron to line up under.
      tasks: group.tasks.map((t) => ({ ...byId.get(t.id)!, indent: true })),
      // Only for a project that is really one. `groupByProject` also emits a
      // group for tasks whose project has gone, and there is nothing behind
      // that header to configure or delete.
      //
      // A peer's project is configured and started in like ours, on its own
      // machine (TASK-159.5) — except while that machine is not answering,
      // when there is nothing at the other end to save to or start on.
      actions: project ? (
        project.machine !== undefined && offline.has(project.machine) ? (
          <ProjectActions
            project={project}
            onDelete={(id) => handleDeleteProject(id, project.machine)}
            deletable={project.id !== "general"}
          />
        ) : (
          <ProjectActions
            project={project}
            machines={machineChoices}
            onSave={(name, path, settings) =>
              handleSaveProject(project.id, name, path, settings, project.machine)
            }
            onDelete={(id) => handleDeleteProject(id, project.machine)}
            deletable={project.id !== "general"}
            // The key, not the id: the composer has to find this machine's
            // project among every machine's, and `general` is on all of them.
            onNewTask={() => onNewTask({ projectId: projectKey(project.id, project.machine) })}
          />
        )
      ) : undefined,
      };
    });
  }, [rows, cuedRows, reorder.cues, projectGroups, closedGroups, projectByKey, handleSaveProject, handleDeleteProject, onNewTask, federated, self, offline, machineChoices]);

  const headerActions: ReactNode = (
    <NewProjectButton onCreate={createProject} machines={machineChoices} />
  );

  // Straight through: the shell draws the band and decides that an empty list
  // is no band at all, so there is nothing to filter or sort here. Each entry
  // brings its own delete, the same way a task row brings its own actions.
  const unclaimedCards = useMemo(
    () =>
      // Except a peer's checkouts, while the list is narrowed to this machine.
      (localOnly ? unclaimed.filter((w) => w.machine === undefined) : unclaimed).map((worktree) => ({
        // A peer's carries its `machine` through, and the band names it; this
        // machine's paths are drawn as they always were.
        ...worktree,
        actions: (
          <UnclaimedActions
            path={worktree.path}
            branch={worktree.branch}
            onDelete={(path) => handleDeleteUnclaimed(path, worktree.machine)}
          />
        ),
      })),
    [unclaimed, handleDeleteUnclaimed, localOnly],
  );

  return {
    tasks: cuedRows,
    taskListLocked: reorder.locked,
    unclaimed: unclaimedCards,
    groups,
    grouped,
    taskFilter: filter,
    onTaskFilterChange: (e) => update({ filter: e.target.value }),
    onToggleGrouping: () => setSidebar(toggleSidebarFlag("grouped")),
    showArchived,
    onToggleArchived: () => setSidebar(toggleSidebarFlag("showArchived")),
    // No peers, no button: there is nothing but this machine to narrow to.
    ...(federated
      ? { localOnly, onToggleLocalOnly: () => setSidebar(toggleSidebarFlag("localOnly")) }
      : {}),
    // Bare, not passed through: the shell wires this straight onto a button, so
    // handing the caller's function over directly would call it with a
    // MouseEvent — which is now an options object, and would read as a request
    // for a project whose id is `undefined` at best.
    onNewTask: () => onNewTask(),
    headerActions,
  };
}
