import { useEffect, useLayoutEffect, useRef } from "react";
import type { MouseEvent, PointerEvent, ReactNode, Ref } from "react";
import {
  Bot,
  Columns2,
  FileDiff,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  Pin,
  Plus,
  Search,
  Sparkles,
  Terminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { IconButton } from "./IconButton";
import { DropdownMenu, type DropdownMenuItem } from "./DropdownMenu";
import { revealScrollLeft } from "./strip-scroll";
import { chordHint, searchHint } from "@/frontend/keymap";
import { cn } from "@/frontend/lib/utils";

/** The §7.2 TabDescriptor kinds. */
export type TabKind = "agent" | "shell" | "diff" | "diffAll" | "file" | "commit" | "history" | "subagent";

/** Tab kind is the only colour in the strip, so the map is part of the contract. */
export const TAB_KINDS: Record<TabKind, { icon: LucideIcon; color: string }> = {
  agent: { icon: Sparkles, color: "text-state-busy" },
  shell: { icon: Terminal, color: "text-chart-3" },
  diff: { icon: FileDiff, color: "text-success" },
  diffAll: { icon: GitCompare, color: "text-success" },
  file: { icon: FileText, color: "text-muted-foreground" },
  commit: { icon: GitCommitHorizontal, color: "text-chart-2" },
  history: { icon: GitBranch, color: "text-chart-2" },
  subagent: { icon: Bot, color: "text-chart-4" },
};

export interface TabProps {
  kind?: TabKind;
  label: string;
  /** Trailing mono detail — a sha, a line number, a diff stat. */
  detail?: string;
  active?: boolean;
  /** Whether the tab's group is the layout's active group. An active tab in a
   * group that is not keeps its pane-coloured shape but loses the accent bar
   * and drops to the muted foreground — VSCode's unfocused-active tab — so a
   * split reads at a glance as one current group and one beside it. Only the
   * active tab draws differently; the group's other tabs are muted already.
   * Defaults to true, for a lone strip. */
  focused?: boolean;
  /** VSCode's preview tab: italic, and the next single click replaces it. */
  preview?: boolean;
  closable?: boolean;
  onClick?: () => void;
  onClose?: () => void;
  /** Pins a preview tab, the VSCode gesture. */
  onDoubleClick?: () => void;
  /** Native tooltip. A basename is ambiguous across directories and the strip
   * has no room to say which one this is. */
  title?: string;
  /** The chord that closes this tab, appended to the close control's tooltip;
   * set only for the tab the chord would actually close. */
  closeHint?: string;
  /** The tab's context menu — right-click, ⌃-click, long-press — as rows for
   * `DropdownMenu`. The strip is drawn from props alone, so the rows arrive as
   * data and whoever owns the layout decides what they do. Absent, no menu:
   * a static strip has nothing a menu could act on. */
  menu?: readonly DropdownMenuItem[];
  className?: string;

  // ── drag ──
  // The strip is drawn from props alone, so a drag has to be expressible as
  // props: the id to hit-test against, the gesture that starts it, and the two
  // pieces of feedback it produces. `TabArea` supplies all four; a static strip
  // supplies none and renders exactly as it did before.

  /** Emitted as `data-tab-id`, which is how a drag identifies what is under
   * the pointer without a registry of refs. */
  tabId?: string;
  onPointerDown?: (e: PointerEvent<HTMLDivElement>) => void;
  /** This tab is the one being dragged: dimmed, so the strip shows where it
   * came from while the indicator shows where it would land. */
  dragging?: boolean;
  /** Draw the drop indicator on this tab's leading edge. */
  dropBefore?: boolean;
  /** ...or its trailing edge, which is the only way to say "after the last
   * tab" without a phantom element to hang it on. */
  dropAfter?: boolean;
}

export function Tab({
  kind = "file",
  label,
  detail,
  active = false,
  focused = true,
  preview = false,
  closable = true,
  onClick,
  onClose,
  onDoubleClick,
  title,
  closeHint,
  menu,
  className,
  tabId,
  onPointerDown,
  dragging = false,
  dropBefore = false,
  dropAfter = false,
}: TabProps) {
  const { icon: Icon, color } = TAB_KINDS[kind];
  // The agent tab is prose; everything else names something a shell would take.
  const mono = kind !== "agent";
  const closeTab = (e: MouseEvent) => {
    e.stopPropagation();
    onClose?.();
  };
  const tab = (
    // The close control cannot nest inside the tab's own <button>, so the tab
    // chrome is a presentational wrapper and role="tab" sits on the label half.
    <div
      role="presentation"
      data-tab-id={tabId}
      title={title}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      className={cn(
        "relative flex h-tabstrip flex-none items-center border-r border-border pr-2",
        active
          ? focused
            ? "bg-pane text-foreground shadow-[inset_0_2px_0_var(--primary)]"
            : "bg-pane text-muted-foreground"
          : "text-muted-foreground",
        dragging && "opacity-40",
        className,
      )}
    >
      {(dropBefore || dropAfter) && (
        // A 2px rule in the primary, drawn over the tab rather than between
        // tabs: an element in the flow would shift every tab right of it by its
        // own width and make the strip twitch under the pointer.
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-y-0 w-0.5 bg-primary",
            dropBefore ? "left-0" : "right-0",
          )}
        />
      )}
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onClick={onClick}
        className={cn(
          "flex h-full cursor-pointer items-center gap-[7px] pl-3 pr-1 text-left",
          "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
        )}
      >
        <Icon size={12} className={cn("flex-none", color)} />
        <span
          className={cn(
            "max-w-[180px] truncate",
            mono ? "font-mono text-xs tracking-mono" : "font-sans text-sm tracking-ui",
            active && !mono ? "font-medium" : "font-normal",
            preview && "italic",
          )}
        >
          {label}
        </span>
        {detail ? (
          <span className="font-mono text-micro tracking-mono text-subtle-foreground">{detail}</span>
        ) : null}
      </button>
      {closable && onClose ? (
        <button
          type="button"
          data-tab-close=""
          aria-label={`Close ${label}`}
          // The chord is named only where the strip says it applies — see
          // `closeHint`. A tab that is not the one the key would close
          // advertises nothing.
          title={closeHint ? `Close ${label} (${closeHint})` : `Close ${label}`}
          onClick={closeTab}
          className="ml-0.5 flex-none cursor-pointer rounded-sm p-0.5 text-subtle-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          <X size={11} />
        </button>
      ) : closable ? (
        <X size={11} className="ml-0.5 flex-none text-subtle-foreground" />
      ) : (
        // The agent tab is pinned by definition; the glyph says so, it does not act.
        <Pin size={11} className="ml-0.5 flex-none text-subtle-foreground opacity-50" />
      )}
    </div>
  );
  // The menu attaches to the tab's own element rather than wrapping it, so
  // the strip's layout and the drag's hit-testing see the same box either way.
  return menu ? (
    <DropdownMenu trigger="context" items={menu} aria-label={`${label} tab`}>
      {tab}
    </DropdownMenu>
  ) : (
    tab
  );
}

/**
 * A wheel event's vertical delta in pixels, whatever unit it arrived in.
 *
 * `deltaY` is only a pixel count when `deltaMode` says so. Firefox reports a
 * mouse wheel in *lines* — a notch is a `deltaY` of 3 — and a page-scrolling
 * device reports pages, so a handler that adds `deltaY` to `scrollLeft` moves
 * the strip three pixels per notch and swallows the event doing it, on exactly
 * the device the strip's wheel handling exists for. `Terminal.tsx` synthesises
 * line-mode wheels for the same reason: the unit is not a formality.
 *
 * A line is taken as 16px, the root font size the shell is drawn at; a page,
 * scrolling sideways, is the strip's own visible width.
 */
function wheelPx(event: WheelEvent, pagePx: number): number {
  if (event.deltaMode === 1) return event.deltaY * 16;
  if (event.deltaMode === 2) return event.deltaY * pagePx;
  return event.deltaY;
}

export interface TabStripProps {
  tabs?: TabProps[];
  /** The trailing new-shell / find / split cluster. */
  actions?: boolean;
  onSplit?: () => void;
  /** Terminal tabs are never splittable (§7.2), so the command greys out
   * rather than disappearing — a control that vanishes reads as a bug. */
  splitDisabled?: boolean;
  /** Open search in this strip's active tab — the mouse's way into the
   * terminal search bar (TASK-58). Absent on a strip with nothing behind it to
   * answer, where the button would be chrome that does nothing. */
  onSearch?: () => void;
  /** Only a terminal has a grid to search, so the magnifier greys out in front
   * of a diff or a file rather than disappearing — the same reason Split does,
   * and the same rule: a control that vanishes reads as a bug. */
  searchDisabled?: boolean;
  /** This strip's group is the one the leader chords act on — the layout's
   * active group, where the palette opens its next tab. Defaults to true, for
   * a lone strip. It dims the active tab of an unfocused group (see
   * `TabProps.focused`) and withholds the chord hints there: a strip that is
   * not focused still closes and splits by click, it just does not name a key
   * that would act on a different group. */
  focused?: boolean;
  /** Open a plain shell in this task as a new tab (§3). Absent on a strip that
   * has no task behind it — a design-system preview, say — where the button
   * would be chrome that does nothing. */
  onNewShell?: () => void;
  /** Emitted as `data-tab-group`: what a drag hit-tests to find the strip it is
   * over, and what tells `TabArea` which group a drop belongs to. */
  groupId?: string;
  ref?: Ref<HTMLDivElement>;
  /** Chrome pinned before the first tab — the shell hangs its left-sidebar
   * toggle here, where it stays put as tabs come and go. */
  leading?: ReactNode;
  /** Chrome pinned after the action cluster, at the strip's trailing edge. */
  trailing?: ReactNode;
  className?: string;
}

export function TabStrip({
  tabs = [],
  actions = true,
  onSplit,
  splitDisabled = false,
  onSearch,
  searchDisabled = false,
  focused = true,
  onNewShell,
  groupId,
  ref,
  leading,
  trailing,
  className,
}: TabStripProps) {
  const scroller = useRef<HTMLDivElement>(null);

  // Keep the active tab in view. Keyed on its id rather than on the tab list:
  // every door that changes which tab is active — a click, a drag landing, a
  // split, the palette, the Explorer, a leader chord, a ?tab= link — changes
  // the id, while a re-render that leaves it alone (a drag passing over the
  // strip, a hint changing) must not tug the strip under the pointer. Before
  // this, a narrow group given a new tab had it selected and out of sight,
  // past the action cluster, with no scrollbar to reach it by.
  //
  // Measured by rects rather than `offsetLeft`, which is relative to the
  // nearest positioned ancestor — the tab itself is `relative`, and what is
  // above it varies. A layout effect, so the strip is right on the first paint
  // after the change rather than a frame later.
  const activeId = tabs.find((t) => t.active)?.tabId;
  const reveal = () => {
    const el = scroller.current;
    if (!el || activeId === undefined) return;
    const tab = el.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId)}"]`);
    if (!tab) return;
    const box = el.getBoundingClientRect();
    const rect = tab.getBoundingClientRect();
    const start = rect.left - box.left + el.scrollLeft;
    const next = revealScrollLeft(el.scrollLeft, el.clientWidth, start, start + rect.width);
    if (next !== el.scrollLeft) el.scrollLeft = next;
  };
  useLayoutEffect(reveal, [activeId]);

  // The strip's width changes too — a divider dragged, a window narrowed —
  // and the active tab can slide out of view without ever changing. Watching
  // the container covers both. The observer is made once and reads the
  // current `reveal` through a ref: an observer fires on attach, so one
  // rebuilt every render would snap a strip the user had wheeled away from
  // back to the active tab on any re-render at all. Guarded because a test
  // DOM may not have the observer.
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => revealRef.current());
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A vertical wheel over an overflowing strip scrolls it sideways. A trackpad
  // already scrolls the strip with a horizontal swipe, but a mouse wheel has
  // no horizontal axis, and with the scrollbar hidden a mouse would otherwise
  // have no way at all to reach a tab past the edge. Bound natively so the
  // default can be prevented — React's wheel listeners are passive — and only
  // when the strip actually overflows, so a wheel over a strip with room to
  // spare still reaches whatever scrolls behind it.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaX !== 0 || event.deltaY === 0) return;
      if (el.scrollWidth <= el.clientWidth) return;
      el.scrollLeft += wheelPx(event, el.clientWidth);
      event.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div
      ref={ref}
      role="tablist"
      data-tab-group={groupId}
      className={cn(
        // `select-none`: a press in the strip is a click or the start of a tab
        // drag, never the start of a selection. `body[data-dragging]` suppresses
        // selection once a drag is live, but only from the threshold on — the
        // first few pixels would otherwise have already anchored one here and be
        // painting the panes the drag crosses.
        "flex h-tabstrip flex-none select-none items-stretch overflow-hidden border-b border-border bg-chrome",
        className,
      )}
    >
      {leading ? (
        <div role="presentation" className="flex flex-none items-center pl-1.5 pr-1">
          {leading}
        </div>
      ) : null}
      {/* The tabs scroll; the action cluster does not. A group narrowed by a
          split fills its strip long before it runs out of tabs, and a Split
          button that has been pushed off the end of the strip is a command the
          user can no longer reach. The scrollbar itself is hidden: 36px of
          chrome has no room for one, and the strip is dragged, not scrolled. */}
      <div
        ref={scroller}
        role="presentation"
        className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((t, i) => (
          <Tab
            key={t.tabId ?? i}
            {...t}
            focused={focused}
            // The chord closes what is in front of the *focused* group, so only
            // that group's front tab may name it. Otherwise the hint would point
            // at a key that closes a tab in the group beside it.
            closeHint={focused && t.active ? chordHint("close-tab") : undefined}
          />
        ))}
      </div>
      {actions || trailing ? (
        <div role="presentation" className="flex flex-none items-center gap-0.5 px-2">
          {actions ? (
            <>
              {onNewShell ? (
                <IconButton
                  icon={Plus}
                  label="New shell"
                  // Where the shortcuts are found by someone who has not been
                  // told there are any (TASK-34): on the control that does the
                  // same thing.
                  hint={chordHint("new-shell")}
                  size="sm"
                  onClick={onNewShell}
                />
              ) : null}
              {onSearch !== undefined ? (
                <IconButton
                  icon={Search}
                  label={searchDisabled ? "Find (terminal tabs only)" : "Find in terminal"}
                  // Not on the disabled one, and not on an unfocused group's:
                  // ⌘F is answered by whichever terminal has the caret, so a
                  // hint beside a control that will not act — or that would
                  // search the group beside it — is a chord that appears
                  // broken.
                  hint={searchDisabled || !focused ? undefined : searchHint()}
                  size="sm"
                  disabled={searchDisabled}
                  onClick={onSearch}
                />
              ) : null}
              {/* Absent rather than disabled when nothing can answer it, the
                  same rule the magnifier above follows: `splitDisabled` says
                  "not this tab", which switching tabs fixes, while no handler
                  at all is a shell that does not split — a phone, or a preview
                  strip — where the button would be permanent chrome that never
                  acts. */}
              {onSplit !== undefined ? (
                <IconButton
                  icon={Columns2}
                  label={splitDisabled ? "Split right (not available for terminals)" : "Split right"}
                  // Not on the disabled one, and not on an unfocused group's: a
                  // chord advertised beside a control that will not act — or that
                  // would split the other group's tab — is a chord that appears
                  // broken.
                  hint={splitDisabled || !focused ? undefined : chordHint("split")}
                  size="sm"
                  disabled={splitDisabled}
                  onClick={onSplit}
                />
              ) : null}
            </>
          ) : null}
          {trailing}
        </div>
      ) : null}
    </div>
  );
}
