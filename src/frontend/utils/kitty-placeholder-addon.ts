/**
 * Paints kitty graphics Unicode placeholders (TASK-171). The server keeps the
 * images a program transmitted and hands them to every viewer on a private OSC
 * (`lib/xtmux/kitty-protocol.ts`); the placeholder cells themselves are plain
 * text in the grid. This addon keeps the images and, on every render, draws the
 * slice of an image each visible placeholder cell names onto a canvas over the
 * text layer, so the images scroll, reflow and restore with the text.
 */
import type { IDisposable, ITerminalAddon, Terminal } from "@xterm/xterm";
import { VIEWER_OSC, parseViewerMessage, type ResolvedPlaceholder } from "@/lib/xtmux/kitty-protocol";
import { fitImage, naturalPlacement, rgbCss, scanLine, tileFor, xterm256 } from "./kitty-placeholder-layout";

const PLACEHOLDER_GLYPH = String.fromCodePoint(0x10eeee);

/** Turns an image message's base64 PNG into something to draw; injectable so
 * a test can drive the parser without `createImageBitmap`. */
export type DecodeImage = (base64: string) => Promise<ImageBitmap>;

const decodePng: DecodeImage = (base64) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: "image/png" }));
};

interface StoredImage {
  width: number;
  height: number;
  bitmap: ImageBitmap | null;
}

/** The subset of xterm's private render dimensions read here
 * (`_core._renderService.dimensions`). */
interface RenderDimensions {
  css: { canvas: { width: number; height: number } };
  device: { canvas: { width: number; height: number } };
}

const ANSI_KEYS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;
// xterm's own defaults, for a theme that leaves an ANSI colour out.
const ANSI_DEFAULTS = [
  "#2e3436", "#cc0000", "#4e9a06", "#c4a000", "#3465a4", "#75507b", "#06989a", "#d3d7cf",
  "#555753", "#ef2929", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec",
];

export class KittyPlaceholderAddon implements ITerminalAddon {
  private term: Terminal | null = null;
  private disposables: IDisposable[] = [];
  private images = new Map<number, StoredImage>();
  /** Per image, its placements by id; the Map's order is recording order, so
   * the last entry is the most recent. */
  private placements = new Map<number, Map<number, { cols: number; rows: number }>>();
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  /** Whether the canvas may hold pixels, so an empty store clears it once. */
  private dirty = false;
  private frame: number | null = null;
  private computedBg: string | null = null;

  constructor(private readonly decode: DecodeImage = decodePng) {}

  activate(term: Terminal): void {
    this.term = term;
    this.disposables.push(
      term.parser.registerOscHandler(VIEWER_OSC, (data) => {
        this.handle(data);
        return true;
      }),
      // RIS: a restore writes it before the replay that re-sends every live
      // image. False so xterm still runs its own reset.
      term.parser.registerEscHandler({ final: "c" }, () => {
        this.clear();
        return false;
      }),
      // onRender is already coalesced by xterm and runs after the rows are
      // drawn; painting in it keeps images in step with the text on scroll.
      term.onRender(() => this.paint()),
      // Scrolling the viewport re-renders too; these cover the edges where it
      // might not (a resize before the renderer settles, a scroll by API).
      term.onResize(() => this.schedule()),
      term.onScroll(() => this.schedule()),
    );
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.clear();
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
    this.term = null;
  }

  /** How many images are held; for tests. */
  get imageCount(): number {
    return this.images.size;
  }

  private handle(data: string): void {
    const m = parseViewerMessage(data);
    if (!m) return;
    switch (m.kind) {
      case "image": {
        this.forget(m.id);
        const stored: StoredImage = { width: m.width, height: m.height, bitmap: null };
        this.images.set(m.id, stored);
        this.decode(m.base64).then(
          (bitmap) => {
            // Superseded by a newer image for the id, a delete, a reset or
            // dispose while decoding: this bitmap is no one's.
            if (this.images.get(m.id) !== stored) {
              bitmap.close();
              return;
            }
            stored.bitmap = bitmap;
            this.schedule();
          },
          () => {
            // A PNG the browser cannot read: drop it, so its cells are left as
            // text rather than blanked with background for good.
            if (this.images.get(m.id) !== stored) return;
            this.forget(m.id);
            this.schedule();
          },
        );
        break;
      }
      case "place": {
        let byId = this.placements.get(m.id);
        if (!byId) this.placements.set(m.id, (byId = new Map()));
        // Delete first so a re-placement moves to the end, as the most recent.
        byId.delete(m.placement);
        byId.set(m.placement, { cols: m.cols, rows: m.rows });
        this.schedule();
        break;
      }
      case "delete":
        if (m.id === null) this.clear();
        else this.forget(m.id);
        this.schedule();
        break;
    }
  }

  private forget(id: number): void {
    this.images.get(id)?.bitmap?.close();
    this.images.delete(id);
    this.placements.delete(id);
  }

  private clear(): void {
    for (const id of [...this.images.keys()]) this.forget(id);
    this.placements.clear();
    this.schedule();
  }

  /** A repaint outside xterm's own render cycle: a decode finished or the
   * store changed. */
  private schedule(): void {
    if (this.frame !== null || typeof requestAnimationFrame !== "function") return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.paint();
    });
  }

  /** The canvas over the screen, sized to it in device pixels; created on
   * first use and put back if a renderer swap dropped it. */
  private surface(dims: RenderDimensions, screen: HTMLElement): CanvasRenderingContext2D | null {
    if (!this.canvas) {
      const canvas = screen.ownerDocument.createElement("canvas");
      canvas.classList.add("xterm-kitty-placeholder-layer");
      // Positioned (xterm.css places every screen canvas at 0,0) and after the
      // rows, so it draws over the placeholder glyphs; the DOM renderer's
      // selection layer (z-index 1) stays above it, as over addon-image's.
      canvas.style.pointerEvents = "none";
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
    }
    if (this.canvas.parentElement !== screen) screen.appendChild(this.canvas);
    const w = Math.round(dims.device.canvas.width);
    const h = Math.round(dims.device.canvas.height);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const cssW = `${dims.css.canvas.width}px`;
    const cssH = `${dims.css.canvas.height}px`;
    if (this.canvas.style.width !== cssW) this.canvas.style.width = cssW;
    if (this.canvas.style.height !== cssH) this.canvas.style.height = cssH;
    return this.ctx;
  }

  private dimensions(term: Terminal, screen: HTMLElement): RenderDimensions | null {
    // xterm's private render dimensions, as @xterm/addon-image reads them:
    // exact cell geometry in both CSS and device pixels.
    const internal = (term as unknown as { _core?: { _renderService?: { dimensions?: RenderDimensions } } })._core
      ?._renderService?.dimensions;
    if (internal && internal.device.canvas.width > 0 && internal.device.canvas.height > 0) return internal;
    // Without them: the screen element's box, which xterm sizes to the grid.
    const width = screen.clientWidth;
    const height = screen.clientHeight;
    if (!width || !height) return null;
    const dpr = screen.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    return { css: { canvas: { width, height } }, device: { canvas: { width: width * dpr, height: height * dpr } } };
  }

  private paint(): void {
    const term = this.term;
    if (!term) return;
    if (this.images.size === 0) {
      if (this.dirty && this.canvas && this.ctx) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.dirty = false;
      return;
    }
    const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!screen) return;
    const dims = this.dimensions(term, screen);
    if (!dims) return;
    const ctx = this.surface(dims, screen);
    if (!ctx || !this.canvas) return;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.dirty = true;
    this.computedBg = null;

    // Cell geometry in device pixels; the width is fractional in the DOM
    // renderer, so every edge is rounded from it rather than accumulated.
    const cellW = this.canvas.width / term.cols;
    const cellH = this.canvas.height / term.rows;
    const edgeX = (n: number) => Math.round(n * cellW);
    const edgeY = (n: number) => Math.round(n * cellH);
    const buffer = term.buffer.active;
    let scratch = buffer.getNullCell();
    for (let y = 0; y < term.rows; y++) {
      const line = buffer.getLine(buffer.viewportY + y);
      if (!line) continue;
      const row = scanLine(line, term.cols, scratch);
      if (!row) continue;
      this.hideGlyphs(screen, y);
      for (let x = 0; x < row.length; x++) {
        const p = row[x];
        if (!p) continue;
        const image = this.images.get(p.id);
        if (!image) continue;
        const cell = line.getCell(x, scratch);
        if (!cell) continue;
        scratch = cell;
        const left = edgeX(x);
        const top = edgeY(y);
        const right = edgeX(x + 1);
        const bottom = edgeY(y + 1);
        // Cover the glyph first, letterbox included, so no tofu shows.
        ctx.fillStyle = this.background(cell, screen);
        ctx.fillRect(left, top, right - left, bottom - top);
        if (!image.bitmap) continue;
        // One origin for every cell of the placement, from the same rounding
        // as the cell edges, so neighbouring tiles neither overlap nor gap.
        const box = { x: edgeX(x - p.col), y: edgeY(y - p.row) };
        this.drawTile(ctx, image, p, { cellW, cellH, left, top, right, bottom, box });
      }
    }
  }

  /** Make the placeholder text in one rendered row invisible. A browser has no
   * glyph for U+10EEEE and draws a fallback box several cells wide; xterm's DOM
   * renderer squeezes the run with negative letter-spacing, but the boxes still
   * spill past the run's last cell, outside the tiles painted over it. The
   * renderer rebuilds a row's spans every time it draws the row, and this runs
   * from the paint that follows each render, so nothing outlives the text. */
  private hideGlyphs(screen: HTMLElement, y: number): void {
    const rowEl = screen.querySelector(".xterm-rows")?.children[y];
    if (!rowEl) return;
    rowEl.querySelectorAll<HTMLElement>("span").forEach((span) => {
      if (span.textContent?.includes(PLACEHOLDER_GLYPH)) span.style.color = "transparent";
    });
  }

  private drawTile(
    ctx: CanvasRenderingContext2D,
    image: StoredImage,
    p: ResolvedPlaceholder,
    at: {
      cellW: number;
      cellH: number;
      left: number;
      top: number;
      right: number;
      bottom: number;
      box: { x: number; y: number };
    },
  ): void {
    const { cols, rows } = this.placementFor(p, image, at.cellW, at.cellH);
    if (p.col >= cols || p.row >= rows) return;
    // The cell's rectangle in the placement's box, in device pixels: the same
    // snapped edges, shifted so the box starts at 0.
    const boxLeft = at.box.x;
    const boxTop = at.box.y;
    const bitmap = image.bitmap!;
    const fitted = fitImage(bitmap.width, bitmap.height, cols * at.cellW, rows * at.cellH);
    const cellRect = { x: at.left - boxLeft, y: at.top - boxTop, w: at.right - at.left, h: at.bottom - at.top };
    const tile = tileFor(bitmap.width, bitmap.height, fitted, cellRect);
    if (!tile) return;
    ctx.drawImage(
      bitmap,
      tile.src.x, tile.src.y, tile.src.w, tile.src.h,
      tile.dest.x + boxLeft, tile.dest.y + boxTop, tile.dest.w, tile.dest.h,
    );
  }

  /** The placement a cell names, else the image's latest, else the image at
   * its natural size (in CSS pixels, so a device-pixel cell is scaled back). */
  private placementFor(p: ResolvedPlaceholder, image: StoredImage, cellW: number, cellH: number) {
    const byId = this.placements.get(p.id);
    const named = p.placement ? byId?.get(p.placement) : undefined;
    if (named) return named;
    if (byId && byId.size > 0) return [...byId.values()][byId.size - 1]!;
    const dpr = this.canvas?.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    return naturalPlacement(image.width, image.height, cellW / dpr, cellH / dpr);
  }

  private background(cell: ReturnType<Terminal["buffer"]["active"]["getNullCell"]>, screen: HTMLElement): string {
    // An inverse cell shows its foreground as background.
    const inverse = cell.isInverse() !== 0;
    const rgb = inverse ? cell.isFgRGB() : cell.isBgRGB();
    const palette = inverse ? cell.isFgPalette() : cell.isBgPalette();
    const color = inverse ? cell.getFgColor() : cell.getBgColor();
    if (rgb) return rgbCss(color);
    if (palette) {
      if (color < 16) return this.term?.options.theme?.[ANSI_KEYS[color]!] ?? ANSI_DEFAULTS[color]!;
      const c = xterm256(color);
      if (c) return c;
    }
    const theme = this.term?.options.theme;
    const fallback = inverse ? theme?.foreground : theme?.background;
    if (fallback) return fallback;
    // Read once per paint: a style recalculation per cell adds up.
    this.computedBg ??= getComputedStyle(screen.closest(".xterm") ?? screen).backgroundColor;
    return this.computedBg;
  }
}
