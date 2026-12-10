import { Archive, ArrowUp, FilePen, GitBranch } from "lucide-react";
import { INFERRED_STATE_NOTE, StatusDot, type TaskState } from "./StatusDot";
import { cn } from "@/frontend/lib/utils";

/**
 * What git says about a task's own checkout (§5.6).
 *
 * The same shape as the wire's `TaskWorktreeInfo`, restated here because the
 * design system does not import the transport's types — a row is drawn from
 * fixture data in the shell route as readily as from a socket frame.
 *
 * Every field is separately unknowable, and that is the point: `branch` is null
 * for a detached head, `dirty` is null when git could not be asked at all. A
 * row shows only what it has.
 */
export interface TaskRowWorktreeFacts {
  branch: string | null;
  dirty: number | null;
  unpushed: number;
  merged: boolean;
}

export interface TaskRowProps {
  title: string;
  state?: TaskState;
  /**
   * Whether the agent behind this task reports its own state (TASK-89.4).
   *
   * False means the dot is TASK-12's guess — busy while the terminal produces
   * output, idle when it stops — because the task runs on a profile that never
   * receives our hooks. The row still draws the same dot: the guess is usually
   * right, and a second visual language for "probably busy" in a list of thirty
   * would cost more than it explains. What changes is the dot's tooltip, which
   * is where the qualification belongs — available on hover, absent from the
   * scan.
   *
   * Defaults to true, which is what every claude task is.
   */
  hooks?: boolean;
  /** Second line: the last thing the agent said. */
  preview?: string;
  /** Trailing mono value — age, diff stat, whatever the list is sorted on. */
  meta?: string;
  selected?: boolean;
  /** Nested under a ProjectGroup header; off for a flat, ungrouped list. */
  indent?: boolean;
  /** The task has a checkout of its own. Drawn as the branch glyph at the end
   * of the title line, before `meta`, where it stays put whether or not anything
   * about that checkout has been measured yet — a mark that moves between rows
   * is a mark that cannot be scanned. */
  worktree?: boolean;
  /**
   * What git currently says about that checkout, or absent while it has not
   * been measured.
   *
   * Absent is **not** "nothing to report": these cost git processes, so the
   * server sends the row first and the facts when it has them, and a row that
   * drew `0 dirty` in the meantime would be stating a fact nobody established.
   * Nothing here is rendered as a zero — a count is drawn only when it is both
   * known and non-zero, which also keeps a clean checkout from carrying a line
   * of noise saying so.
   */
  worktreeFacts?: TaskRowWorktreeFacts | null;
  /**
   * The task has been archived (§5.6) — shown only while the list's archived
   * toggle is on.
   *
   * Not a `TaskState`, and the omission is the point: the dot says what a
   * running thing is doing, and an archived task is not one. It is also not a
   * colour the palette has — `suspended` and `exited` already share a fill, so
   * a sixth grey would have to be invented to say something the row can say in
   * words and a glyph.
   *
   * What it changes: the row dims, the trailing mark is the archive glyph
   * rather than the branch one, and the checkout line is suppressed. All three
   * are the same fact — the checkout is gone — and a branch mark or a dirty
   * count would be naming something that is no longer on disk.
   */
  archived?: boolean;
  /**
   * Which machine the task runs on, when the page shows more than one
   * (TASK-159.4). Absent with no peers, and then the row is what it always
   * was. Set on every row once there are peers, this machine's included: a
   * label only on some rows would make the unlabelled ones a guess.
   *
   * Drawn at the end of the second line, under `meta`, so it shares width with
   * the preview and never with the title.
   */
  machine?: string;
  /** The task's machine is not answering. The row stays, dimmed and marked,
   * showing what it last said: gone from the list would read as deleted. */
  offline?: boolean;
  onClick?: () => void;
  className?: string;
}

/** Whether the facts amount to anything worth a line of the row. A measured,
 * clean, unmoved checkout says nothing here: the branch glyph on the title line
 * already says there is one. */
function worthShowing(facts: TaskRowWorktreeFacts): boolean {
  return Boolean(facts.branch) || (facts.dirty ?? 0) > 0 || facts.unpushed > 0 || facts.merged;
}

/**
 * The checkout's line: branch, then the counts, right-aligned under the row's
 * `meta` column.
 *
 * Icons and digits rather than words because this is the third line of a row in
 * a 240px column — "3 uncommitted files" does not fit beside a branch name, and
 * the words are carried by the title/aria-label for anyone who needs them. The
 * whole line is `text-subtle-foreground`: the row's one piece of colour is its
 * status dot, and a list of thirty stays scannable only if that stays true.
 */
function WorktreeLine({ facts }: { facts: TaskRowWorktreeFacts }) {
  return (
    <span className="flex items-center gap-1.5 text-micro text-subtle-foreground">
      {/* Always rendered, empty branch included: with `flex-1` it is also the
          spacer that holds the counts against the trailing edge, so they sit in
          the same column whether or not the branch is known. */}
      <span className="min-w-0 flex-1 truncate font-mono tracking-mono">{facts.branch ?? ""}</span>
      <WorktreeMarks dirty={facts.dirty} unpushed={facts.unpushed} merged={facts.merged} />
    </span>
  );
}

/**
 * The counts and the merged nudge, in the glyph language the row established.
 *
 * Shared with the hover card, which lays the branch out its own way and then
 * draws exactly these: the card is where you land after scanning the row, and a
 * mark that meant one thing in the list and another in the card would have to
 * be learned twice.
 */
export function WorktreeMarks({
  dirty: rawDirty,
  unpushed: rawUnpushed,
  merged,
}: {
  dirty: number | null | undefined;
  unpushed: number | undefined;
  merged: boolean | undefined;
}) {
  // `dirty: null` is "git could not be asked", which is exactly as absent as a
  // zero is uninteresting — neither draws.
  const dirty = rawDirty != null && rawDirty > 0 ? rawDirty : null;
  const unpushed = rawUnpushed != null && rawUnpushed > 0 ? rawUnpushed : null;

  return (
    <>
      {dirty !== null ? (
        <span
          className="flex flex-none items-center gap-px font-mono tracking-mono"
          title={`${dirty} uncommitted file${dirty === 1 ? "" : "s"}`}
          aria-label={`${dirty} uncommitted file${dirty === 1 ? "" : "s"}`}
        >
          <FilePen size={10} aria-hidden="true" />
          {dirty}
        </span>
      ) : null}
      {unpushed !== null ? (
        <span
          className="flex flex-none items-center gap-px font-mono tracking-mono"
          title={`${unpushed} unpushed commit${unpushed === 1 ? "" : "s"}`}
          aria-label={`${unpushed} unpushed commit${unpushed === 1 ? "" : "s"}`}
        >
          <ArrowUp size={10} aria-hidden="true" />
          {unpushed}
        </span>
      ) : null}
      {merged ? (
        // The 'archive?' nudge (§5.6). One 10px glyph in the success tone —
        // enough to be found when scanning for finished work, not enough to
        // compete with the status dot. It is a suggestion, not a state: the
        // task is still perfectly usable, so nothing about the row dims.
        <Archive
          size={10}
          className="flex-none text-success"
          aria-label="merged into its base — archive?"
        />
      ) : null}
    </>
  );
}

export function TaskRow({
  title,
  state = "idle",
  hooks = true,
  preview,
  meta,
  selected = false,
  indent = true,
  worktree = false,
  worktreeFacts,
  archived = false,
  machine,
  offline = false,
  onClick,
  className,
}: TaskRowProps) {
  const dim = archived || offline || state === "suspended" || state === "exited";
  const facts =
    !archived && worktreeFacts && worthShowing(worktreeFacts) ? worktreeFacts : null;
  // Anything below the title makes the row a stack, and the dot has to align
  // to the first line rather than to the middle of all of them. The machine
  // label is drawn on the second line, so it makes one too.
  const stacked = Boolean(preview) || Boolean(machine) || facts !== null;
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onClick}
      // A row with nothing to click is not a tab stop. An archived row is drawn
      // deliberately without an `onClick` — the server refuses to reopen one —
      // and left as an ordinary button it still took focus, still answered
      // Enter and Space, and still did nothing: the same "a control that could
      // only fail" this list avoids by not offering an unarchive at all.
      //
      // Still `role="option"`, and still in the list: it *is* one of the rows,
      // and `aria-disabled` is how a listbox says an option cannot be taken.
      // Its delete button is a sibling rather than a child (see `RowActions`),
      // so removing the row from the tab order does not put that out of reach.
      tabIndex={onClick ? undefined : -1}
      aria-disabled={onClick ? undefined : true}
      // 21px lines the dot up under a group header's chevron; no spacing step
      // lands there.
      style={indent ? { paddingLeft: 21 } : undefined}
      className={cn(
        "flex min-h-row w-full gap-[9px] rounded-md px-2 text-left",
        onClick ? "cursor-pointer" : "cursor-default",
        "transition-[background-color] duration-[var(--duration-instant)] ease-[var(--ease-out)]",
        "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
        stacked ? "items-start py-[5px]" : "items-center",
        selected
          ? "bg-selected text-selected-foreground shadow-[inset_0_0_0_1px_var(--selected-border)]"
          : cn("hover:bg-hover", dim ? "text-muted-foreground" : "text-sidebar-foreground"),
        className,
      )}
    >
      <StatusDot
        state={state}
        title={hooks ? undefined : `${state} · ${INFERRED_STATE_NOTE}`}
        className={stacked ? "mt-[5px]" : undefined}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        {/* Each line carries its own trailing marks rather than the row having
            one trailing column: a column is as wide as its widest line, so a
            machine name beside the age took that width from the title too. */}
        <span className="flex min-w-0 items-center gap-[9px]">
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              selected || state === "busy" || state === "attention" ? "font-medium" : "font-normal",
            )}
          >
            {title}
          </span>
          {archived ? (
            <Archive size={11} aria-label="archived" className="flex-none text-subtle-foreground" />
          ) : worktree ? (
            <GitBranch size={11} className="flex-none text-subtle-foreground" />
          ) : null}
          {meta ? (
            <span className="flex-none font-mono text-micro tracking-mono text-subtle-foreground">
              {meta}
            </span>
          ) : null}
        </span>
        {preview || machine ? (
          <span className="flex min-w-0 items-center gap-[9px]">
            {/* Rendered when empty too: it is the spacer that holds the machine
                against the trailing edge, under the age. */}
            <span className="min-w-0 flex-1 truncate text-xs text-subtle-foreground">
              {preview ?? ""}
            </span>
            {machine ? (
              <span
                className="flex flex-none text-micro text-subtle-foreground"
                title={offline ? `${machine} is offline` : machine}
              >
                {/* The name truncates and the offline mark does not: a long
                    name used to push the mark out of sight, which left the
                    dimming as the only sign the machine had gone quiet. */}
                <span className="max-w-24 truncate">{machine}</span>
                {offline ? <span className="flex-none whitespace-pre"> · offline</span> : null}
              </span>
            ) : null}
          </span>
        ) : null}
        {facts ? <WorktreeLine facts={facts} /> : null}
      </span>
    </button>
  );
}
