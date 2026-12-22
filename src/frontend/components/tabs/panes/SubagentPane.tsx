import { Component, useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { Brain, ChevronDown, ChevronRight, MessageSquareText } from "lucide-react";
import { Badge, Notice, StatusDot } from "@/frontend/components/v2";
import { ExplorerError, ExplorerLoading } from "@/frontend/components/explorer-notes";
import { MarkdownPreview } from "@/frontend/components/file/MarkdownPreview";
import { SubagentGoneError, useSubagents, useSubagentTranscript } from "@/frontend/hooks/use-subagents";
import { useViewState } from "@/frontend/hooks/use-view-state";
import { cn } from "@/frontend/lib/utils";
import type { RepoRoot } from "@/frontend/repo-root";
import { getViewState, setViewField, type ViewRef } from "@/frontend/view-state-store";
import {
  answersInProse,
  drawableAsMarkdown,
  reportOf,
  STATUS_DOT,
  subagentLabel,
  toolFields,
  toolSummary,
  transcriptRows,
  type ToolField,
  type TranscriptRow,
} from "@/frontend/utils/subagents";
import type { SubagentEntry, SubagentInfo } from "@/types/subagents";

/**
 * A `subagent` tab (TASK-173): one subagent's conversation, read-only, as it
 * happens.
 *
 * Not a terminal. A subagent has no PTY — it runs inside its parent's process
 * and writes only to its transcript — so this draws what the transcript says:
 * the prompt it was given, what it said, and each tool call with its result.
 * Tool calls and thinking start collapsed to one line each, since following an
 * agent is reading what it did, not every byte it read. Its own words are
 * markdown and drawn as such (TASK-174), the final report included.
 *
 * It follows the end while the user is at the bottom, and holds the user's
 * place while they are not: new entries land below without moving what is
 * being read. Both survive the tab unmounting, through the view store.
 */

interface SubagentPaneProps {
  root: RepoRoot;
  /** The `subagent:<id>` slot. */
  view: ViewRef;
  agentId: string;
}

/** Within this many pixels of the end counts as at the end, so a sub-pixel
 * rounding or a row's last margin does not stop the follow. */
const AT_END_SLACK = 24;

/** Past either of these a prompt is cut short until opened. */
const COLLAPSE_LINES = 16;
const COLLAPSE_CHARS = 1600;

export function SubagentPane({ root, view, agentId }: SubagentPaneProps) {
  const transcript = useSubagentTranscript(root, agentId);
  const agent = useSubagents(root).data?.agents.find((a) => a.id === agentId);
  const [expanded, setExpanded] = useViewState("subagent", view, "expanded");
  const rows = useMemo(() => transcriptRows(transcript.data?.entries ?? []), [transcript.data]);

  const toggle = useCallback(
    (key: string) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    [setExpanded],
  );

  const scroller = useRef<HTMLDivElement>(null);
  // Written on every scroll, read on every append, so it goes to the store
  // directly rather than through state: nothing renders off it.
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= AT_END_SLACK;
    setViewField("subagent", view, "scrollTop", atEnd ? null : el.scrollTop);
  }, [view]);

  // After every render that changed the rows: to the end when following, to
  // the held place otherwise (which is a no-op unless the tab just mounted).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const held = getViewState("subagent", view).scrollTop;
    el.scrollTop = held === null ? el.scrollHeight : held;
  }, [rows, view]);

  const gone = transcript.error instanceof SubagentGoneError;

  return (
    <div className="flex h-full min-h-0 flex-col bg-pane">
      <Header agent={agent} agentId={agentId} />
      {gone ? (
        <Notice tone="warning">
          {transcript.data ? "The transcript is no longer on disk; this is what was read." : transcript.error!.message}
        </Notice>
      ) : null}
      {transcript.error && !gone && !transcript.data ? (
        <ExplorerError onRetry={() => transcript.refetch()}>{transcript.error.message}</ExplorerError>
      ) : null}
      {transcript.isLoading ? <ExplorerLoading>Reading the transcript…</ExplorerLoading> : null}
      <div
        ref={scroller}
        onScroll={onScroll}
        data-testid="subagent-transcript"
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
      >
        <div className="mx-auto flex max-w-[900px] flex-col gap-2">
          {transcript.data && rows.length === 0 ? (
            <p className="text-xs text-subtle-foreground">Nothing written yet.</p>
          ) : null}
          {rows.map((row) => (
            <Row key={rowKey(row)} row={row} open={expanded.has(rowKey(row))} onToggle={toggle} />
          ))}
        </div>
      </div>
    </div>
  );
}

function rowKey(row: TranscriptRow): string {
  return row.kind === "tool" ? row.call.key : row.entry.key;
}

function Header({ agent, agentId }: { agent: SubagentInfo | undefined; agentId: string }) {
  return (
    <div className="flex flex-none items-center gap-2 border-b border-border bg-chrome px-4 py-2">
      {agent ? <StatusDot state={STATUS_DOT[agent.status]} title={agent.status} /> : null}
      <span className="min-w-0 truncate text-sm font-medium text-foreground">
        {agent ? subagentLabel(agent) : `agent ${agentId.slice(0, 7)}`}
      </span>
      {agent?.agentType ? <Badge>{agent.agentType}</Badge> : null}
      {agent?.model ? <Badge>{agent.model}</Badge> : null}
      {agent?.background === false ? <Badge>foreground</Badge> : null}
      <span className="ml-auto flex-none font-mono text-micro tracking-mono text-subtle-foreground" title={agentId}>
        {agent?.status ?? ""}
      </span>
    </div>
  );
}

function Row({ row, open, onToggle }: { row: TranscriptRow; open: boolean; onToggle: (key: string) => void }) {
  if (row.kind === "tool") {
    const report = reportOf(row.call);
    if (report !== null) return <Report row={row} text={report} />;
    return <ToolRow row={row} open={open} onToggle={onToggle} />;
  }
  const { entry } = row;
  switch (entry.kind) {
    case "prompt":
      return (
        <Prompt entry={entry} open={open} onToggle={onToggle} />
      );
    case "text":
      return (
        <div className="px-1 py-1" data-entry="text">
          <Markdown text={entry.text} truncated={entry.truncated} />
        </div>
      );
    case "thinking":
      return (
        <Disclosure
          entryKey={entry.key}
          open={open}
          onToggle={onToggle}
          icon={<Brain className="size-3.5" />}
          summary={<span className="italic text-subtle-foreground">Thinking</span>}
        >
          <Markdown text={entry.text} truncated={entry.truncated} />
        </Disclosure>
      );
    case "tool_result":
      // A result whose call is not in the transcript: rare, and shown as is.
      return (
        <Disclosure
          entryKey={entry.key}
          open={open}
          onToggle={onToggle}
          icon={<MessageSquareText className="size-3.5" />}
          summary={<span className="text-subtle-foreground">Tool result</span>}
        >
          <Pre text={entry.text} truncated={entry.truncated} />
        </Disclosure>
      );
  }
}

/** Draws `fallback` when its children throw. Thousands of nested quotes
 * overflow the markdown parser's stack, and without this one such entry would
 * replace the whole route with an error, every time the tab is opened. */
class OnError extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Text an agent wrote or was given. Models break lines where they mean a
 * break, which markdown alone would join. What markdown cannot draw is shown
 * as it is. */
function Markdown({ text, truncated }: { text: string; truncated?: boolean }) {
  const drawable = useMemo(() => drawableAsMarkdown(text), [text]);
  const plain = <Pre text={text} truncated={truncated} />;
  if (!drawable) return plain;
  return (
    <OnError fallback={plain}>
      <MarkdownPreview
        source={text}
        untrusted
        lineBreaks
        className="break-words [&>:first-child]:mt-0! [&>:last-child]:mb-0!"
      />
      {truncated ? <Cut /> : null}
    </OnError>
  );
}

/** The prompt. A long one is cut short until opened, so it does not push the
 * work off the screen — by height, since cutting the source could split a code
 * block or a table. */
function Prompt({
  entry,
  open,
  onToggle,
}: {
  entry: Extract<SubagentEntry, { kind: "prompt" }>;
  open: boolean;
  onToggle: (key: string) => void;
}) {
  const long = entry.text.length > COLLAPSE_CHARS || entry.text.split("\n").length > COLLAPSE_LINES;
  return (
    <div className="rounded-md border border-border bg-chrome px-3 py-2" data-entry="prompt">
      <BoxLabel>Prompt</BoxLabel>
      <div className={cn(long && !open && "max-h-72 overflow-hidden mask-b-from-70%")}>
        <Markdown text={entry.text} truncated={entry.truncated} />
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onToggle(entry.key)}
          className="mt-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {open ? "Show less" : "Show the whole prompt"}
        </button>
      ) : null}
    </div>
  );
}

/** The report handed back to the caller, open: it is what the run was for. */
function Report({ row, text }: { row: Extract<TranscriptRow, { kind: "tool" }>; text: string }) {
  return (
    <div className="rounded-md border border-border bg-chrome px-3 py-2" data-entry="report">
      <BoxLabel>Report</BoxLabel>
      <Markdown text={text} truncated={row.call.truncated} />
      {row.result?.isError ? (
        <Pre text={row.result.text} className="mt-2 border-t border-border pt-1 text-state-error" />
      ) : null}
    </div>
  );
}

function BoxLabel({ children }: { children: ReactNode }) {
  return (
    <span className="mb-1 block text-micro font-medium uppercase tracking-ui text-subtle-foreground">{children}</span>
  );
}

function ToolRow({
  row,
  open,
  onToggle,
}: {
  row: Extract<TranscriptRow, { kind: "tool" }>;
  open: boolean;
  onToggle: (key: string) => void;
}) {
  const { call, result } = row;
  const summary = toolSummary(call.input);
  const fields = open ? toolFields(call.input) : null;
  return (
    <Disclosure
      entryKey={call.key}
      open={open}
      onToggle={onToggle}
      icon={
        <StatusDot
          size={6}
          state={result ? (result.isError ? "error" : "idle") : row.resultUnread ? "idle" : "busy"}
          title={
            result
              ? result.isError
                ? "failed"
                : "done"
              : row.resultUnread
                ? "done; its result is not shown here"
                : "waiting for its result"
          }
        />
      }
      summary={
        <>
          <span className="flex-none font-mono text-xs tracking-mono text-foreground">{call.name}</span>
          {summary ? (
            <span className="min-w-0 truncate font-mono text-xs tracking-mono text-muted-foreground">{summary}</span>
          ) : null}
        </>
      }
    >
      {fields ? (
        <Fields fields={fields} truncated={call.truncated} />
      ) : (
        <Pre text={call.input} truncated={call.truncated} className="text-muted-foreground" />
      )}
      {row.resultUnread ? (
        <p className="mt-1 border-t border-border pt-1 text-micro text-subtle-foreground">
          Its result is not shown here. The agent has moved on, so it had one; it may have been too large to read.
        </p>
      ) : null}
      {result && !result.isError && result.text && answersInProse(call.name) ? (
        <div className="mt-1.5 max-h-[480px] overflow-auto border-t border-border pt-1.5">
          <Markdown text={result.text} truncated={result.truncated} />
        </div>
      ) : result ? (
        <Pre
          text={result.text || "(no output)"}
          truncated={result.truncated}
          className={cn("mt-1 border-t border-border pt-1", result.isError && "text-state-error")}
        />
      ) : null}
    </Disclosure>
  );
}

/** A call's input: each field under its name, or alone when there is only the
 * one. An edit's two sides read as removed and added lines. */
function Fields({ fields, truncated }: { fields: ToolField[]; truncated?: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      {fields.map((field) => (
        <div key={field.name}>
          {fields.length > 1 ? <span className="block text-micro text-subtle-foreground">{field.name}</span> : null}
          <Pre
            text={field.value}
            className={cn(
              "text-muted-foreground",
              field.change && "rounded-sm px-1.5 py-0.5 text-foreground",
              field.change === "removed" && "bg-diff-del",
              field.change === "added" && "bg-diff-add",
            )}
          />
        </div>
      ))}
      {truncated ? <Cut /> : null}
    </div>
  );
}

function Disclosure({
  entryKey,
  open,
  onToggle,
  icon,
  summary,
  children,
}: {
  entryKey: string;
  open: boolean;
  onToggle: (key: string) => void;
  icon: ReactNode;
  summary: ReactNode;
  children: ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="rounded-md border border-border" data-entry-key={entryKey}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(entryKey)}
        className="flex h-row w-full min-w-0 items-center gap-2 px-2 text-left hover:bg-hover"
      >
        <Chevron className="size-3.5 flex-none text-subtle-foreground" />
        <span className="flex flex-none items-center text-subtle-foreground">{icon}</span>
        {summary}
      </button>
      {open ? <div className="border-t border-border px-2 py-1.5">{children}</div> : null}
    </div>
  );
}

function Pre({ text, truncated, className }: { text: string; truncated?: boolean; className?: string }) {
  return (
    <div className={className}>
      <pre className="max-h-[480px] overflow-auto whitespace-pre-wrap break-words font-mono text-xs tracking-mono">
        {text}
      </pre>
      {truncated ? <Cut /> : null}
    </div>
  );
}

function Cut() {
  return <p className="mt-1 text-micro text-subtle-foreground">Cut: the rest is in the transcript file.</p>;
}
