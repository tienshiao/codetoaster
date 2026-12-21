import { useCallback, useMemo, useRef, type ReactNode } from "react";
import {
  Bot,
  Cpu,
  FileDiff,
  Files,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  ListTodo,
  type LucideIcon,
} from "lucide-react";
import { PointMenu } from "@/frontend/components/v2/DropdownMenu";
import type { ExplorerRailItem } from "@/frontend/components/v2/ExplorerRail";
import { Select } from "@/frontend/components/v2/Select";
import { BacklogSection } from "@/frontend/components/BacklogSection";
import { ProcessesSection } from "@/frontend/components/ProcessesSection";
import { SubagentsSection } from "@/frontend/components/SubagentsSection";
import {
  ExplorerError,
  ExplorerLoading,
  ExplorerNote,
} from "@/frontend/components/explorer-notes";
import { FileTree as DiffFileTree } from "@/frontend/components/diff/FileTree";
import { FileTree as WorkspaceFileTree } from "@/frontend/components/file/FileTree";
import { CommitList } from "@/frontend/components/git/CommitList";
import { RefSidebar, type RefSidebarHeadExpanded } from "@/frontend/components/git/RefSidebar";
import { useBacklog } from "@/frontend/hooks/use-backlog";
import { useSubagents } from "@/frontend/hooks/use-subagents";
import { runningCount } from "@/frontend/utils/subagents";
import { useGitHistory } from "@/frontend/hooks/use-git-history";
import { useRevealMenu } from "@/frontend/hooks/use-reveal";
import { useTaskDiff } from "@/frontend/hooks/use-task-diff";
import { useIgnoredTree, useTaskFiles } from "@/frontend/hooks/use-task-files";
import { useViewState } from "@/frontend/hooks/use-view-state";
import {
  useExplorerWorktree,
  worktreeLabel,
  type ExplorerWorktree,
} from "@/frontend/hooks/use-worktrees";
import { useChangePulses } from "@/frontend/change-pulse-store";
import {
  EXPLORER_SECTIONS,
  type BacklogTab,
  type ExplorerSection,
} from "@/frontend/explorer-store";
import { withWorktree, type OpenOptions, type TabDescriptor } from "@/frontend/layout-store";
import { baseRoot, rootId, type RepoRoot } from "@/frontend/repo-root";
import { getViewState, setViewField, viewRef } from "@/frontend/view-state-store";

/**
 * The Explorer's body (§7.1): the five sections that live in the right-hand
 * panel.
 *
 * This is the body and not the chrome. `AppShell` owns the rail, the panel
 * itself, the title band and the footer slot; what arrives here is one section
 * at a time, already chosen.
 *
 * Every section is a tree that already exists — the diff tree, the file tree,
 * the commit graph, the ref sidebar — hosted rather than rebuilt, which is why
 * the only thing this file adds to them is preview/pin and a descriptor. And
 * a selection is a *tab*, not a pane below the tree: that is what makes two
 * files, or a commit and the working tree, comparable side by side.
 *
 * It reads a `RepoRoot`: a task's checkout, or at the composer — before there
 * is a task — the chosen project's directory (TASK-106). The sections neither
 * know nor care which; the prefix and the cache identity come from the root.
 */

const SECTION_ICONS: Record<ExplorerSection, LucideIcon> = {
  Changes: FileDiff,
  Files: Files,
  History: GitCommitHorizontal,
  Refs: GitBranch,
  Backlog: ListTodo,
  Processes: Cpu,
  Subagents: Bot,
};

/**
 * The rail's items for a root. The glyphs are the ones the tab kinds each
 * section opens already use, so a rail icon and the tab it produces read as
 * the same thing — and the changed-file count rides the rail rather than the
 * panel header precisely so it still reads with the panel shut.
 *
 * Backlog is *absent* rather than disabled when the repository is not a
 * Backlog.md one (TASK-85): a permanently greyed rail item is a promise about a
 * feature this repository will never have, and the rail is four icons tall.
 *
 * Changes follows the same rule for a project root (TASK-106). A task always
 * has it — the task exists to change the tree, and "No changes." is news
 * there — but a project browsed from the composer is usually clean, and an
 * item that always opens onto nothing is the same false promise.
 *
 * `section` is the section the panel is showing, and it is what decides the
 * undecided case — a query has no answer while it is in flight, and never
 * gets one with no root at all. Dropping an item on `undefined` therefore
 * stranded a stored section with no rail item to click back out of, while the
 * panel's title went on naming it; keeping it on `undefined` would flash an
 * item onto every repository that turns out not to have it. So while the
 * answer is out the item survives exactly as long as it is the section
 * showing, which is neither.
 */
export function useExplorerRail(
  root: RepoRoot | null,
  section?: ExplorerSection,
): ExplorerRailItem[] {
  // The count only, so no tokens: see `TaskDiffOptions.tokens`.
  const { data } = useTaskDiff(root, { tokens: false });
  const count = data?.length;
  const backlog = useBacklog(root).data?.detected ?? section === "Backlog";
  // By the base root: a project's worktree is browsed from the composer too.
  const changes =
    root == null ||
    baseRoot(root).kind !== "project" ||
    (count === undefined ? section === "Changes" : count > 0);
  // Processes are a task's: a project browsed from the composer has no
  // terminal for anything to run under (TASK-138.1). Kept while it is the
  // section showing, for the reason `section` is consulted at all. A worktree
  // being browsed is still the task's, and its processes are the task's
  // (TASK-138.2).
  const processes = (root != null && baseRoot(root).kind === "task") || section === "Processes";
  // Subagents (TASK-173) are a task's too, and appear once it has any: most
  // tasks never fan out, and an item that always opens onto "No subagents" is
  // the false promise Backlog's rule avoids. The count is how many are
  // running, on the rail so it reads with the panel shut. A browsed worktree
  // is still the task's, so the list is asked of the base root.
  const subagentRoot = root != null && baseRoot(root).kind === "task" ? baseRoot(root) : null;
  const agents = useSubagents(subagentRoot).data?.agents;
  const subagents = (agents?.length ?? 0) > 0 || section === "Subagents";
  const running = runningCount(agents);
  return useMemo(
    () =>
      EXPLORER_SECTIONS.filter(
        (label) =>
          (label !== "Backlog" || backlog) &&
          (label !== "Changes" || changes) &&
          (label !== "Processes" || processes) &&
          (label !== "Subagents" || subagents),
      ).map((label) => ({
        label,
        icon: SECTION_ICONS[label],
        count: label === "Changes" ? count : label === "Subagents" ? running : undefined,
      })),
    [count, backlog, changes, processes, subagents, running],
  );
}

export interface ExplorerProps {
  /** The task or project being browsed. Null when there is nothing to browse:
   * no task selected and no project with a directory. The sections read the
   * worktree chosen in the picker instead, when one is (TASK-138.2). */
  root: RepoRoot | null;
  /** Shown in place of the sections while `root` is null. */
  placeholder: string;
  section: ExplorerSection;
  /** The Backlog section's Open/Closed split, held by the panel so it survives
   * the section being unmounted (TASK-85). */
  backlogTab: BacklogTab;
  onBacklogTabChange: (tab: BacklogTab) => void;
  /** Opening a tab is the layout's business; the Explorer only says what. */
  onOpenTab: (descriptor: TabDescriptor, options?: OpenOptions) => void;
}

export function Explorer({
  root,
  placeholder,
  section,
  backlogTab,
  onBacklogTabChange,
  onOpenTab,
}: ExplorerProps): ReactNode {
  // Which of the repository's worktrees the sections read (TASK-138.2). Every
  // tab opened from them while one is chosen is rooted at it, stamped here
  // rather than in each section so no `open` call can forget.
  const worktree = useExplorerWorktree(root);
  const chosen = worktree.chosen;
  const openTab = useCallback(
    (descriptor: TabDescriptor, options?: OpenOptions) =>
      onOpenTab(withWorktree(descriptor, chosen), options),
    [onOpenTab, chosen],
  );
  const preview = usePreviewOpen(openTab);
  // Subagent tabs are the task's whatever worktree is chosen, so they open
  // through the unstamped `onOpenTab`.
  const subagentPreview = usePreviewOpen(onOpenTab);

  if (root == null) {
    return (
      <div className="grid h-full place-items-center px-3 text-center text-xs text-subtle-foreground">
        {placeholder}
      </div>
    );
  }

  // Processes are the task's whatever is being browsed, so they neither read
  // the chosen worktree nor show the picker.
  if (section === "Processes") return <ProcessesSection root={root} />;
  if (section === "Subagents") return <SubagentsSection root={baseRoot(root)} {...subagentPreview} />;

  // One tree whether or not the picker shows: the list arrives after the
  // first render and a subagent can add a worktree at any poll, and wrapping
  // the section only then would remount it, dropping its local state.
  return (
    <div className="flex h-full min-h-0 flex-col">
      {worktree.worktrees.length > 0 && <WorktreePicker root={root} worktree={worktree} />}
      <div className="min-h-0 flex-1">
        <SectionBody
          section={section}
          root={worktree.browseRoot ?? root}
          preview={preview}
          onOpenTab={openTab}
          backlogTab={backlogTab}
          onBacklogTabChange={onBacklogTabChange}
        />
      </div>
    </div>
  );
}

function SectionBody({
  section,
  root,
  preview,
  onOpenTab,
  backlogTab,
  onBacklogTabChange,
}: {
  section: Exclude<ExplorerSection, "Processes" | "Subagents">;
  root: RepoRoot;
  preview: PreviewOpen;
  onOpenTab: (descriptor: TabDescriptor, options?: OpenOptions) => void;
  backlogTab: BacklogTab;
  onBacklogTabChange: (tab: BacklogTab) => void;
}): ReactNode {
  // One section at a time: the others are unmounted, not hidden. That is what
  // lets each hold its own queries without four sections' worth of git running
  // for a panel showing one of them.
  switch (section) {
    case "Changes":
      return <ChangesSection root={root} {...preview} />;
    case "Files":
      return <FilesSection root={root} {...preview} />;
    case "History":
      return <HistorySection root={root} onOpenTab={onOpenTab} {...preview} />;
    case "Refs":
      return <RefsSection root={root} {...preview} />;
    case "Backlog":
      return (
        <BacklogSection
          root={root}
          backlogTab={backlogTab}
          onBacklogTabChange={onBacklogTabChange}
          {...preview}
        />
      );
  }
}

// ── worktree picker (TASK-138.2) ────────────────────────────────────────────

/**
 * Which of the repository's worktrees the sections read, shown only when
 * there is more than one. Each is named by its branch (a short SHA when
 * detached) and its directory, unless the branch already names the directory
 * (`worktreeLabel`), the root's own checkout marked, since a subagent's
 * worktree is usually on a branch named after the task.
 */
function WorktreePicker({ root, worktree }: { root: RepoRoot; worktree: ExplorerWorktree }) {
  const own = root.kind === "task" ? "this task" : "this checkout";
  const options = useMemo(
    () =>
      worktree.worktrees.map((w) => ({
        value: w.path,
        label: w.current ? `${worktreeLabel(w)} (${own})` : worktreeLabel(w),
      })),
    [worktree.worktrees, own],
  );
  const current = worktree.worktrees.find((w) => w.current)?.path ?? "";
  const value = worktree.chosen ?? current;
  return (
    <div className="flex flex-none items-center border-b border-border px-2 py-1.5">
      <Select
        aria-label="Worktree"
        icon={FolderGit2}
        size="sm"
        className="w-full min-w-0"
        options={options}
        value={value}
        onValueChange={(path) => worktree.choose(path || null)}
        title={worktree.chosen ?? undefined}
      />
    </div>
  );
}

// ── preview / pin ───────────────────────────────────────────────────────────

interface PreviewOpen {
  open: (descriptor: TabDescriptor) => void;
  handlers: { onClick: () => void; onDoubleClick: () => void };
}

/**
 * VSCode's preview tab, over trees that only know how to be single-clicked
 * (§7.2). A click opens an italic tab the next click replaces; the
 * double-click that follows re-opens the same descriptor as permanent, which
 * is how `openTab` pins it.
 *
 * The claim flag is what keeps a double-clicked *directory* from pinning
 * whatever file was opened before it: the row's handler runs before the
 * wrapper's, so a click that opened nothing is visible here as an unclaimed
 * one, and it clears the pending descriptor.
 */
function usePreviewOpen(onOpenTab: (d: TabDescriptor, o?: OpenOptions) => void): PreviewOpen {
  const pending = useRef<TabDescriptor | null>(null);
  const claimed = useRef(false);

  const open = useCallback(
    (descriptor: TabDescriptor) => {
      pending.current = descriptor;
      claimed.current = true;
      onOpenTab(descriptor, { preview: true });
    },
    [onOpenTab],
  );

  const handlers = useMemo(
    () => ({
      onClick: () => {
        if (!claimed.current) pending.current = null;
        claimed.current = false;
      },
      onDoubleClick: () => {
        if (pending.current) onOpenTab(pending.current);
      },
    }),
    [onOpenTab],
  );

  return { open, handlers };
}

type SectionProps = PreviewOpen & { root: RepoRoot };

// ── sections ────────────────────────────────────────────────────────────────

// A section maps a row to a descriptor and hands it to `open`; nothing here
// checks whether that descriptor is already open, because `openTab` focuses the
// tab with a matching `tabKey` rather than opening a second one.

function ChangesSection({ root, open, handlers }: SectionProps) {
  const { data, isLoading, error, refetch } = useTaskDiff(root);
  const view = useMemo(() => viewRef(rootId(root), "explorer"), [root]);
  const [selectedFile, setSelectedFile] = useViewState("explorer", view, "changesSelectedFile");
  const [collapsedPaths, setCollapsedPaths] = useViewState(
    "explorer",
    view,
    "changesCollapsedPaths",
  );

  const totals = useMemo(() => {
    const files = data ?? [];
    return {
      additions: files.reduce((sum, f) => sum + f.additions, 0),
      deletions: files.reduce((sum, f) => sum + f.deletions, 0),
    };
  }, [data]);
  const revealMenu = useRevealMenu(root);
  // Here and not in the tree, so the baseline is the section's mount: the tree
  // is replaced by "No changes." and back as the diff empties and fills.
  const changeFlash = useChangePulses(rootId(root));

  if (isLoading) return <ExplorerLoading>Loading changes…</ExplorerLoading>;

  if (error) {
    return (
      <ExplorerError onRetry={() => refetch()}>
        {error instanceof Error ? error.message : String(error)}
      </ExplorerError>
    );
  }

  if (!data || data.length === 0) return <ExplorerNote>No changes.</ExplorerNote>;

  return (
    <>
      <div className="flex h-full min-h-0 flex-col" {...handlers}>
        <DiffFileTree
          className="border-r-0"
          files={data}
          selectedFile={selectedFile}
          onSelectFile={(path) => {
            setSelectedFile(path);
            open({ kind: "diff", path });
          }}
          totalAdditions={totals.additions}
          totalDeletions={totals.deletions}
          collapsedPaths={collapsedPaths}
          onCollapsedPathsChange={setCollapsedPaths}
          onRowContextMenu={revealMenu.onContextMenu}
          changeFlash={changeFlash}
        />
      </div>
      {/* Beside the tree rather than inside it: React events cross a portal,
          and a click on a menu row is not a click the preview/pin pair should
          hear. */}
      <PointMenu {...revealMenu.menu} />
    </>
  );
}

function FilesSection({ root, open, handlers }: SectionProps) {
  const { data, isLoading, error, refetch } = useTaskFiles(root);
  // The `files` slot, shared with the tree v1's file route still draws: it is
  // the same tree over the same working copy, so a directory collapsed in one
  // has no business springing open in the other.
  const view = useMemo(() => viewRef(rootId(root), "files"), [root]);
  const [selectedFile, setSelectedFile] = useViewState("files", view, "selectedFile");
  const [expandedPaths, setExpandedPaths] = useViewState("files", view, "expandedPaths");
  // The listing stops at an ignored directory; what is inside one arrives as
  // it is expanded (TASK-130).
  const tree = useIgnoredTree(root, data?.files, expandedPaths);
  const revealMenu = useRevealMenu(root);
  const changeFlash = useChangePulses(rootId(root));

  if (isLoading) return <ExplorerLoading>Loading files…</ExplorerLoading>;

  if (error) {
    return (
      <ExplorerError onRetry={() => refetch()}>
        {error instanceof Error ? error.message : String(error)}
      </ExplorerError>
    );
  }

  if (tree.files.length === 0) return <ExplorerNote>No files.</ExplorerNote>;

  return (
    <>
      <div className="flex h-full min-h-0 flex-col" {...handlers}>
        <WorkspaceFileTree
          className="border-r-0"
          files={tree.files}
          selectedFile={selectedFile}
          onSelectFile={(path) => {
            setSelectedFile(path);
            open({ kind: "file", path });
          }}
          expandedPaths={expandedPaths}
          onExpandedPathsChange={setExpandedPaths}
          unloadedDirs={tree.unloaded}
          notes={tree.notes}
          onRowContextMenu={revealMenu.onContextMenu}
          changeFlash={changeFlash}
        />
      </div>
      <PointMenu {...revealMenu.menu} />
    </>
  );
}

function HistorySection({
  root,
  open,
  handlers,
  onOpenTab,
}: SectionProps & { onOpenTab: (d: TabDescriptor, o?: OpenOptions) => void }) {
  const view = useMemo(() => viewRef(rootId(root), "explorer"), [root]);
  const openCommit = useCallback((sha: string) => open({ kind: "commit", sha }), [open]);
  const { logQuery, refsQuery, refSets, commits, pendingRefSha } = useGitHistory(root, openCommit);

  if (logQuery.isLoading) return <ExplorerLoading>Loading history…</ExplorerLoading>;

  if (logQuery.error) {
    return (
      <ExplorerError onRetry={() => logQuery.refetch()}>
        {logQuery.error instanceof Error ? logQuery.error.message : String(logQuery.error)}
      </ExplorerError>
    );
  }

  if (commits.length === 0) return <ExplorerNote>No commits.</ExplorerNote>;

  return (
    <div className="flex h-full min-h-0 flex-col" {...handlers}>
      {/* Refs failed but the log succeeded: surface it without blanking the
          section — only the decorations and the HEAD default are missing. */}
      {refsQuery.error && (
        <ExplorerNote>Could not load branch/tag refs — decorations are missing.</ExplorerNote>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <CommitList
          // 272px of panel: the author and sha columns would leave the commit
          // message no width at all, and they are both in the tab a row opens.
          compact
          commits={commits}
          // No row is "the" selection: picking one opens a tab rather than
          // filling a pane, so the graph has nothing to stay highlighted for.
          selectedSha={undefined}
          onSelect={openCommit}
          hasMore={logQuery.hasNextPage ?? false}
          isFetchingNextPage={logQuery.isFetchingNextPage}
          // Paused while a ref-seek (fetchUntil) is in flight so the two append
          // paths can't compute pages from the same cursor.
          onLoadMore={() => {
            if (!pendingRefSha) logQuery.fetchNextPage();
          }}
          refSets={refSets}
          // Permanent, not preview: the working-tree diff is a destination, not
          // a row the user arrows through.
          onLocalChanges={() => onOpenTab({ kind: "diffAll" })}
          initialScrollTop={getViewState("explorer", view).commitsScrollTop}
          onScrollTopChange={(top) => setViewField("explorer", view, "commitsScrollTop", top)}
        />
      </div>
    </div>
  );
}

function RefsSection({ root, open, handlers }: SectionProps) {
  const view = useMemo(() => viewRef(rootId(root), "explorer"), [root]);
  const openCommit = useCallback((sha: string) => open({ kind: "commit", sha }), [open]);
  // The same hook the History section holds. react-query dedupes the log and
  // refs queries by key, so two sections asking for them is one fetch — and
  // only one of the two is ever mounted anyway.
  const { refsQuery, pendingRefSha, selectRef } = useGitHistory(root, openCommit);

  const [refsClosedSections, setRefsClosedSections] = useViewState(
    "explorer",
    view,
    "refsClosedSections",
  );
  const [refsExpanded, setRefsExpanded] = useViewState("explorer", view, "refsExpanded");

  // Read/write handle rather than a value: RefSidebar's HEAD-reveal effect has
  // to read and write this synchronously, so it runs once per HEAD value and
  // not once per remount — which would undo a user's collapse of HEAD's
  // ancestor folders on every section switch.
  const headExpanded = useMemo<RefSidebarHeadExpanded>(
    () => ({
      get: () => getViewState("explorer", view).refsHeadExpandedFor,
      set: (branch) => setViewField("explorer", view, "refsHeadExpandedFor", branch),
    }),
    [view],
  );

  if (refsQuery.isLoading) return <ExplorerLoading>Loading refs…</ExplorerLoading>;

  return (
    <div className="flex h-full min-h-0 flex-col" {...handlers}>
      {/* `selectRef`, not `open` directly: a ref below the loaded log window
          has to be paged in before there is a commit to show, and `selectRef`
          is what does the seek. The pin bookkeeping still rides along because
          it hangs off the `onSelect` handed to `useGitHistory` — which runs
          synchronously inside the click for an already-loaded ref, and for a
          paged-in one the user is watching a spinner rather than
          double-clicking. */}
      <RefSidebar
        className="w-full border-r-0"
        refs={refsQuery.data}
        refsError={!!refsQuery.error}
        onSelectRef={selectRef}
        pendingSha={pendingRefSha}
        closedSections={refsClosedSections}
        onClosedSectionsChange={setRefsClosedSections}
        refsExpanded={refsExpanded}
        onRefsExpandedChange={setRefsExpanded}
        headExpanded={headExpanded}
      />
    </div>
  );
}

// The empty/loading/error states the sections share live in
// `explorer-notes.tsx`, so a section in a file of its own can reach them
// without importing this one back.
