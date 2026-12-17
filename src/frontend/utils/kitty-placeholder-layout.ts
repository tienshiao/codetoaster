/**
 * The DOM-free half of the kitty placeholder painter (TASK-171): which cells
 * are placeholders, and which part of an image each one shows. The addon in
 * `kitty-placeholder-addon.ts` owns the canvas and the image store; everything
 * here is arithmetic over a buffer, so it runs against `@xterm/headless` in a
 * test.
 */

export { placeholderIdLow, scanLine, type CellLike, type LineLike } from "@/lib/xtmux/kitty-protocol";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where an image of `imgW`×`imgH` lands in a box of `boxW`×`boxH`: scaled,
 * up or down, to fit with its aspect ratio kept, and centred — as kitty does
 * with a placement's rectangle. */
export function fitImage(imgW: number, imgH: number, boxW: number, boxH: number): Rect {
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

/** The cells a placement with no size of its own covers: the image at its
 * natural size, one image pixel per CSS pixel. */
export function naturalPlacement(imgW: number, imgH: number, cellW: number, cellH: number): { cols: number; rows: number } {
  return { cols: Math.max(1, Math.ceil(imgW / cellW)), rows: Math.max(1, Math.ceil(imgH / cellH)) };
}

export interface Tile {
  /** The source rectangle, in image pixels, clamped inside the image. */
  src: Rect;
  /** Where it goes, in the same space as `cell`. */
  dest: Rect;
}

/** The part of the image one cell shows. `fitted` is the image's rectangle in
 * the placement's box (from `fitImage`); `cell` is the cell's rectangle in the
 * same box. Null when the cell is all letterbox. Taking the cell as a rectangle
 * rather than a row and column lets the caller snap its edges to whole device
 * pixels first, so neighbouring tiles meet without a seam. */
export function tileFor(imgW: number, imgH: number, fitted: Rect, cell: Rect): Tile | null {
  const x0 = Math.max(cell.x, fitted.x);
  const y0 = Math.max(cell.y, fitted.y);
  const x1 = Math.min(cell.x + cell.w, fitted.x + fitted.w);
  const y1 = Math.min(cell.y + cell.h, fitted.y + fitted.h);
  if (x1 <= x0 || y1 <= y0) return null;
  const sx = imgW / fitted.w;
  const sy = imgH / fitted.h;
  const srcX = Math.max(0, (x0 - fitted.x) * sx);
  const srcY = Math.max(0, (y0 - fitted.y) * sy);
  const srcW = Math.min(imgW - srcX, (x1 - x0) * sx);
  const srcH = Math.min(imgH - srcY, (y1 - y0) * sy);
  if (srcW <= 0 || srcH <= 0) return null;
  return { src: { x: srcX, y: srcY, w: srcW, h: srcH }, dest: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
}

/** xterm's colours for palette entries 16-255: the 6×6×6 cube, then 24
 * greys. Entries 0-15 come from the theme. */
export function xterm256(index: number): string | null {
  if (index < 16 || index > 255) return null;
  if (index >= 232) {
    const v = 8 + (index - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const levels = [0, 95, 135, 175, 215, 255];
  const i = index - 16;
  return `rgb(${levels[Math.floor(i / 36)]},${levels[Math.floor(i / 6) % 6]},${levels[i % 6]})`;
}

/** A 24-bit RGB value as CSS. */
export function rgbCss(color: number): string {
  return `rgb(${(color >> 16) & 0xff},${(color >> 8) & 0xff},${color & 0xff})`;
}
