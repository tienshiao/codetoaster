import { useCallback, useEffect, useRef, useState, useImperativeHandle, forwardRef } from "react";
import { Terminal, type ILinkProvider } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import { ImageAddon } from "@xterm/addon-image";
import { Upload } from "lucide-react";
import { IMAGE_ADDON_OPTIONS, silenceTerminalQueries } from "./utils/terminal-queries";
import { KittyPlaceholderAddon } from "./utils/kitty-placeholder-addon";
import { OSC8_LINK_HANDLER } from "./utils/osc8-links";
import { installPlaceholderWidths } from "../lib/xtmux/kitty-protocol";
import {
  handleOsc52Clipboard,
  optionClickOptions,
  writeBrowserClipboard,
} from "./utils/terminal-clipboard";
import { useTerminalTheme } from "./hooks/use-terminal-theme";
import { playBellSound } from "./hooks/use-notification-sound";
import {
  IDLE,
  beginRestore,
  endRestore,
  isRestoring,
  stepRestore,
  timeoutRestore,
  type RestorePhase,
} from "./utils/restore-phase";
import { isSearchOpenChord, terminalMustYield } from "./keymap";
import { isMac } from "./utils/platform";
import { usePtyOptional } from "./PtyContext";
import type { PtySink } from "./pty-router";
import type { ClientMessage, ServerMessage } from "../lib/xtmux/types";
import "@xterm/xterm/css/xterm.css";

export interface TerminalSize {
  cols: number;
  rows: number;
}

// How long a reopened task waits for its agent to say anything before the grid
// goes live regardless. Generously past the point where an agent that intends
// to paint has done so — the resume route already waited for the agent's start
// before handing this client a PTY to attach to — so reaching this means the
// agent is up and quiet rather than slow.
const RESTORE_SWAP_TIMEOUT_MS = 5_000;

export interface TerminalHandle {
  handleMessage: (message: ServerMessage) => void;
  send: (msg: ClientMessage) => void;
  // Last size measured against a visible container, or null if the terminal
  // has never been visible. The grid's own cols/rows track the session's
  // negotiated size, not this client's, so they are never reported.
  getSize: () => TerminalSize | null;
  resetAttached: () => void;
  /** Enter the read-only phase of a reopen (§5.5). Paints nothing on its own:
   * the caller has not fetched the snapshot yet, and the phase has to be
   * standing before the requests go out so a resume that comes back first is
   * never painted over. */
  beginRestore: () => void;
  /** Paint the stored screen, if the phase is still standing. A snapshot that
   * loses the race to the agent's first output is dropped rather than written
   * over live output. */
  paintSnapshot: (data: string, size: TerminalSize | null) => void;
  /** Leave the phase with no swap — the resume failed, or the user left. */
  endRestore: () => void;
  focus: () => void;
  getSearchAddon: () => SearchAddon | null;
}

/**
 * Builds a link provider for a grid that already exists (TASK-86).
 *
 * A factory rather than a provider, because a provider has to read lines out of
 * the buffer and the buffer is created inside the init effect below — there is
 * no terminal for a caller to hold when it renders. The caller must memoize it:
 * the registration effect is keyed on this identity, and an inline arrow would
 * unregister and re-register the provider on every render.
 */
export type TerminalLinkProviderFactory = (terminal: Terminal) => ILinkProvider;

interface XTerminalProps {
  // The PTY this terminal is showing. Input and resize are addressed by it: the
  // socket carries several terminals at once, so "the client's terminal" is not
  // a thing the server can infer.
  ptyId: string | null;
  onSizeChange: (size: TerminalSize) => void;
  /** The grid exists. Held in a ref like every other callback here, so a host
   * that passes an inline arrow cannot churn the init effect — see the
   * dependency list at the end of it. */
  onReady?: () => void;
  sendMessage: (msg: ClientMessage) => void;
  onFileDrop?: (files: File[]) => void;
  onSearchOpen?: () => void;
  /** Whether this terminal's search bar is up. The step chord is yielded only
   * while one is — nothing else acts on it, and off a Mac the chord is ⌃G,
   * readline's abort, so swallowing it for nobody was the bug
   * (`terminalMustYield`). */
  searchOpen?: boolean;
  /** The read-only phase ending on its own: the resumed agent painted (or died
   * trying), so the grid is live again and the "resuming…" affordance has to
   * come down. The phase is left from inside `handleMessage`, which nothing
   * outside can observe. */
  onRestoreEnd?: () => void;
  /**
   * Extra xterm link providers, registered beside the web links addon once the
   * grid exists, in order. Empty or absent leaves nothing registered at all,
   * which is what a repository with no task ids in it gets (TASK-86).
   *
   * Separately rather than folded into one, and the difference is visible to
   * the user (TASK-110). xterm asks every provider per hovered row and lets one
   * claim the link as soon as every provider before it has come back empty, so
   * a provider that answers at once is captured on `mousedown` no matter what a
   * later one is still waiting for. Combined into a single provider they would
   * all answer at the speed of the slowest, and a row holding a hash nobody has
   * asked about yet would hold its task-id and file-path links back behind a
   * round trip — or, if that request hung, lose them entirely.
   *
   * So order is priority: cheapest and most specific first.
   */
  linkProviders?: readonly TerminalLinkProviderFactory[];
}

export const XTerminal = forwardRef<TerminalHandle, XTerminalProps>(
  function XTerminal(
    {
      ptyId,
      onSizeChange,
      onReady,
      sendMessage,
      onFileDrop,
      onSearchOpen,
      searchOpen,
      onRestoreEnd,
      linkProviders,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const termRef = useRef<Terminal | null>(null);
    const fitAddonRef = useRef<FitAddon | null>(null);
    const searchAddonRef = useRef<SearchAddon | null>(null);
    const attachedRef = useRef(false);
    const [isDragOver, setIsDragOver] = useState(false);
    const dragCounterRef = useRef(0);
    const [resizeHudSize, setResizeHudSize] = useState<TerminalSize | null>(null);
    // Set once the xterm instance exists. Routing is gated on it because a
    // frame delivered before then would be dropped on the floor by
    // `handleMessage`, and the whole point of the router's per-PTY queue is
    // that nothing arriving early is lost.
    const [ready, setReady] = useState(false);
    const resizeHudTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hasInitialFitRef = useRef(false);
    const wasHiddenRef = useRef(false);
    // Last size measured against a visible container. The grid itself tracks
    // the session's negotiated size (or the 80×24 default before the first
    // fit), which is not this client's own size.
    const lastMeasuredSizeRef = useRef<TerminalSize | null>(null);
    const { theme: terminalTheme, cssFontFamily, fontSize } = useTerminalTheme();
    const terminalThemeRef = useRef(terminalTheme);
    terminalThemeRef.current = terminalTheme;
    const cssFontFamilyRef = useRef(cssFontFamily);
    cssFontFamilyRef.current = cssFontFamily;
    const fontSizeRef = useRef(fontSize);
    fontSizeRef.current = fontSize;

    // Store callbacks in refs
    const ptyIdRef = useRef(ptyId);
    ptyIdRef.current = ptyId;
    const onReadyRef = useRef(onReady);
    const onSizeChangeRef = useRef(onSizeChange);
    const sendMessageRef = useRef(sendMessage);
    const onFileDropRef = useRef(onFileDrop);
    const onSearchOpenRef = useRef(onSearchOpen);
    // Read from inside the key handler, which is installed once — so the prop
    // has to arrive the way every callback here does.
    const searchOpenRef = useRef(searchOpen);
    const onRestoreEndRef = useRef(onRestoreEnd);
    onReadyRef.current = onReady;
    onSizeChangeRef.current = onSizeChange;
    sendMessageRef.current = sendMessage;
    onFileDropRef.current = onFileDrop;
    onSearchOpenRef.current = onSearchOpen;
    searchOpenRef.current = searchOpen;
    onRestoreEndRef.current = onRestoreEnd;

    // Fit and report the measured size, but only while the container is
    // actually laid out. Fitting inside a display:none subtree makes FitAddon
    // misread the container's "100%" computed height as 100px and shrink the
    // grid to ~9×5, which smallest-wins negotiation then imposes on every
    // other client. A skipped fit is picked up by the ResizeObserver when the
    // container becomes visible again.
    const fitIfVisible = useCallback((): TerminalSize | null => {
      const term = termRef.current;
      const fitAddon = fitAddonRef.current;
      const container = containerRef.current;
      if (!term || !fitAddon || !container) return null;
      if (container.clientWidth === 0 || container.clientHeight === 0) {
        wasHiddenRef.current = true;
        return null;
      }
      fitAddon.fit();
      const size = { cols: term.cols, rows: term.rows };
      lastMeasuredSizeRef.current = size;
      onSizeChangeRef.current(size);
      return size;
    }, []);

    // The reopen's read-only phase, held in a ref rather than state: it gates
    // input from inside the onData handler, which is installed once and reads
    // refs, and nothing about it is rendered — the "resuming…" affordance is an
    // overlay over the container, because RIS would wipe anything written into
    // the grid and the snapshot underneath is the whole point.
    const restorePhaseRef = useRef<RestorePhase>(IDLE);
    // Armed when the reopened task's terminal is attached, and the only thing
    // standing between a silent agent and a permanently read-only grid. Long
    // enough that an agent which is going to paint has painted: the resume
    // route has already waited for its start before this client was told which
    // PTY to attach to.
    const restoreTimerRef = useRef<Timer | null>(null);

    const clearRestoreTimer = useCallback(() => {
      if (restoreTimerRef.current) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
    }, []);

    const applyMessage = useCallback((term: Terminal, message: ServerMessage) => {
      switch (message.type) {
        case "attached":
          // Taken from the message, not left to the `ptyId` prop: the prop
          // only catches up on the next render, and input is unblocked here
          // and now. A keystroke in between would be addressed to the
          // terminal we just switched away from, which the server drops as
          // unattached — the character is lost and an error paints into the
          // grid. The next render assigns the same value.
          ptyIdRef.current = message.ptyId;
          attachedRef.current = true;
          term.focus();
          break;

        case "restore":
          // Write RIS (Reset to Initial State) through the write buffer rather
          // than using synchronous term.reset(). term.reset() bypasses the write
          // buffer, so pending writes from the previous session can re-enable
          // modes (like mouse tracking) after the reset. RIS via term.write()
          // is properly ordered: pending old data → RIS → new serialized data.
          term.write('\x1bc');
          term.resize(message.size.cols, message.size.rows);
          if (message.data) {
            term.write(message.data);
          }
          // Restore mouse encoding — the serialize addon preserves the mouse
          // tracking protocol (e.g. 1002h) but not the encoding mode (e.g.
          // SGR/1006h). Without this, apps expecting SGR-encoded mouse reports
          // silently ignore the DEFAULT-encoded ones after a session switch.
          if (message.mouseEncoding === "SGR") {
            term.write('\x1b[?1006h');
          } else if (message.mouseEncoding === "SGR_PIXELS") {
            term.write('\x1b[?1016h');
          }
          // Restore cursor visibility — RIS and the serialize addon both
          // leave DECTCEM in an undefined state, so set it explicitly from
          // the server's authoritative value.
          term.write(message.cursorHidden ? '\x1b[?25l' : '\x1b[?25h');
          term.write(`\x1b[${message.cursor.y + 1};${message.cursor.x + 1}H`);
          // Re-fit terminal to actual container size after restoring session content.
          // The restore resizes the grid to the session's stored size, which may not
          // match this client's container. Fitting ensures the grid fills the container,
          // and onSizeChange sends the actual size to the server for negotiation.
          fitIfVisible();
          break;

        case "data":
          term.write(message.data);
          break;

        case "resize":
          term.resize(message.cols, message.rows);
          break;

        case "exit":
          term.write(`\r\n[Process exited with code ${message.code}]\r\n`);
          attachedRef.current = false;
          break;

        case "error":
          term.write(`\r\n[Error: ${message.message}]\r\n`);
          break;
      }
    }, [fitIfVisible]);

    // The timer's arm of the swap. Same transition the first frame would have
    // caused, so a grid that goes live on a timeout is in the same state as one
    // that went live on the agent's own paint.
    const swapOnTimeout = useCallback(() => {
      restoreTimerRef.current = null;
      const term = termRef.current;
      if (!term || !isRestoring(restorePhaseRef.current)) return;
      const { state, effects } = timeoutRestore(restorePhaseRef.current);
      restorePhaseRef.current = state;
      for (const effect of effects) {
        if (effect.kind === "reset") term.write('\x1bc');
        else applyMessage(term, effect.message);
      }
      onRestoreEndRef.current?.();
    }, [applyMessage]);


    const handleMessage = useCallback((message: ServerMessage) => {
      const term = termRef.current;
      if (!term) return;

        // Idle is the ordinary path and costs one function call: the machine
        // hands every frame straight back. While a reopen is in flight it is
        // what holds the freshly spawned PTY's `restore` back until the agent
        // has something to say, and then swaps the whole grid over in one go.
        const wasRestoring = isRestoring(restorePhaseRef.current);
        const { state, effects } = stepRestore(restorePhaseRef.current, message);
        restorePhaseRef.current = state;
        for (const effect of effects) {
          if (effect.kind === "reset") term.write('\x1bc');
          else applyMessage(term, effect.message);
        }
        if (wasRestoring && !isRestoring(state)) {
          clearRestoreTimer();
          onRestoreEndRef.current?.();
        } else if (state.phase === "restoring" && state.ptyId && !restoreTimerRef.current) {
          // Only once the PTY exists: before that the resume may still be
          // walking its ladder, and each rung has a wait of its own.
          restoreTimerRef.current = setTimeout(swapOnTimeout, RESTORE_SWAP_TIMEOUT_MS);
        }
    }, [applyMessage, clearRestoreTimer, swapOnTimeout]);

    // Expose methods to parent
    useImperativeHandle(ref, () => ({
      handleMessage,
      beginRestore: () => {
        clearRestoreTimer();
        restorePhaseRef.current = beginRestore();
      },
      paintSnapshot: (data: string, size: TerminalSize | null) => {
        const term = termRef.current;
        // Only while the phase still stands: the fetch and the resume race each
        // other, and a snapshot that lost is a picture of the past being drawn
        // over the agent's live output.
        if (!term || !isRestoring(restorePhaseRef.current)) return;
        term.write('\x1bc');
        // The grid the snapshot was taken at when the row remembers one;
        // otherwise this client's own measured grid, which is no worse a guess
        // and usually the right one. A fabricated 80×24 would be neither — it
        // reflows a screen that was never that wide.
        const grid = size ?? lastMeasuredSizeRef.current;
        if (grid) term.resize(grid.cols, grid.rows);
        if (data) term.write(data);
      },
      endRestore: () => {
        clearRestoreTimer();
        restorePhaseRef.current = endRestore();
      },
      send: (msg: ClientMessage) => {
        if (attachedRef.current) {
          sendMessageRef.current(msg);
        }
      },
      getSize: () => lastMeasuredSizeRef.current,
      resetAttached: () => {
        attachedRef.current = false;
      },
      focus: () => {
        termRef.current?.focus();
      },
      getSearchAddon: () => searchAddonRef.current,
    }), [handleMessage, clearRestoreTimer]);

    // Bind this instance to its PTY. The sink is stable and delegates through a
    // ref, so a new `handleMessage` identity does not churn the registration —
    // and re-registering mid-stream would drop whatever the router had queued.
    //
    // Optional on purpose: a terminal rendered outside a provider (a design
    // system preview) simply has no stream, which is not an error.
    const pty = usePtyOptional();
    // The router's own method, not the context value: the value is re-memoized
    // whenever the socket connects or drops, and depending on it would unbind
    // and rebind this terminal mid-stream on every reconnect. The method
    // identity is the router's, which outlives the socket.
    const registerTerminal = pty?.registerTerminal;
    const handleMessageRef = useRef(handleMessage);
    handleMessageRef.current = handleMessage;
    const sinkRef = useRef<PtySink>({
      handleMessage: (message) => handleMessageRef.current(message),
    });

    useEffect(() => {
      if (!registerTerminal || !ptyId || !ready) return;
      return registerTerminal(ptyId, sinkRef.current);
    }, [registerTerminal, ptyId, ready]);

    // Initialize terminal - runs once
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const term = new Terminal({
        cursorBlink: true,
        allowProposedApi: true,
        theme: terminalThemeRef.current,
        fontFamily: cssFontFamilyRef.current,
        ...(fontSizeRef.current ? { fontSize: fontSizeRef.current } : {}),
        // OSC 8 hyperlinks a program prints (osc8-links.ts): without this,
        // xterm asks with a blocking confirm() and opens even file:// URLs.
        linkHandler: OSC8_LINK_HANDLER,
      });
      const fitAddon = new FitAddon();
      const webLinksAddon = new WebLinksAddon();
      const searchAddon = new SearchAddon();
      term.loadAddon(fitAddon);
      term.loadAddon(webLinksAddon);
      term.loadAddon(searchAddon);
      // Inline images, configured in terminal-queries.ts beside the silencer.
      // Loaded *before* it on purpose: xterm runs parser handlers newest-first,
      // so the silencer registered after this wins over the addon's own DA1 and
      // XTSMGRAPHICS replies and the server's answers are the only ones.
      term.loadAddon(new ImageAddon(IMAGE_ADDON_OPTIONS));
      // Kitty graphics placeholders: the server sends the images on a private
      // OSC and this paints them over the U+10EEEE cells that name them. It
      // answers no query, so where it sits against the silencer is moot.
      term.loadAddon(new KittyPlaceholderAddon());
      // The same cell widths for placeholder diacritics as the server's
      // headless terminal, or a large placement's lines would differ.
      installPlaceholderWidths(term);
      // The server's headless terminal answers DA, cursor-position and mode
      // queries for every viewer; this copy must not answer them too, or the
      // program reads a second reply as keystrokes.
      const querySilencer = silenceTerminalQueries(term);
      // A program's own copy (OSC 52) onto this browser's clipboard; reads are
      // refused (terminal-clipboard.ts). Only while this terminal is on screen
      // in a focused window: a hidden tab still receives output. Not gated on
      // the grid having focus, because a /copy sent from the composer is the
      // user's own copy too.
      const clipboardHandler = handleOsc52Clipboard(
        term,
        writeBrowserClipboard,
        () => document.hasFocus() && container.clientWidth > 0 && container.clientHeight > 0,
      );
      term.open(container);

      // While the program has mouse reporting on, a drag is the program's, and
      // on a Mac the way to force a local selection (and so to ⌘C anything
      // Claude Code printed) is Option-drag. The options are set per press
      // from the live tracking mode, in the capture phase so they are in place
      // before xterm's own mousedown reads them (terminal-clipboard.ts).
      const syncOptionClick = () => {
        const next = optionClickOptions(term.modes.mouseTrackingMode);
        if (term.options.macOptionClickForcesSelection !== next.macOptionClickForcesSelection) {
          term.options.macOptionClickForcesSelection = next.macOptionClickForcesSelection;
        }
        if (term.options.altClickMovesCursor !== next.altClickMovesCursor) {
          term.options.altClickMovesCursor = next.altClickMovesCursor;
        }
      };
      container.addEventListener("mousedown", syncOptionClick, true);

      termRef.current = term;
      fitAddonRef.current = fitAddon;
      searchAddonRef.current = searchAddon;

      // The page can load directly on a non-terminal tab route, mounting the
      // terminal inside a display:none subtree — fitIfVisible skips that case.
      // Its onSizeChange is a no-op here: no session is attached yet at mount.
      fitIfVisible();

      // Handle terminal bell
      const bellDisposable = term.onBell(() => {
        playBellSound();
      });

      // Handle terminal input
      // Read-only while a reopen is in flight (§5.5): the grid is holding a
      // picture of the past, and the PTY it would be typed into is a fresh
      // agent that has not drawn its prompt yet — so a keystroke would land
      // somewhere the user cannot see, in a screen they have not been shown.
      const dataDisposable = term.onData((data) => {
        if (attachedRef.current && !isRestoring(restorePhaseRef.current) && ptyIdRef.current) {
          sendMessageRef.current({ type: "input", ptyId: ptyIdRef.current, data });
        }
      });

      // Shift-enter, the search gesture, and anything the shell has claimed.
      term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
        if (ev.key === "Enter" && ev.shiftKey) {
          // Gated identically to onData: shift-enter is input by another door.
          if (
            ev.type === "keydown" &&
            attachedRef.current &&
            !isRestoring(restorePhaseRef.current) &&
            ptyIdRef.current
          ) {
            sendMessageRef.current({
              type: "input",
              ptyId: ptyIdRef.current,
              data: String.fromCharCode(10),
            });
          }
          return false;
        }
        if (isSearchOpenChord(ev)) {
          if (ev.type === "keydown") {
            ev.preventDefault();
            onSearchOpenRef.current?.();
          }
          return false;
        }
        // Everything else the shell claims is asked of one table rather than
        // listed here (keymap.ts). What stood in this place was three
        // hardcoded escapes inherited from v1, two of which named surfaces
        // that had not existed since TASK-28 — ⌘⇧P's command palette and ⌃`'s
        // tab switcher — while every shortcut added since would have meant a
        // fourth. The terminal should not have to know what the shortcuts are,
        // only that a key is not its own — and, for the step chord, whether
        // there is a search bar up to be its own instead.
        if (terminalMustYield(ev, isMac(), searchOpenRef.current)) return false;
        return true;
      });

      // Handle resize (fitIfVisible skips hidden/zero-sized to avoid corruption)
      const resizeObserver = new ResizeObserver(() => {
        const size = fitIfVisible();
        if (!size) return;
        if (!hasInitialFitRef.current || wasHiddenRef.current) {
          hasInitialFitRef.current = true;
          wasHiddenRef.current = false;
        } else {
          setResizeHudSize(size);
          if (resizeHudTimeoutRef.current) clearTimeout(resizeHudTimeoutRef.current);
          resizeHudTimeoutRef.current = setTimeout(() => setResizeHudSize(null), 1500);
        }
      });
      resizeObserver.observe(container);

      // Touch scrolling workaround (fixed in xterm.js 6.1.0, remove when upgraded).
      // xterm 6.0's viewport is a VS Code SmoothScrollableElement, which listens
      // for wheel but not touch, so a finger drag scrolls nothing on its own.
      const screenEl = container.querySelector('.xterm-screen') as HTMLElement | null;
      let touchStartY = 0;
      let accumulatedDelta = 0;
      // Rendered cell height in CSS pixels. Measured per gesture rather than
      // derived from fontSize, which ignores the renderer's line-height rounding.
      const rowHeight = (): number => {
        // term.resize() updates term.rows synchronously but the screen element's
        // height only on the renderer's next frame, so a gesture starting inside
        // that window measures rows against the previous geometry. Reject a
        // result that can't be a cell height rather than scrolling at 8x.
        const fontSize = term.options.fontSize ?? 15;
        const measured = screenEl && term.rows ? screenEl.clientHeight / term.rows : 0;
        const plausible = measured >= fontSize * 0.5 && measured <= fontSize * 3;
        return plausible ? measured : fontSize * 1.2;
      };
      let lineHeight = rowHeight();
      // Apps living in the alt buffer (Claude Code's alt-screen renderer, vim,
      // tmux) scroll themselves: there is no scrollback for scrollLines to move,
      // so the drag has to reach them as wheel input. Dispatching a real wheel
      // event lets xterm pick the encoding — an SGR wheel report when the app has
      // mouse tracking on, cursor keys when it doesn't.
      const scrollByLines = (lines: number, touch: Touch) => {
        const mouseMode = term.modes.mouseTrackingMode;
        const wheelGoesToApp = mouseMode !== 'none' && mouseMode !== 'x10';
        if (!wheelGoesToApp && term.buffer.active.type === 'normal') {
          term.scrollLines(lines);
          return;
        }
        // One event per line: xterm emits a single wheel report per event no
        // matter how large the delta is, so a batched delta would scroll by one.
        const step = Math.sign(lines);
        for (let i = 0; i < Math.abs(lines); i++) {
          screenEl?.dispatchEvent(new WheelEvent("wheel", {
            deltaY: step,
            deltaMode: WheelEvent.DOM_DELTA_LINE,
            clientX: touch.clientX,
            clientY: touch.clientY,
            bubbles: true,
            cancelable: true,
          }));
        }
      };
      // A two-finger drag scrolls like a one-finger drag, so a pinch has to be
      // told apart from one or zooming becomes impossible anywhere over the
      // terminal. Fingers separating further than the gesture has travelled is
      // a pinch; once classified it stays a pinch, and the browser handles it.
      const PINCH_SLOP_PX = 24;
      const touchSpan = (e: TouchEvent): number | null => {
        const [a, b] = [e.touches[0], e.touches[1]];
        return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : null;
      };
      let gestureStartY = 0;
      let startSpan: number | null = null;
      let isPinching = false;
      const handleTouchStart = (e: TouchEvent) => {
        const touch = e.touches[0];
        if (!touch) return;
        touchStartY = touch.clientY;
        gestureStartY = touch.clientY;
        accumulatedDelta = 0;
        lineHeight = rowHeight();
        startSpan = touchSpan(e);
        isPinching = false;
      };
      const handleTouchMove = (e: TouchEvent) => {
        const touch = e.touches[0];
        if (!touch) return;
        const span = touchSpan(e);
        if (!isPinching && span !== null && startSpan !== null) {
          const spread = Math.abs(span - startSpan);
          isPinching = spread > PINCH_SLOP_PX && spread > Math.abs(touch.clientY - gestureStartY);
        }
        if (isPinching) return;
        // Swallow every drag we do handle, multi-touch included: an unhandled
        // one pans the page, which on iOS rubber-bands the whole terminal.
        e.preventDefault();
        const deltaY = touchStartY - touch.clientY;
        touchStartY = touch.clientY;
        accumulatedDelta += deltaY;
        const lines = Math.trunc(accumulatedDelta / lineHeight);
        if (lines !== 0) {
          scrollByLines(lines, touch);
          accumulatedDelta -= lines * lineHeight;
        }
      };
      // Lifting one finger of a multi-touch drag promotes another to touches[0];
      // re-anchor on it so the position jump isn't read as a scroll.
      const handleTouchEnd = (e: TouchEvent) => {
        const touch = e.touches[0];
        if (!touch) return;
        touchStartY = touch.clientY;
        gestureStartY = touch.clientY;
        accumulatedDelta = 0;
        startSpan = touchSpan(e);
      };
      screenEl?.addEventListener("touchstart", handleTouchStart, { passive: true });
      screenEl?.addEventListener("touchmove", handleTouchMove, { passive: false });
      screenEl?.addEventListener("touchend", handleTouchEnd, { passive: true });
      screenEl?.addEventListener("touchcancel", handleTouchEnd, { passive: true });

      // Handle paste with files (screenshots, copied files)
      const handlePaste = (e: ClipboardEvent) => {
        if (e.clipboardData && e.clipboardData.files.length > 0) {
          e.preventDefault();
          onFileDropRef.current?.(Array.from(e.clipboardData.files));
        }
      };
      container.addEventListener("paste", handlePaste, true);

      // Report ready
      setReady(true);
      onReadyRef.current?.();

      return () => {
        bellDisposable.dispose();
        dataDisposable.dispose();
        querySilencer.dispose();
        clipboardHandler.dispose();
        resizeObserver.disconnect();
        if (resizeHudTimeoutRef.current) clearTimeout(resizeHudTimeoutRef.current);
        if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current);
        screenEl?.removeEventListener("touchstart", handleTouchStart);
        screenEl?.removeEventListener("touchmove", handleTouchMove);
        screenEl?.removeEventListener("touchend", handleTouchEnd);
        screenEl?.removeEventListener("touchcancel", handleTouchEnd);
        container.removeEventListener("paste", handlePaste, true);
        container.removeEventListener("mousedown", syncOptionClick, true);
        setReady(false);
        term.dispose();
        termRef.current = null;
        fitAddonRef.current = null;
        searchAddonRef.current = null;
      };
      // Nothing in here but `fitIfVisible`, and that is the point. This effect
      // *builds and disposes the xterm instance*, so anything in the list that
      // changes identity per render tears the user's grid down and rebuilds it
      // on every render — losing the scrollback, the attachment's painted
      // `restore`, and every mode the running program had set. `onReady` used
      // to be here, and a host passing an inline arrow for it got a terminal
      // that rebuilt itself continuously and never showed anything. Every
      // callback this effect uses goes through a ref for that reason; keep it
      // that way.
    }, [fitIfVisible]);

    // The caller's link providers, registered on the grid the init effect built
    // (TASK-86). Kept out of that effect deliberately: this one rebinds when the
    // list changes, and putting it up there would rebuild the whole terminal
    // instead. `ready` is what says the grid exists — each factory is handed the
    // instance, since a provider reads lines out of its buffer.
    //
    // The list's identity is what this keys on, so a caller assembling it must
    // memoise: a fresh array per render would re-register every provider on the
    // grid per render.
    useEffect(() => {
      const term = termRef.current;
      if (!ready || !term || !linkProviders?.length) return;
      const disposables = linkProviders.map((factory) => term.registerLinkProvider(factory(term)));
      return () => disposables.forEach((disposable) => disposable.dispose());
    }, [ready, linkProviders]);

    // Apply terminal theme changes reactively
    useEffect(() => {
      if (termRef.current) {
        termRef.current.options.theme = terminalTheme ?? {};
      }
    }, [terminalTheme]);

    // Apply font changes reactively
    useEffect(() => {
      const term = termRef.current;
      if (!term) return;
      term.options.fontFamily = cssFontFamily;
      document.fonts.load(`16px ${cssFontFamily}`).then(() => {
        fitIfVisible();
      });
    }, [cssFontFamily, fitIfVisible]);

    // Apply font size changes reactively
    useEffect(() => {
      const term = termRef.current;
      if (!term) return;
      term.options.fontSize = fontSize || 15;
      fitIfVisible();
    }, [fontSize, fitIfVisible]);

    return (
      <div
        className="relative w-full h-full p-2"
        // touchAction: the terminal owns panning inside it — the browser's
        // default would scroll the page out from under a drag — but pinch-zoom
        // stays with the browser, since a drag can turn out to be one.
        style={{ backgroundColor: terminalTheme?.background ?? '#000', touchAction: 'pinch-zoom' }}
        onDragEnter={(e) => {
          e.preventDefault();
          dragCounterRef.current++;
          if (e.dataTransfer.types.includes("Files")) setIsDragOver(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => {
          e.preventDefault();
          dragCounterRef.current--;
          if (dragCounterRef.current === 0) setIsDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragCounterRef.current = 0;
          setIsDragOver(false);
          const files = Array.from(e.dataTransfer.files);
          if (files.length > 0) onFileDropRef.current?.(files);
        }}
      >
        <div ref={containerRef} className="w-full h-full" />
        {isDragOver && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 pointer-events-none">
            <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-zinc-500 bg-zinc-900/80 px-10 py-8">
              <Upload className="size-8 text-zinc-400" />
              <span className="text-sm text-zinc-300">Drop files to upload</span>
            </div>
          </div>
        )}
        {resizeHudSize && (
          <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
            <div className="rounded-lg bg-black/70 px-4 py-2 font-mono text-lg text-white shadow-lg">
              {resizeHudSize.cols} × {resizeHudSize.rows}
            </div>
          </div>
        )}
      </div>
    );
  }
);
