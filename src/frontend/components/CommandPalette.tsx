import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { taskDisplayNames, taskStateOf, useTasks } from "@/frontend/TaskContext";
import { keyedTasks, projectKey } from "@/frontend/machines";
import { ArchiveTaskDialog, SuspendTaskDialog } from "@/frontend/components/TaskSidebar";
import {
  UnarchiveTaskDialog,
  unarchivePreviewAnswer,
} from "@/frontend/components/UnarchiveTaskDialog";
import { CommandPalette, type PaletteGroup } from "@/frontend/components/v2/CommandPalette";
import { useFileSearch, type FileSearchResult } from "@/frontend/hooks/use-file-search";
import { useGitLog } from "@/frontend/hooks/use-git-log";
import { useGitRefs } from "@/frontend/hooks/use-git-refs";
import { useTaskDiff } from "@/frontend/hooks/use-task-diff";
import { useOpenComposer, useOpenTask } from "@/frontend/hooks/use-task-nav";
import type { RepoRoot } from "@/frontend/repo-root";
import type { TabPresentation } from "@/frontend/components/tabs/tab-labels";
import type { ShellCommand } from "@/frontend/keymap";
import {
  activeTab,
  canSearch,
  focusTab,
  type LayoutEnv,
  type TabDescriptor,
  type TaskLayout,
} from "@/frontend/layout-store";
import {
  actionEntries,
  archivedTaskEntries,
  changeEntries,
  commitEntries,
  fileEntries,
  refEntries,
  tabEntries,
  taskEntries,
  type PaletteAction,
  type PaletteEntry,
} from "@/frontend/palette-items";

/**
 * The command palette, wired (TASK-35 §8): tasks, the current task's open tabs,
 * the actions the shell and the sidebar already offer, and the Explorer's
 * openable items, behind one search box.
 *
 * `v2/CommandPalette` draws it and knows nothing about tasks; `palette-items`
 * turns app state into rows and knows nothing about React. What is left here
 * is the wiring: which queries feed the rows, and what each selection does —
 * and each one goes through the door that already exists for it, so a task
 * jumped to from here is `useOpenTask`'s navigation and a chord run from here
 * is `useShellKeymap`'s reduction rather than a second copy of either.
 */
export interface CommandPaletteHostProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The task on screen, or null at the composer. Decides the task-only rows:
   * opening, closing and resuming it, a new shell, terminal search. */
  taskId: string | null;
  /** What the Explorer beside the palette is browsing — the task's checkout,
   * or at the composer the chosen project (TASK-106) — and so what the
   * Changes, History, Refs and Files sections search. Null when there is
   * nothing to browse. */
  root: RepoRoot | null;
  /** How a tab reads — the projection the strip was handed, so the palette's
   * "Open tabs" agree with it. Defaults to `presentTab`. */
  presentTab?: (descriptor: TabDescriptor) => TabPresentation;
  layout: TaskLayout | null;
  /** The shell's device policy — see `LayoutEnv`. Forwarded to `actionEntries`
   * so the palette lists no row the chord behind it would refuse. */
  env?: LayoutEnv;
  onLayoutChange: (next: TaskLayout) => void;
  /** Asks the pane for a tab to take the caret — the shell's focus pulse — so
   * a tab chosen from the keyboard does not leave the caret in a closed
   * palette. */
  onFocusTab: (tabId: string) => void;
  /** Asks the tab's pane to open its terminal search bar — the same pulse the
   * strip's magnifier raises (TASK-58). */
  onSearchTab: (tabId: string) => void;
  /** Opens a tab permanently rather than as a preview: a row chosen by name
   * from a list is the user asking for that tab, like a `?tab=` link. */
  onOpenTab: (descriptor: TabDescriptor) => void;
  /** The two navigations a row can make. Given by the shell rather than
   * taken from `useOpenTask`/`useOpenComposer` here, so a row lands the user
   * through the same door the sidebar's rows do — on a phone that door also
   * shuts the sheet the palette was opened over. Absent, the hooks are used. */
  onSelectTask?: (taskId: string) => void;
  onNewTask?: () => void;
  /** `useShellKeymap`'s `run`, so a listed chord does exactly what the chord
   * does. */
  runCommand: (command: ShellCommand) => void;
  onToggleSidebar: () => void;
  onToggleExplorer: () => void;
}

export function CommandPaletteHost(props: CommandPaletteHostProps) {
  const { open, onOpenChange, taskId } = props;
  const {
    tasks,
    archivedTasks,
    closeTask,
    resumeTask,
    archivePreview,
    archiveTask,
    unarchivePreview,
    unarchiveTask,
  } = useTasks();
  const selected = tasks.find((t) => t.id === taskId) ?? null;
  const navigateToTask = useOpenTask();
  const openTask = props.onSelectTask ?? navigateToTask;

  // The confirmations outlive the palette: selecting Suspend now, Archive or an
  // Unarchive shuts it and opens the dialog, so their state cannot live inside
  // the part that unmounts when the palette closes.
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [archiving, setArchiving] = useState(false);
  // The archived task being asked about, by id: unlike the other two it is
  // never the task on screen. Kept after the dialog closes, so the closing
  // render still has a task to draw the dialog for.
  const [unarchivingId, setUnarchivingId] = useState<string | null>(null);
  const [unarchiveOpen, setUnarchiveOpen] = useState(false);
  const unarchiving = unarchivingId
    ? (archivedTasks.find((t) => t.id === unarchivingId) ?? null)
    : null;

  // Projected only while one of the two dialogs is on screen, since nothing
  // else reads it: `taskDisplayNames` walks the whole list, and as a memo over
  // `tasks` it re-ran on every activity delta for the life of the shell.
  const label =
    selected && (archiving || confirmingClose)
      ? (taskDisplayNames(tasks).get(selected.id) ?? selected.title)
      : "";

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
  // Then into the task, through the same door a task row in the palette uses:
  // the user asked for it back. A failure is the request's toast.
  const handleUnarchive = useCallback(
    (id: string) => {
      void unarchiveTask(id).then((result) => {
        if (result.ok) openTask(id);
      });
    },
    [unarchiveTask, openTask],
  );

  return (
    <>
      {/* Mounted only while open, so its queries — the diff, the log, the refs,
          a file search per keystroke — run only while the palette is on
          screen rather than for the whole life of the shell. */}
      {open && (
        <OpenPalette
          {...props}
          onCloseTask={() => {
            if (!selected) return;
            // Suspending a working agent interrupts it, so that one asks first —
            // and so does one whose turn ended with background work still
            // running, which the suspend kills just the same (TASK-145).
            const state = taskStateOf(selected);
            if (state === "busy" || state === "background") setConfirmingClose(true);
            else void closeTask(selected.id);
          }}
          onArchiveTask={() => setArchiving(true)}
          onResumeTask={() => {
            if (selected) void resumeTask(selected.id);
          }}
          onUnarchiveTask={(id) => {
            setUnarchivingId(id);
            setUnarchiveOpen(true);
          }}
        />
      )}
      {unarchiving && (
        <UnarchiveTaskDialog
          open={unarchiveOpen}
          taskId={unarchiving.id}
          label={unarchiving.title}
          onUnarchivePreview={handleUnarchivePreview}
          onUnarchive={handleUnarchive}
          onClose={() => setUnarchiveOpen(false)}
        />
      )}
      {selected && (
        <ArchiveTaskDialog
          open={archiving}
          taskId={selected.id}
          label={label}
          onArchivePreview={handleArchivePreview}
          onArchive={(id) => void archiveTask(id)}
          onClose={() => setArchiving(false)}
        />
      )}
      {selected && (
        <SuspendTaskDialog
          open={confirmingClose}
          label={label}
          onConfirm={() => void closeTask(selected.id)}
          onClose={() => {
            setConfirmingClose(false);
            onOpenChange(false);
          }}
        />
      )}
    </>
  );
}

type OpenPaletteProps = CommandPaletteHostProps & {
  onCloseTask: () => void;
  onArchiveTask: () => void;
  onResumeTask: () => void;
  onUnarchiveTask: (taskId: string) => void;
};

/** How many commits the palette offers. The log is paged at 200 and the
 * palette is not a history browser; a commit further down is what the History
 * section is for. */
const COMMIT_LIMIT = 50;

function OpenPalette({
  onOpenChange,
  taskId,
  root,
  presentTab,
  layout,
  env,
  onLayoutChange,
  onFocusTab,
  onSearchTab,
  onOpenTab,
  onSelectTask,
  onNewTask,
  runCommand,
  onToggleSidebar,
  onToggleExplorer,
  onCloseTask,
  onArchiveTask,
  onResumeTask,
  onUnarchiveTask,
}: OpenPaletteProps) {
  const { tasks, projects, archivedTasks, loadArchivedTasks } = useTasks();
  const navigateToTask = useOpenTask();
  const navigateToComposer = useOpenComposer();
  const openTask = onSelectTask ?? navigateToTask;
  const openComposer = onNewTask ?? navigateToComposer;

  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;

  // Where the caret was when the palette opened, so closing puts it back —
  // however the palette closed. Dismissing is not the only way out that leaves
  // nothing focused: the ⌘P toggle, and every selection whose action moves no
  // focus (toggle-sidebar, split, close-tab, new-shell), all unmount the input
  // and leave `document.activeElement` on `<body>`.
  const opener = useRef<HTMLElement | null>(
    typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null),
  );

  // Restored on unmount rather than in the dismiss handler, and only when
  // nothing else has taken focus. That condition is what lets a selection that
  // *does* move focus win: a tab pulse and a dialog both focus from an effect,
  // and effects run after this cleanup in the same commit, so they land last.
  useEffect(
    () => () => {
      const element = opener.current;
      if (!element?.isConnected) return;
      if (document.activeElement === null || document.activeElement === document.body) {
        element.focus();
      }
    },
    [],
  );

  // Searched through the shell's root rather than the task, so at the
  // composer the palette finds what the Explorer beside it shows. The diff
  // needs only its file list here, so no tokens are asked for.
  const browsable = root !== null;
  const { data: changes } = useTaskDiff(root, { tokens: false });
  // Both are gated on a query: at an empty box these are lists, not answers,
  // and a hundred commits under the actions would bury the rows the palette
  // is opened for. Typed, they are what the box is searching.
  const log = useGitLog(root, searching);
  const refs = useGitRefs(root, searching);

  // The file search is a request per query, so it waits for the typing to
  // pause; everything else filters in place and does not.
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(handle);
  }, [query]);
  const files = useFileSearch(root, debounced);

  // The archived rows are fetched, never pushed, and only searched for: an
  // empty box lists none of them, so the list is asked for on the first
  // keystroke of each opening rather than on every open of the palette.
  const askedArchived = useRef(false);
  useEffect(() => {
    if (!searching || askedArchived.current) return;
    askedArchived.current = true;
    void loadArchivedTasks();
  }, [searching, loadArchivedTasks]);

  const selectedTask = tasks.find((t) => t.id === taskId) ?? null;

  const groups = useMemo((): PaletteGroup<PaletteEntry>[] => {
    const labels = taskDisplayNames(tasks);
    // Keyed per machine, as the sidebar keys them: every daemon has a
    // `general`, and by bare id a peer's name would overwrite ours.
    const projectNames = new Map(projects.map((p) => [projectKey(p.id, p.machine), p.name]));
    // `enabled: false` stops the fetch, not the cache: these keys are shared
    // with the Explorer's History and Refs — and with this palette's own last
    // search — so React Query hands back whatever was fetched before. The
    // gating has to be repeated here or a hundred commits sit under the
    // actions at an empty box, which is exactly what the gate was for.
    const commits = searching ? (log.data?.pages.flatMap((page) => page.commits) ?? []) : [];
    // Gated the same way, and for the same reason: `enabled: false` stops the
    // fetch at an empty box but not the cache for the last query's key, so the
    // previous search's hits are still there to be read. File rows are
    // `forceMount` — the palette never filters them out, and at an empty box it
    // filters nothing — so an empty box has to mean an empty section explicitly.
    //
    // Stale rows never draw *during* a search either: the data is keyed on the
    // query and `useFileSearch` keeps no placeholder, so a query in flight has
    // nothing to hand back. The section is empty and the footer says "Searching
    // files…".
    const fileResults = debounced ? (files.data?.results ?? []) : [];

    return [
      { id: "tabs", label: "Open tabs", items: tabEntries(layout, presentTab) },
      {
        id: "tasks",
        label: "Tasks",
        items: taskEntries(keyedTasks(tasks), {
          labels,
          projectNames,
          currentTaskId: taskId,
          stateOf: taskStateOf,
        }),
      },
      {
        id: "actions",
        label: "Actions",
        items: actionEntries({ task: selectedTask, layout, env }),
      },
      {
        // Typed for only. An account with a year of archived tasks would
        // otherwise bury every action under them at an empty box.
        id: "archived",
        label: "Archived tasks",
        items: searching ? archivedTaskEntries(keyedTasks(archivedTasks), { projectNames }) : [],
      },
      { id: "changes", label: "Changes", items: changeEntries(changes ?? []) },
      { id: "history", label: "History", items: commitEntries(commits, COMMIT_LIMIT) },
      { id: "refs", label: "Refs", items: searching ? refEntries(refs.data) : [] },
      {
        id: "files",
        label: "Files",
        items: fileEntries(fileResults).map((entry, i) => ({
          ...entry,
          labelNode: <HighlightedPath {...fileResults[i]!} />,
        })),
      },
    ];
  }, [
    tasks,
    projects,
    archivedTasks,
    layout,
    presentTab,
    env,
    taskId,
    selectedTask,
    changes,
    log.data,
    refs.data,
    files.data,
    searching,
    debounced,
  ]);

  const perform = (action: PaletteAction) => {
    switch (action.type) {
      case "open-task":
        return openTask(action.taskId);
      case "focus-tab":
        if (!layout) return;
        onLayoutChange(focusTab(layout, action.tabId));
        return onFocusTab(action.tabId);
      case "open-tab":
        return onOpenTab(action.descriptor);
      case "command":
        return runCommand(action.command);
      case "new-task":
        return openComposer();
      case "close-task":
        return onCloseTask();
      case "resume-task":
        return onResumeTask();
      case "archive-task":
        return onArchiveTask();
      case "unarchive-task":
        return onUnarchiveTask(action.taskId);
      case "toggle-sidebar":
        return onToggleSidebar();
      case "toggle-explorer":
        return onToggleExplorer();
      case "search-terminal": {
        // The row is only listed in front of a terminal, but the layout can
        // have moved under an open palette — so both the tab and whether it
        // can be searched are asked again rather than carried on the action. A
        // pulse addressed to a diff tab is one no pane answers.
        const tab = layout ? activeTab(layout) : null;
        if (tab && canSearch(layout!, tab.id)) onSearchTab(tab.id);
        return;
      }
    }
  };

  // The row itself, not an id to look one up by: `Row` hands back the exact
  // object it was given, so the action rides along with it.
  const handleSelect = (entry: PaletteEntry) => {
    // Closed first, then acted on: an action that navigates or opens a dialog
    // should find the palette already gone rather than race its own unmount.
    onOpenChange(false);
    perform(entry.action);
  };

  const footer: ReactNode =
    browsable && debounced && files.isFetching ? "Searching files…" : undefined;

  return (
    <CommandPalette
      open
      query={query}
      onQueryChange={setQuery}
      placeholder={browsable ? "Search tasks, tabs, files, actions…" : "Search tasks and actions…"}
      groups={groups}
      onSelect={handleSelect}
      onDismiss={() => onOpenChange(false)}
      footer={footer}
    />
  );
}

/** A search hit's path with the matched characters set apart, so a fuzzy hit
 * on `src/a/b/c.ts` shows *why* it matched. */
function HighlightedPath({ path, indices }: FileSearchResult) {
  const matched = new Set(indices);
  const runs: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < path.length; i++) {
    const hit = matched.has(i);
    const last = runs[runs.length - 1];
    if (last && last.hit === hit) last.text += path[i];
    else runs.push({ text: path[i]!, hit });
  }
  return (
    <span className="truncate font-mono text-xs tracking-mono">
      {runs.map((run, i) =>
        run.hit ? (
          <span key={i} className="font-semibold text-foreground">
            {run.text}
          </span>
        ) : (
          <span key={i} className="text-muted-foreground">
            {run.text}
          </span>
        ),
      )}
    </span>
  );
}
