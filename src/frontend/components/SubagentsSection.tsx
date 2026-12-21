import { useMemo } from "react";
import { StatusDot } from "@/frontend/components/v2";
import { ExplorerError, ExplorerLoading, ExplorerNote } from "@/frontend/components/explorer-notes";
import { basename } from "@/frontend/components/tabs/tab-labels";
import { useSubagents } from "@/frontend/hooks/use-subagents";
import type { TabDescriptor } from "@/frontend/layout-store";
import type { RepoRoot } from "@/frontend/repo-root";
import { STATUS_DOT, subagentLabel, subagentTree } from "@/frontend/utils/subagents";
import type { SubagentInfo } from "@/types/subagents";

/**
 * The Explorer's Subagents section (TASK-173): the subagents the task's agent
 * launched, as a tree, each with whether it is still running.
 *
 * Beside Processes and not inside it: a subagent runs inside its parent's
 * `claude` process, so it never shows up as a process of its own. A row opens
 * the subagent's conversation as a tab — previewed on a click, pinned on a
 * double-click, like every other section.
 *
 * Nothing polls. The list refetches when a `subagents` frame says one of them
 * wrote or the agent's state moved.
 */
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
  const rows = useMemo(() => subagentTree(data?.agents ?? []), [data]);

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
  if (rows.length === 0) return <ExplorerNote>No subagents in this conversation.</ExplorerNote>;

  return (
    <div className="h-full min-h-0 overflow-y-auto py-1" role="tree" {...handlers}>
      {rows.map(({ agent, depth }) => (
        <SubagentRow
          key={agent.id}
          agent={agent}
          depth={depth}
          onOpen={() => open({ kind: "subagent", agentId: agent.id, label: subagentLabel(agent) })}
        />
      ))}
    </div>
  );
}

function SubagentRow({ agent, depth, onOpen }: { agent: SubagentInfo; depth: number; onOpen: () => void }) {
  const label = subagentLabel(agent);
  const detail = [agent.agentType, agent.workflowId ? `workflow ${agent.workflowId}` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      role="treeitem"
      data-agent-id={agent.id}
      onClick={onOpen}
      title={[label, detail, agent.worktreePath, agent.id].filter(Boolean).join("\n")}
      // The same 12px-per-level indent as the file trees, off the same gutter.
      style={{ paddingLeft: 8 + depth * 12 }}
      className="flex h-row w-full min-w-0 items-center gap-2 pr-2 text-left hover:bg-hover"
    >
      <StatusDot state={STATUS_DOT[agent.status]} title={agent.status} />
      <span className="min-w-0 flex-1 truncate text-xs text-foreground">{label}</span>
      {agent.worktreePath ? (
        <span className="max-w-[40%] flex-none truncate font-mono text-micro tracking-mono text-subtle-foreground">
          @{basename(agent.worktreePath)}
        </span>
      ) : null}
      {agent.agentType && agent.agentType !== label ? (
        <span className="max-w-[35%] flex-none truncate font-mono text-micro tracking-mono text-subtle-foreground">
          {agent.agentType}
        </span>
      ) : null}
    </button>
  );
}
