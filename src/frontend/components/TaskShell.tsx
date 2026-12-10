import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { taskDisplayNames, taskStateOf, useTasks } from "@/frontend/TaskContext";
import { usePty } from "@/frontend/PtyContext";
import { AppShell } from "@/frontend/components/v2/AppShell";
import { Badge } from "@/frontend/components/v2/Badge";
import { useTaskSidebar } from "@/frontend/components/TaskSidebar";
import { Button } from "@/frontend/components/v2/Button";
import { WipNotice } from "@/frontend/components/WipNotice";
import { Explorer, useExplorerRail } from "@/frontend/components/Explorer";
import { SettingsDialog } from "@/frontend/components/SettingsDialog";
import { SystemLoad } from "@/frontend/components/SystemLoad";
import { CommandPaletteHost } from "@/frontend/components/CommandPalette";
import { useComposerProject } from "@/frontend/hooks/use-composer-project";
import { useRootBranch } from "@/frontend/hooks/use-root-branch";
import { useExplorerWorktree } from "@/frontend/hooks/use-worktrees";
import { useExplorerPanel } from "@/frontend/hooks/use-explorer-panel";
import { useIsMobile } from "@/frontend/hooks/use-mobile";
import { useProfiles } from "@/frontend/hooks/use-profiles";
// From `profile.ts`, which imports nothing — the registry beside it reads the
// daemon's configuration off disk.
import { DEFAULT_PROFILE } from "@/lib/agent/profile";
import { COMPOSER_PROMPT_ID, useOpenComposer, useOpenTask } from "@/frontend/hooks/use-task-nav";
import { useShellKeymap } from "@/frontend/hooks/use-shell-keymap";
import { pathLabel } from "@/frontend/utils/path-label";
import { TabArea, TabPane, presentComposerTab, useTaskLayout } from "@/frontend/components/tabs";
import {
  activeTab,
  allTabs,
  descriptorFromKey,
  openTab,
  reconcileShellTabs,
  withWorktree,
  type LayoutEnv,
  type OpenOptions,
  type TabDescriptor,
  type TabState,
  type TaskLayout,
} from "@/frontend/layout-store";
import { projectRoot, rootId, taskRoot, type RepoRoot } from "@/frontend/repo-root";
import { machineLabel } from "@/frontend/machines";
import { buildTaskSlug } from "@/frontend/utils/slug";
import { patchComposerDraft, getComposerDraft } from "@/frontend/composer-draft-store";
import type { ExplorerSection } from "@/frontend/explorer-store";

export interface TaskShellProps {
  /** The task the URL names, or null at `/`. */
  taskId: string | null;
  /** The task is not known yet and may be a peer's still connecting
   * (TASK-159.4). Nothing that reads it is mounted until it is, since a
   * request sent now would go to the wrong machine. */
  resolving?: boolean;
  /** A `?tab=` deep link's tab key, to be opened if absent and focused if not
   * (§7.3). Null once there is nothing pending. */
  pendingTab?: string | null;
  /** Where a pending `file:` tab should land: a markdown link's `#L12` or
   * heading, carried in the URL beside the key (TASK-126). */
  pendingPosition?: { line?: number; anchor?: string };
  /** Called once `pendingTab` has been honoured, so the route can drop the
   * parameter. Ensuring is a one-off instruction, not a description of the
   * layout: leaving `?tab=` in the URL would reopen a tab the user then closed,
   * on the next render that touched the layout. */
  onTabEnsured?: () => void;
  /** The main area when there is no task — the composer at `/` (§7.5). With
   * a browsable project chosen it is what that project's agent tab shows, so
   * whatever the Explorer opens sits beside it as ordinary tabs (TASK-106);
   * without one there is no layout and it fills the main area on its own. */
  children?: ReactNode;
}

/**
 * The v2 app shell: task list left, tab area centre, Explorer right (§7.1).
 *
 * Both routes render this. Which task is showing is the URL's business and
 * arrives as a prop; everything else — the layout, the Explorer's section, the
 * sidebar's ordering, filter and per-row actions — belongs to the shell and its
 * hooks, so the routes stay about addresses.
 */
export function TaskShell({
  taskId,
  resolving = false,
  pendingTab = null,
  pendingPosition,
  onTabEnsured,
  children,
}: TaskShellProps) {
  const { tasks, loaded, home, homeOf, openShell, closeShell, setViewedTask, self, peers } =
    useTasks();
  const openTask = useOpenTask();
  const openComposer = useOpenComposer();
  const isMobile = useIsMobile();
  /**
   * Which sidebar is floating over the main area, on a phone (TASK-33).
   *
   * One piece of transient state for both, because below the breakpoint
   * `AppShell` draws them as sheets over a scrim and only one may be up at a
   * time — a rule that is far easier to keep as "which one" than as two
   * booleans that have to be talked out of being true together.
   *
   * Transient in the literal sense: it starts null on every load, because
   * whichever sheet was open would be covering the terminal or the composer the
   * user came to the page for. And it is deliberately not the persisted
   * Explorer flag, so a phone visit does not close the Explorer on the user's
   * desktop.
   */
  const [sheet, setSheet] = useState<"tasks" | "explorer" | null>(null);
  /**
   * Shut whichever sheet is up, because the thing it was opened to do has been
   * done: a task picked, a composer opened, a file opened from the Explorer.
   * The sheet covers the main area, so leaving it up would hide the very thing
   * the press just navigated to.
   *
   * Unguarded by `isMobile` and safe to be: on a desktop nothing ever sets
   * this, so writing null is the value it already holds and React bails out of
   * the render.
   */
  const dismissSheet = useCallback(() => setSheet(null), []);
  // Transient across the breakpoint too. `sheet` is only ever written while
  // the viewport is a phone's, and above the breakpoint nothing reads it — so
  // without this a sheet left up when a phone rotated to landscape would still
  // be "up" when it rotated back, and reappear over the terminal unasked.
  useEffect(() => {
    if (!isMobile) setSheet(null);
  }, [isMobile]);
  /** What the layout may become on this device — one group below the
   * breakpoint, since a split on a phone is two unreadable columns (§9). Read
   * by `useTaskLayout`, which shows a stored split folded and keeps the split
   * in storage, and by the three doors that offer Split, so all of them read
   * the same rule. */
  const env = useMemo<LayoutEnv>(() => ({ singleGroup: isMobile }), [isMobile]);
  const explorerPanel = useExplorerPanel();
  // What the Explorer and the read-only panes read (TASK-106). A task's
  // checkout when one is selected; at the composer, the project the draft is
  // for, so the panel browses the repository the prompt is about to be sent
  // to — as long as that project has a directory to browse. Memoised on the
  // two facts it is made of: the sections and panes key their view slots and
  // memos on its identity. The project is consulted only without a task, so a
  // project-list change does not rebuild a task's root.
  const composerProject = useComposerProject();
  const browsableProject = taskId ? null : composerProject?.initialPath ? composerProject : null;
  const browsableProjectId = browsableProject?.id;
  // A peer's project is browsed on the peer, and under a root of its own
  // (TASK-159.5): its `general` is not ours.
  const browsableMachine = browsableProject?.machine;
  const root = useMemo<RepoRoot | null>(
    () =>
      taskId
        ? resolving
          ? null
          : taskRoot(taskId)
        : browsableProjectId
          ? projectRoot(browsableProjectId, browsableMachine)
          : null,
    [taskId, resolving, browsableProjectId, browsableMachine],
  );
  // At the composer, the branch the chosen project's checkout is on (TASK-137):
  // what a task without a worktree runs on, and what one with a worktree
  // branches off unless the composer names a base ref. A task's own bar reads
  // its branch off the row instead, so this is not asked for one.
  const composerBranch = useRootBranch(taskId ? null : root);
  const explorerPlaceholder =
    !taskId && composerProject && !browsableProject
      ? `${composerProject.name} has no directory to browse.`
      : "Pick a task to see its files.";
  // The worktree the Explorer is browsing, when it is not the root's own
  // checkout (TASK-138.2): the rail's Changes count and Backlog item are that
  // worktree's, and "Review all" opens its diff. The Explorer asks the same
  // hook for its picker and sections; the choice lives in the view-state store
  // and the list in the query cache, so the two cannot disagree.
  //
  // Not polling (TASK-143): this is mounted whatever is on screen, and the
  // readers that show the list — the open Explorer, a worktree tab — poll for
  // it. It still does while a worktree is chosen, which the rail reads.
  const explorerWorktree = useExplorerWorktree(root, { poll: false });
  const explorerSections = useExplorerRail(explorerWorktree.browseRoot, explorerPanel.section);
  // The Explorer's section is per device and the Backlog one only exists for a
  // Backlog.md repository (TASK-85), so a user who left the panel on Backlog
  // and moved to a task without one would open onto a section whose rail item
  // is gone — nothing to click back out of.
  //
  // Read off the rail rather than re-derived from the same query: two
  // predicates over one `detected` disagreed about the undecided case, so with
  // no root — where the query is disabled and so never answers `false` — the
  // rail dropped the item while this went on showing the section, and the
  // panel was titled Backlog with nothing under it to close.
  //
  // The fallback is the first item offered rather than a fixed Changes: a
  // project browsed from the composer with a clean tree has no Changes item
  // (TASK-106), and falling back to it would strand the panel the same way.
  const explorerSection = explorerSections.some((s) => s.label === explorerPanel.section)
    ? explorerPanel.section
    : ((explorerSections[0]?.label as ExplorerSection | undefined) ?? "Changes");
  // A real layout for the selected root, persisted per root id, and held to
  // the device's policy on both sides of the store. A task's is keyed by its
  // id as it always was; the composer's project gets its own
  // (`project:<id>`), whose agent tab is the composer, so moving the draft to
  // another project swaps layouts exactly as moving between tasks does
  // (TASK-106). No root, no layout: the composer then stands alone.
  const { layout, setLayout, editLayout } = useTaskLayout(root ? rootId(root) : null, env);
  // Wrapped rather than passed straight through: picking a row or pressing a
  // `+` is the sheet's job done, and on a phone the sheet is what the
  // destination is behind.
  const selectTask = useCallback(
    (id: string) => {
      openTask(id);
      dismissSheet();
    },
    [openTask, dismissSheet],
  );
  const newTask = useCallback(
    (options?: { projectId?: string }) => {
      openComposer(options);
      dismissSheet();
    },
    [openComposer, dismissSheet],
  );
  const sidebar = useTaskSidebar({
    selectedTaskId: taskId,
    onSelectTask: selectTask,
    onNewTask: newTask,
  });
  // The shell's footer draws the Settings button; the dialog it opens is held
  // here, since it is the shell's chrome and belongs to no task.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Held here rather than left to `AppShell`'s own state, because the palette
  // toggles it and the palette is a sibling of the shell, not a child. Not
  // persisted: a task list hidden by a chord and still hidden after a reload
  // is the kind of state that has to be explained, and there is nowhere to.
  const [sidebarOpen, setSidebarOpen] = useState(true);
  /**
   * Every way either sidebar opens or closes goes through these two — the
   * strip's toggles, the Explorer's rail, and the palette's rows alike — so
   * the two devices' rules are stated once rather than at each door.
   *
   * On a desktop a sidebar is a column, and each keeps the state it always
   * had: the task list's is held here (not persisted — a list hidden by a
   * chord and still hidden after a reload is state with nowhere to explain
   * itself), the Explorer's in `explorerPanel`, which writes through to
   * localStorage.
   *
   * On a phone both are sheets over the main area, and the two collapse into
   * `sheet`: opening one closes the other because only one can be up, and
   * neither touches the persisted flag, so the Explorer the user has open on
   * their desktop is still open when they go back to it.
   */
  const changeSidebarOpen = useCallback(
    (next: boolean) => {
      if (isMobile) setSheet(next ? "tasks" : null);
      else setSidebarOpen(next);
    },
    [isMobile],
  );
  const setExplorerPanelOpen = explorerPanel.setOpen;
  const changeExplorerOpen = useCallback(
    (next: boolean) => {
      if (isMobile) setSheet(next ? "explorer" : null);
      else setExplorerPanelOpen(next);
    },
    [isMobile, setExplorerPanelOpen],
  );
  /** What each sidebar is doing on screen — the column's flag on a desktop,
   * the sheet on a phone — stated once, so the prop `AppShell` draws from and
   * the toggle the palette negates cannot disagree. */
  const tasksOpen = isMobile ? sheet === "tasks" : sidebarOpen;
  const explorerOpen = isMobile ? sheet === "explorer" : explorerPanel.open;
  /**
   * The last "take the caret" a keyboard command raised, and the tab it was
   * raised for (TASK-34).
   *
   * A counter passed down rather than a ref reached into: the pane that should
   * answer is decided by the layout the same render commits, and the two have
   * to arrive together — a pulse delivered before the layout moved would go to
   * whichever pane was in front a moment ago.
   *
   * Addressed to a *tab id* rather than to "whichever pane is in front now",
   * which is the same counter but latched: the pulse outlives the keystroke, so
   * every later layout change that moved a terminal into the front position —
   * a click on its tab, the tab in front being closed, §5.5's shell-tab prune —
   * would hand that pane the standing pulse and pull the caret out of whatever
   * the user was typing in. Only the tab the chord actually landed on ever sees
   * a non-zero number.
   */
  const [focusPulse, setFocusPulse] = useState<{ n: number; tabId: string } | null>(null);
  /** The same shape, for search (TASK-58): the strip's magnifier and the
   * palette's "Find in terminal" both reach a pane's search bar by addressing
   * its tab id. Only the pane the number names ever sees a non-zero one. */
  const [searchPulse, setSearchPulse] = useState<{ n: number; tabId: string } | null>(null);
  const requestSearch = useCallback((tabId: string) => {
    setSearchPulse((prev) => ({ n: (prev?.n ?? 0) + 1, tabId }));
  }, []);
  // A pulse lives for one commit. The pane it addresses answers in its own
  // effect, which runs before this one (children first), and then the number
  // comes down — so nothing is ever left *standing* for a pane mounted later
  // by a click to mistake for a request. That is what lets `usePulse` treat a
  // mount with a non-zero number as the rise it is: a chord onto a diff tab
  // mounts that pane in the same commit the pulse rises in, and a pane that
  // baselined itself to what it mounted with never took the caret.
  useEffect(() => {
    if (focusPulse) setFocusPulse(null);
  }, [focusPulse]);
  useEffect(() => {
    if (searchPulse) setSearchPulse(null);
  }, [searchPulse]);

  /**
   * The layout as of the last commit *and* of any write already issued, plus
   * the task it belongs to.
   *
   * `handleNewShell` is the one layout write that spans an await, and the
   * `layout` a closure captured before it is stale by the time the spawn
   * answers. Two presses on `+` inside one round trip capture the same
   * snapshot, so the second write lands a layout that never held the first
   * shell's tab — leaving a shell running with nothing on screen to close it
   * and nothing to reap it short of the task being suspended. Every write goes
   * through `applyLayout` so the ref is never behind one.
   *
   * The ref takes what the store returns rather than what was handed in: on a
   * phone the store folds a write to one group, and a ref holding the unfolded
   * layout would hand the next chord a split the screen does not show.
   *
   * Two doors, for the two kinds of write `useTaskLayout` distinguishes.
   * `applyLayout` takes a layout `TabArea` or the keymap built from the one on
   * screen; `reduceLayout` applies one of `layout-store`'s reductions to the
   * layout in *storage*, which on a phone is the desktop's split rather than
   * the fold — so the edits the shell makes of its own accord (a `?tab=` link,
   * a dead shell tab, a file opened from the Explorer) leave the split as they
   * found it.
   */
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const taskIdRef = useRef(taskId);
  taskIdRef.current = taskId;
  const applyLayout = useCallback(
    (next: TaskLayout) => {
      layoutRef.current = setLayout(next);
    },
    [setLayout],
  );
  const reduceLayout = useCallback(
    (fn: (stored: TaskLayout) => TaskLayout) => {
      layoutRef.current = editLayout(fn);
    },
    [editLayout],
  );

  // Only for the task header below — the sidebar projects its own labels. The
  // label is projected, not stored: an explicit rename, else the live
  // terminal title when it carries real content *and is unique*, else the
  // stable name. Claude Code sits on a bare "Claude Code" until it has a task,
  // so without this every agent task in the list reads identically — which is
  // the failure the projection exists to prevent (naming.ts).
  const displayNames = useMemo(() => taskDisplayNames(tasks), [tasks]);
  const selected = tasks.find((t) => t.id === taskId);
  // Whose load the rail's meters show (TASK-162): the machine of what is on
  // screen — the task's, or at the composer the chosen project's, where the
  // next task will run. Named in their cards once there are peers.
  const loadMachine = taskId ? selected?.machine : composerProject?.machine;
  const loadLabel = machineLabel(loadMachine, self, peers.length > 0);
  const { sendInput } = usePty();
  // The task's own address, as `useOpenTask` builds it: titled when the task is
  // in the list, the bare id (the whole address anyway) when it is not yet.
  const taskHref = taskId ? `/t/${selected ? buildTaskSlug(selected) : taskId}` : undefined;

  // The label the browser's tab shows. Set here rather than by the route, which
  // knows an id and not a title — and left unset, the tab reads a static
  // "CodeToaster" for every task, which is how the v1 session route's title
  // effect (TASK-21) is not simply dropped.
  const label = selected ? (displayNames.get(selected.id) ?? selected.title) : null;
  useEffect(() => {
    document.title = label ? `${label} — CodeToaster` : "CodeToaster";
  }, [label]);

  // What this task is running on, when that is worth saying (TASK-89.3). Only
  // when it is *not* claude: a badge on every task would say the same word on
  // every task and stop being read, and the whole point of it is that a pi or
  // a shell task behaves differently — no hooks, no resume — in ways the rest
  // of the chrome cannot explain on its own.
  //
  // The registry's label, falling back to the name the row carries: a task
  // outlives a `profiles.json` edit, so the name may be one nothing answers to
  // any more, and printing it is better than printing nothing. The task's own
  // machine's registry, since a peer's `profiles.json` is its own.
  const { data: profiles } = useProfiles(selected?.machine);
  const profileLabel =
    selected && selected.profile !== DEFAULT_PROFILE
      ? (profiles?.find((p) => p.name === selected.profile)?.label ?? selected.profile)
      : null;

  // Which task is on screen. It decides whether a notification is for the
  // terminal the user is already watching — and with nothing telling it, every
  // one of them rings.
  useEffect(() => {
    setViewedTask(taskId);
    return () => setViewedTask(null);
  }, [taskId, setViewedTask]);

  const handleOpenTab = useCallback(
    (descriptor: TabDescriptor, options?: OpenOptions) => {
      if (!layout) return;
      // An open from the Explorer *sheet* is permanent, whatever the Explorer
      // asked for. A preview tab earns its keep through the second click that
      // pins it, and here there is nothing for that click to land on: the
      // sheet closes on the first, unmounting the Explorer with it. Left as a
      // preview, the tab would be replaced in place by the next file the user
      // opened — a phone could never hold two Explorer-opened tabs at once.
      // Only the sheet's opens: a pane stepping a commit list previews on
      // purpose, and never has a sheet over it.
      const permanent = sheet === "explorer" && options?.preview;
      reduceLayout((current) =>
        openTab(current, descriptor, permanent ? { ...options, preview: false } : options),
      );
      // The Explorer opens tabs through here, and on a phone it is the sheet
      // sitting on top of the tab it just opened.
      dismissSheet();
    },
    [layout, reduceLayout, dismissSheet, sheet],
  );

  // ── ?tab= ─────────────────────────────────────────────────────────────────
  // Guarded by what was ensured rather than left to run again: `setLayout` and
  // the route's parameter clear are two separate state updates, so there is a
  // render in between where the layout has changed and the parameter has not,
  // and without the token that render would ensure a second time. `openTab` is
  // idempotent, so the cost would only be a redundant navigate — but the guard
  // is also what lets the same link be followed twice in a row: the token
  // clears when the parameter does, not when the tab closes.
  const ensuredRef = useRef<string | null>(null);
  const pendingLine = pendingPosition?.line;
  const pendingAnchor = pendingPosition?.anchor;
  useEffect(() => {
    if (!pendingTab || !taskId) {
      ensuredRef.current = null;
      return;
    }
    if (!layout) return;
    const token = `${taskId}:${pendingTab}:${pendingLine ?? ""}:${pendingAnchor ?? ""}`;
    if (ensuredRef.current === token) return;
    ensuredRef.current = token;

    // A key this build cannot open — an older link, or a hand-edited URL — is
    // dropped rather than being allowed to hold the parameter open forever.
    const keyed = descriptorFromKey(pendingTab);
    // A file tab lands where the link pointed. The heading is stamped as a new
    // request (TASK-124), so following the link again scrolls again.
    const descriptor =
      keyed?.kind === "file"
        ? {
            ...keyed,
            ...(pendingLine ? { line: pendingLine } : {}),
            ...(pendingAnchor ? { anchor: pendingAnchor, anchorAt: Date.now() } : {}),
          }
        : keyed;
    // Deliberately permanent, not preview: following a link is the user asking
    // for that tab by name, and a preview tab would be replaced by their next
    // click in the Explorer.
    if (descriptor) reduceLayout((current) => openTab(current, descriptor));
    onTabEnsured?.();
  }, [pendingTab, pendingLine, pendingAnchor, taskId, layout, reduceLayout, onTabEnsured]);

  // Having a ptyId is not the same as having somewhere to write. A PTY whose
  // process exited on its own is never removed from PtyManager — only `kill`
  // does that — so `TaskInfo.ptyId` stays non-null for the whole life of the
  // daemon while `Pty.write` silently drops everything. Testing the id alone
  // therefore passed for exactly the case this guard exists for.
  const ptyId = selected?.ptyId ?? null;
  const canDeliver = !!ptyId && !selected?.exited;

  // ── shell tabs ────────────────────────────────────────────────────────────

  // Through `layoutRef`, not the captured `layout`: this is the one layout
  // write that spans an await, and the snapshot it started from is stale by the
  // time the spawn answers (see `applyLayout` above).
  const handleNewShell = useCallback(async () => {
    if (!taskId || !layoutRef.current) return;
    const result = await openShell(taskId);
    // The failure already reached the user as a toast; there is simply no tab
    // to open. The commonest one by far is a 409 — the task was harvested while
    // the strip sat on screen saying otherwise.
    if (!result.ok) return;
    // The user can have moved to another task under the round trip, and the
    // ref now holds *that* task's layout. The shell belongs to the task that
    // was asked, so it must not be opened somewhere it would name a PTY the
    // layout's task does not hold — and it cannot simply be dropped either.
    // §5.5's reconciliation prunes *tabs*; nothing there reaps a PTY no tab
    // names, so an abandoned shell would go on running in the task's directory
    // until the next suspend, with nothing on screen to close it. Killed here
    // instead, through the same door the close gesture uses.
    if (!layoutRef.current || taskIdRef.current !== taskId) {
      void closeShell(taskId, result.value.ptyId);
      return;
    }
    reduceLayout((current) => openTab(current, { kind: "shell", ptyId: result.value.ptyId }));
  }, [taskId, openShell, closeShell, reduceLayout]);

  // Closing a shell tab is what kills its shell. Only from the close gesture:
  // a shell tab dropped by the reconciliation below names a PTY that is already
  // gone, and a DELETE for it would be a 404 and a toast about a terminal the
  // user never asked to close.
  const handleCloseTab = useCallback(
    (tab: TabState) => {
      if (!taskId || tab.descriptor.kind !== "shell") return;
      void closeShell(taskId, tab.descriptor.ptyId);
    },
    [taskId, closeShell],
  );

  // The keyboard's half of the tab strip (TASK-34). Mounted here because this
  // is where the three actions it drives already are, and given the same
  // handlers the strip's own controls get — so ⌘K X kills a shell exactly as
  // the X does, rather than by a second path that could drift from it.
  const pulseTab = useCallback((tabId: string) => {
    setFocusPulse((prev) => ({ n: (prev?.n ?? 0) + 1, tabId }));
  }, []);
  const keymap = useShellKeymap({
    // Through the ref, not the render's `layout`: `applyLayout` writes it
    // before `setLayout`, so two chords inside one commit still compose. The
    // comment on `layoutRef` above is about the same hazard.
    layout: () => layoutRef.current,
    env,
    onLayoutChange: applyLayout,
    onNewShell: taskId ? handleNewShell : undefined,
    onCloseTab: handleCloseTab,
    // Read off the ref for the same reason the layout is: `applyLayout` has
    // already written it, so the tab this names is the one the chord landed on
    // rather than the one that was in front before it.
    onFocusPane: () => {
      const tab = layoutRef.current ? activeTab(layoutRef.current) : null;
      if (tab) pulseTab(tab.id);
    },
    onTogglePalette: () => setPaletteOpen((prev) => !prev),
  });

  /**
   * Shell tabs whose PTY the client has been told is live. The layout is
   * per-device and persisted; the PTYs are not, and the two have to be
   * reconciled on the way back — §5.5's "shell tabs are not resumable", made
   * concrete below as: they are dropped, and the user is told.
   *
   * Held because the reconciliation acts on a PTY being *known dead*, never on
   * one being merely absent. A shell just opened is in the layout before any
   * broadcast has had to mention it, so pruning on absence would race a task
   * delta computed a moment before the spawn against the response that opened
   * the tab — and lose, by deleting the tab the user just asked for.
   *
   * A tab *restored from disk* is the other half of that, and it counts as
   * knowledge the moment the layout loads. Nothing is in flight for it — this
   * client did not spawn it — so its absence from `shellPtyIds` is evidence
   * rather than silence. Without seeding it here, a shell tab whose PTY died
   * while nothing was watching (a daemon restart, or a harvest the user then
   * resumed from the sidebar) would meet a task that is `live` again with the
   * ptyId in neither `seen` nor `shellPtyIds`, and neither rule would fire: the
   * tab would sit there for good, attached to nothing, and closing it would
   * DELETE a PTY the server has never heard of and raise an error toast.
   */
  const seenShellsRef = useRef<Set<string>>(new Set());
  const restoredForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!taskId || !layout || restoredForRef.current === taskId) return;
    restoredForRef.current = taskId;
    for (const tab of allTabs(layout)) {
      if (tab.descriptor.kind === "shell") seenShellsRef.current.add(tab.descriptor.ptyId);
    }
  }, [taskId, layout]);

  const lifecycle = selected?.lifecycle;
  const shellPtyIds = selected?.shellPtyIds;
  useEffect(() => {
    if (!taskId || !layout || !lifecycle || !shellPtyIds) return;
    for (const ptyId of shellPtyIds) seenShellsRef.current.add(ptyId);

    // Over the stored layout, not the one on screen: on a phone the screen
    // shows a fold of the desktop's split, and a prune written from the fold
    // would persist the fold along with it.
    let dropped = 0;
    reduceLayout((current) => {
      const pruned = reconcileShellTabs(current, { lifecycle, shellPtyIds }, seenShellsRef.current);
      dropped = allTabs(current).length - allTabs(pruned).length;
      return pruned;
    });
    if (dropped === 0) return;
    // Said out loud rather than done quietly: the user left a shell tab open
    // and it is not there any more, and a workspace that rearranges itself
    // without explanation reads as a bug.
    toast(dropped === 1 ? "Closed a shell tab" : `Closed ${dropped} shell tabs`, {
      description:
        lifecycle === "live"
          ? // A live task loses a shell when something killed it — this tab
            // closed in another browser, or the route called directly. A shell
            // that merely *exits* keeps its tab: the terminal is showing the
            // exit code, which is the one place the reason is written down.
            "That shell is no longer running."
          : "Shells are not resumable, so they do not survive a task being suspended.",
    });
  }, [taskId, layout, lifecycle, shellPtyIds, reduceLayout]);

  const handleSubmitReview = useCallback(
    (promptText: string): boolean => {
      // No terminal, no delivery. Said out loud so the caller keeps the review:
      // a task whose agent has exited cannot take the prompt, and silently
      // swallowing it while the comments were cleared threw the whole review
      // away with nothing to show for it.
      if (!canDeliver || !ptyId || !layout) return false;
      sendInput(ptyId, promptText);
      // The review has gone to the agent, so the agent is what the user wants
      // to be looking at.
      reduceLayout((current) => openTab(current, { kind: "agent" }));
      return true;
    },
    [canDeliver, ptyId, sendInput, layout, reduceLayout],
  );

  /** A review finished in a diff opened at the composer (TASK-106). There is
   * no agent yet to send it to, so it goes into the prompt the user is
   * writing — appended, never over what is there — and the composer's tab
   * comes to the front so the caret can follow it. The focus waits a frame:
   * the tab is hidden until the layout write commits, and a hidden textarea
   * cannot take the caret. */
  const submitReviewToComposer = useCallback(
    (text: string): boolean => {
      const existing = getComposerDraft().prompt;
      patchComposerDraft({ prompt: existing.trim() ? `${existing.trimEnd()}\n\n${text}` : text });
      reduceLayout((current) => openTab(current, { kind: "agent" }));
      requestAnimationFrame(() => document.getElementById(COMPOSER_PROMPT_ID)?.focus());
      return true;
    },
    [reduceLayout],
  );

  return (
    <>
      <AppShell
        {...sidebar}
        endpoint={loaded ? `:${location.port || "80"}` : "connecting…"}
        onOpenSettings={() => setSettingsOpen(true)}
        sidebarOpen={tasksOpen}
        onSidebarOpenChange={changeSidebarOpen}
        tabArea={
          layout
            ? ({ leading }) => (
                // The notice sits above the whole tab area rather than inside a
                // pane, because the decision is about the *checkout* and every
                // tab is looking at it — the diff, the file tree and the history
                // all read the same tree. Shown once for the same reason: a
                // split renders two agent panes and this is one question.
                <div className="flex h-full min-h-0 flex-col">
                  {/* Keyed by task, because the notice holds the "Later"
                      dismissal in its own state and the shell does not remount
                      when the route moves between tasks. Unkeyed, React would
                      reconcile the two into one component and a dismissal on
                      one task would silently swallow the next task's notice —
                      the one case where the user is never told their work
                      could not be restored. */}
                  {selected?.wipPending && <WipNotice key={selected.id} taskId={selected.id} />}
                  <TabArea
                  layout={layout}
                  onLayoutChange={applyLayout}
                  onNewShell={taskId ? handleNewShell : undefined}
                  onCloseTab={handleCloseTab}
                  // A project root's only terminal-kind tab is the composer,
                  // which has nothing to search.
                  onSearchTab={taskId ? (tab) => requestSearch(tab.id) : undefined}
                  // The pulse the focus chord raises, so a click on the agent
                  // tab lands the caret in its grid as the keyboard does.
                  onFocusTerminal={(tab) => pulseTab(tab.id)}
                  // At the composer the agent tab is the composer, and says so.
                  presentTab={taskId ? undefined : presentComposerTab}
                  env={env}
                  leading={leading}
                  renderPane={(tab, group, visible) => (
                    // Keyed by root *and* tab. The tab key alone was not enough:
                    // every task's agent tab keys as "agent", so switching tasks
                    // handed the same React position the same key and the same
                    // component type, and the previous task's terminal — grid,
                    // attachment and all — was reused for the next one.
                    //
                    // Within a task it is still the tab key that matters:
                    // `useViewState` binds its slot once, at mount, so switching
                    // from one file tab to another without a key would draw the
                    // second file's contents under the first file's scroll offset
                    // and toggles, and write them back to the first file's slot.
                    //
                    // A project root's panes key the same way under its root
                    // id (TASK-106), so the composer's tabs and a task's never
                    // share a component either.
                    <TabPane
                      key={`${rootId(root!)}:${tab.key}`}
                      root={root!}
                      // What a project root's agent tab shows: the composer.
                      agentContent={children}
                      tab={tab}
                      onOpenTab={handleOpenTab}
                      // No agent to deliver a review to at the composer, so it
                      // lands in the prompt being written instead.
                      onSubmitReview={
                        root!.kind === "task" ? handleSubmitReview : submitReviewToComposer
                      }
                      visible={visible}
                      // Where a file tab's links point (TASK-126). Only a task
                      // has a route that opens tabs; the composer's have none.
                      taskHref={taskHref}
                      // Whether this pane's group is the one the leader chords
                      // act on — what a terminal's search bar answers ⌘G for
                      // when the caret is nowhere near a terminal.
                      active={group.id === layout.activeGroupId}
                      // Named, not inferred from what is in front: `visible` is
                      // per-group and true for both panes of a split, and even
                      // narrowed to the active group it turns over for reasons
                      // that are not the keyboard — a click, a close, a prune —
                      // each of which would re-deliver the standing pulse. Tab
                      // ids are unique across the layout, so exactly one pane
                      // is handed a non-zero number and every other holds 0.
                      focusRequest={focusPulse?.tabId === tab.id ? focusPulse.n : 0}
                      // Addressed by tab id for the same reason the focus
                      // pulse is: a request latched to "whatever is in front"
                      // would open search in a pane the user merely clicked
                      // their way into later.
                      searchRequest={searchPulse?.tabId === tab.id ? searchPulse.n : 0}
                    />
                  )}
                  />
                </div>
              )
            : undefined
        }
        status={{
          state: selected ? taskStateOf(selected) : undefined,
          // Where you are, then what you are on: the two facts here that are
          // about the task rather than about the window, and the reason this
          // bar carries them at all (TASK-71). The sidebar shows the branch
          // too, but the sidebar can be closed and the status bar cannot.
          //
          // The path is left out when the task is sitting where we put it,
          // because that path is `~/.codetoaster/worktrees/<project>/<uuid>` —
          // a generated location that says nothing the branch beside it does
          // not say better, and spends the whole width of the bar saying it.
          // What the comparison *does* catch is the two disagreeing: an agent
          // that has cd'd out of its own checkout (§5.4) gets its path back,
          // which is the case where a path is worth reading.
          //
          // Against `worktreeCwd` and not `worktreePath`: a project pointing
          // below the toplevel puts the agent in a subdirectory of its checkout
          // (TASK-65), so those two are only equal for a project at the root —
          // and comparing the wrong one shows the generated path permanently
          // for every other project, while hiding it in exactly the case worth
          // reporting.
          //
          // Shortened for display, with the real one in its `title`, so nothing
          // elided is more than a hover away.
          //
          // The branch is drawn only when there is one. A task running in the
          // project's own directory has no checkout of ours and a detached head
          // has no branch, and neither is a blank worth a column.
          //
          // Read off the task and not off `worktree`, which is the *measurement*
          // and exists only for a checkout that is on disk. Taking it from there
          // left an evicted task saying nothing at all about where it is — no
          // branch, because nothing had been measured, and no path either,
          // because the rule above suppresses it — which is the state a task
          // spends most of its life in.
          items: selected
            ? [
                // First, ahead of where the task is: what it is running on
                // changes what the rest of the bar means.
                ...(profileLabel
                  ? [<Badge key="profile" tone="accent">{profileLabel}</Badge>]
                  : []),
                // A peer's task says which machine it is on (TASK-159.4): the
                // terminal, the paths and the branch below are all that
                // machine's, and nothing else on screen says so.
                ...(selected.machine ? [selected.machine] : []),
                ...(selected.cwd === selected.worktreeCwd
                  ? []
                  : [
                      <span key="cwd" title={selected.cwd}>
                        {pathLabel(
                          selected.cwd,
                          selected.machine === undefined ? home : homeOf(selected.machine),
                        )}
                      </span>,
                    ]),
                ...(selected.branch ? [selected.branch] : []),
                `${selected.size.cols}×${selected.size.rows}`,
                `${selected.clientCount} viewing`,
              ]
            : // The composer: the project checkout's branch, so a task about
              // to start from the wrong one is caught before it is sent. A
              // detached head says its short SHA here (a task's bar omits it).
              // "no task" only when there is nothing to say.
              composerBranch
              ? [composerBranch]
              : ["no task"],
        }}
        explorerSections={explorerSections}
        explorerRailFooter={<SystemLoad machine={loadMachine} label={loadLabel} />}
        explorerTab={explorerSection}
        onExplorerTabChange={explorerPanel.setSection}
        explorerOpen={explorerOpen}
        onExplorerOpenChange={changeExplorerOpen}
        explorer={
          <Explorer
            root={root}
            placeholder={explorerPlaceholder}
            section={explorerSection}
            backlogTab={explorerPanel.backlogTab}
            onBacklogTabChange={explorerPanel.setBacklogTab}
            onOpenTab={handleOpenTab}
          />
        }
        // No "Commit" button beside it: every route under `src/api/git.ts` is a
        // read-only GET, so there is nothing behind one.
        explorerFooter={
          // A project root at the composer has a layout too (TASK-106), so
          // "Review all" opens its working-tree diff as a tab there as well.
          explorerSection === "Changes" && layout ? (
            <Button
              variant="outline"
              className="flex-1"
              onClick={() =>
                handleOpenTab(withWorktree({ kind: "diffAll" }, explorerWorktree.chosen))
              }
            >
              Review all
            </Button>
          ) : undefined
        }
      >
        {/* Only drawn when there is no tab area — no root to hold a layout.
            With one, `children` is the project's agent tab instead. */}
        {children}
      </AppShell>
      {/* A sibling of the shell, not one of its children: `AppShell` renders
          `children` only on the branch where no `tabArea` was supplied, so a
          dialog passed through there would never mount on a task page — which
          is every page with a layout, and so every page the Settings button in
          the sidebar footer is reachable from. */}
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      {/* The same sibling, for the same reason. It is given the layout the
          render saw rather than the ref: a selection is one action from a
          settled screen, not a chord typed into an in-flight commit.

          Keyed by task, because the host holds the two confirmations — Close
          and Archive — and this shell does not remount when the route moves
          between tasks. Unkeyed, a confirmation opened on one task would
          still be standing when the URL named the next, and its Confirm would
          act on whichever task was then selected. */}
      <CommandPaletteHost
        key={taskId ?? "composer"}
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        taskId={taskId}
        root={root}
        presentTab={taskId ? undefined : presentComposerTab}
        layout={layout}
        env={env}
        onLayoutChange={applyLayout}
        // Every palette row that lands the user somewhere goes through the
        // same doors the sidebar and the Explorer use, so on a phone the sheet
        // the palette was opened over does not stay up over the destination.
        // The palette's own hooks would navigate just as well; they would not
        // know about the sheet.
        onSelectTask={selectTask}
        onNewTask={newTask}
        onFocusTab={(tabId) => {
          pulseTab(tabId);
          dismissSheet();
        }}
        onSearchTab={requestSearch}
        onOpenTab={handleOpenTab}
        runCommand={keymap.run}
        // Through the same two setters the visible toggles use, and negating
        // what is actually on screen: on a phone that is the sheet, not the
        // desktop flags, so the palette's row does not flip a value nothing is
        // drawing from.
        onToggleSidebar={() => changeSidebarOpen(!tasksOpen)}
        onToggleExplorer={() => changeExplorerOpen(!explorerOpen)}
      />
    </>
  );
}
