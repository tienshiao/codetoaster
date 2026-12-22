import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { FilterInput, SectionLabel, StatusDot } from "@/frontend/components/v2";
import { ExplorerError, ExplorerLoading, ExplorerNote } from "@/frontend/components/explorer-notes";
import { basename } from "@/frontend/components/tabs/tab-labels";
import { useSubagents } from "@/frontend/hooks/use-subagents";
import { useViewState } from "@/frontend/hooks/use-view-state";
import { cn } from "@/frontend/lib/utils";
import type { TabDescriptor } from "@/frontend/layout-store";
import { rootId, type RepoRoot } from "@/frontend/repo-root";
import { STATUS_DOT, subagentGroups, subagentLabel, type SubagentGroup } from "@/frontend/utils/subagents";
import { absoluteTime, ago } from "@/frontend/utils/taskTimes";
import { viewRef } from "@/frontend/view-state-store";
import type { SubagentInfo } from "@/types/subagents";

/**
 * The Explorer's Subagents section (TASK-173): the subagents the task's agent
 * launched, each with whether it is still running.
 *
 * Beside Processes and not inside it: a subagent runs inside its parent's
 * `claude` process, so it never shows up as a process of its own. A row opens
 * the subagent's conversation as a tab — previewed on a click, pinned on a
 * double-click, like every other section.
 *
 * A conversation keeps every subagent it ever launched, and one that hands out
 * tickets all day launches many (TASK-175). So what is running comes first,
 * nested agents fold under the one that started them, and only the latest
 * finished ones show until asked for.
 *
 * Nothing polls. The list refetches when a `subagents` frame says one of them
 * wrote or the agent's state moved.
 */

/** How many finished groups show before the rest are asked for. */
const RECENT = 10;
/** Past this many agents the list has a filter. */
const FILTER_FROM = 8;
/** How often the ages are written again when nothing else redraws the list. */
const AGE_MS = 15_000;

/** What Claude Code calls a worktree it makes for an agent. */
const GENERATED_WORKTREE = /^agent-[0-9a-f]+$/;

export function SubagentsSection({
  root,
  open,
  handlers,
}: {
  root: RepoRoot;
  open: (descriptor: TabDescriptor) => void;
  handlers: { onClick: () => void; onDoubleClick: () => void };
}) {
  const { data, isLoading, error, refetch } = useSubagents(root);
  const view = useMemo(() => viewRef(rootId(root), "explorer"), [root]);
  const [storedFilter, setFilter] = useViewState("explorer", view, "subagentsFilter");
  const [opened, setOpened] = useViewState("explorer", view, "subagentsOpen");
  const [all, setAll] = useViewState("explorer", view, "subagentsAll");
  // Persisted values come back unchecked; a non-string is a corrupt entry.
  const filter = typeof storedFilter === "string" ? storedFilter : "";
  const filtering = filter.trim() !== "";
  const { running, finished } = useMemo(() => subagentGroups(data?.agents ?? [], filter), [data, filter]);
  const now = useNow(AGE_MS);

  if (root.kind !== "task") return <ExplorerNote>Subagents belong to a task.</ExplorerNote>;
  if (isLoading) return <ExplorerLoading>Reading subagents…</ExplorerLoading>;
  if (error && !data) {
    return (
      <ExplorerError onRetry={() => refetch()}>
        {error instanceof Error ? error.message : String(error)}
      </ExplorerError>
    );
  }
  if (!data) return null;
  if (data.agents.length === 0) return <ExplorerNote>No subagents in this conversation.</ExplorerNote>;

  // A filter searches everything, so it shows everything it found.
  const older = filtering ? 0 : Math.max(0, finished.length - RECENT);
  const shown = older > 0 && !all ? finished.slice(0, RECENT) : finished;

  const draw = (group: SubagentGroup) => {
    const { agent, nested } = group;
    // A filter may have matched a nested agent, so it opens what it kept.
    const isOpen = filtering || (opened.get(agent.id) ?? group.nestedRunning);
    const rowProps = { now, onOpen: open };
    return (
      <div key={agent.id}>
        <SubagentRow
          {...rowProps}
          agent={agent}
          depth={0}
          nested={nested.length}
          isOpen={isOpen}
          // Under a filter every group is open, so there is nothing to fold.
          onToggle={
            nested.length > 0 && !filtering
              ? () => setOpened((current) => new Map(current).set(agent.id, !isOpen))
              : undefined
          }
        />
        {isOpen
          ? nested.map((row) => <SubagentRow key={row.agent.id} {...rowProps} agent={row.agent} depth={row.depth} />)
          : null}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col" {...handlers}>
      {data.agents.length > FILTER_FROM || filtering ? (
        <div
          className="flex-none px-2 pt-2 pb-1"
          onKeyDown={(e) => {
            if (e.key === "Escape" && filter) {
              e.stopPropagation();
              setFilter("");
            }
          }}
        >
          <FilterInput
            placeholder="Filter subagents"
            shortcut={null}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto py-1" role="tree" aria-label="Subagents">
        {running.map(draw)}
        {finished.length > 0 && running.length > 0 ? <SectionLabel>Finished</SectionLabel> : null}
        {shown.map(draw)}
        {older > 0 ? (
          <button
            type="button"
            onClick={() => setAll(!all)}
            className="flex h-row w-full items-center px-2 text-left text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            {all ? "Show only the latest" : `Show ${older} older`}
          </button>
        ) : null}
        {running.length + finished.length === 0 ? <ExplorerNote>No matching subagents.</ExplorerNote> : null}
      </div>
    </div>
  );
}

/** The time, read again on every render and at least every `ms`. */
function useNow(ms: number): number {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return Date.now();
}

function SubagentRow({
  agent,
  depth,
  now,
  nested = 0,
  isOpen = false,
  onToggle,
  onOpen,
}: {
  agent: SubagentInfo;
  depth: number;
  now: number;
  /** How many agents are folded under this one. */
  nested?: number;
  isOpen?: boolean;
  onToggle?: () => void;
  onOpen: (descriptor: TabDescriptor) => void;
}) {
  const label = subagentLabel(agent);
  const isRunning = agent.status === "running";
  const detail = [agent.agentType, agent.workflowId ? `workflow ${agent.workflowId}` : null]
    .filter(Boolean)
    .join(" · ");
  const when = isRunning ? `started ${absoluteTime(agent.startedAt)}` : `last wrote ${absoluteTime(agent.updatedAt)}`;
  // A generated name is an id: it would take the description's room to say
  // nothing. The tooltip and the filter still know it.
  const name = agent.worktreePath ? basename(agent.worktreePath) : null;
  const worktree = name && !GENERATED_WORKTREE.test(name) ? name : null;
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={nested > 0 ? isOpen : undefined}
      data-agent-id={agent.id}
      // The same 12px-per-level indent as the file trees, off the same gutter.
      style={{ paddingLeft: 4 + depth * 12 }}
      className="flex h-row w-full min-w-0 items-center pr-2 hover:bg-hover"
    >
      {onToggle ? (
        <button
          type="button"
          aria-label={`${isOpen ? "Fold" : "Unfold"} ${label}`}
          onClick={onToggle}
          className="flex h-full w-4 flex-none items-center justify-center text-subtle-foreground hover:text-foreground"
        >
          <Chevron className="size-3" />
        </button>
      ) : (
        <span className="w-4 flex-none" />
      )}
      <button
        type="button"
        onClick={() => onOpen({ kind: "subagent", agentId: agent.id, label })}
        title={[label, detail, agent.worktreePath, when, agent.id].filter(Boolean).join("\n")}
        className="flex h-full min-w-0 flex-1 items-center gap-2 pl-1 text-left"
      >
        <StatusDot state={STATUS_DOT[agent.status]} title={agent.status} />
        <span className="min-w-[40%] flex-1 truncate text-xs text-foreground">{label}</span>
        {nested > 0 && !isOpen ? <Detail title={`${nested} nested`}>+{nested}</Detail> : null}
        {worktree ? <Detail shrinks>@{worktree}</Detail> : null}
        {/* The type nearly every agent has says nothing about this one; the
            tooltip and the tab's header still give it. */}
        {agent.agentType && agent.agentType !== label && agent.agentType !== "general-purpose" ? (
          <Detail shrinks>{agent.agentType}</Detail>
        ) : null}
        <Detail>{ago(isRunning ? agent.startedAt : agent.updatedAt, now)}</Detail>
      </button>
    </div>
  );
}

/** A row's trailing detail. One that `shrinks` gives way to the label in a
 * narrow panel; a count or an age is short and stays whole. */
function Detail({ title, shrinks = false, children }: { title?: string; shrinks?: boolean; children: ReactNode }) {
  return (
    <span
      title={title}
      className={cn(
        "max-w-[35%] truncate font-mono text-micro tracking-mono text-subtle-foreground",
        shrinks ? "min-w-0 shrink" : "flex-none",
      )}
    >
      {children}
    </span>
  );
}
