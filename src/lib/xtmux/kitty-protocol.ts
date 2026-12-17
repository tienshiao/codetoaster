/**
 * What the server and a viewer agree on for kitty graphics with Unicode
 * placeholders (TASK-171). Import-free, so both sides can load it.
 *
 * A program sends a kitty graphics command (`APC G … ST`) carrying an image and
 * a *virtual placement* of so many columns and rows, then prints ordinary text:
 * U+10EEEE cells, each naming the image in its foreground colour and its
 * position inside the placement with combining diacritics. The text reaches the
 * server's headless terminal and every viewer like any other text, so the grid
 * and its restore need nothing new. The pixels are what the server holds back
 * (`kitty-graphics.ts`) and hands each viewer in the private OSC below, which
 * the viewer's painter (`frontend/utils/kitty-placeholder-addon.ts`) keeps and
 * draws over the cells that reference it.
 */

/** The placeholder character. */
export const PLACEHOLDER = 0x10eeee;

/** The private OSC number the server sends viewers images, placements and
 * deletions on. Nothing else uses it; programs' own copies of it are stripped
 * from their output so only the server speaks on it. */
export const VIEWER_OSC = 7377;

export type ViewerMessage =
  /** An image, normalised to PNG. Replaces any earlier image with this id and
   * its placements. */
  | { kind: "image"; id: number; width: number; height: number; base64: string }
  /** A virtual placement of image `id`, `cols` by `rows` cells. */
  | { kind: "place"; id: number; placement: number; cols: number; rows: number }
  /** Forget an image (and its placements), or every image when `id` is null. */
  | { kind: "delete"; id: number | null };

export function encodeViewerMessage(m: ViewerMessage): string {
  switch (m.kind) {
    case "image":
      return `\x1b]${VIEWER_OSC};img;${m.id};${m.width};${m.height};${m.base64}\x1b\\`;
    case "place":
      return `\x1b]${VIEWER_OSC};place;${m.id};${m.placement};${m.cols};${m.rows}\x1b\\`;
    case "delete":
      return `\x1b]${VIEWER_OSC};del;${m.id === null ? "*" : m.id}\x1b\\`;
  }
}

const uint = (s: string | undefined): number | null => (s !== undefined && /^\d{1,10}$/.test(s) ? Number(s) : null);

/** The OSC payload after `VIEWER_OSC;`, as xterm's OSC handler hands it over. */
export function parseViewerMessage(data: string): ViewerMessage | null {
  const parts = data.split(";");
  switch (parts[0]) {
    case "img": {
      const [id, width, height] = [uint(parts[1]), uint(parts[2]), uint(parts[3])];
      const base64 = parts[4];
      if (id === null || !width || !height || !base64 || parts.length !== 5) return null;
      return { kind: "image", id, width, height, base64 };
    }
    case "place": {
      const [id, placement, cols, rows] = [uint(parts[1]), uint(parts[2]), uint(parts[3]), uint(parts[4])];
      if (id === null || placement === null || !cols || !rows || parts.length !== 5) return null;
      return { kind: "place", id, placement, cols, rows };
    }
    case "del": {
      if (parts.length !== 2) return null;
      if (parts[1] === "*") return { kind: "delete", id: null };
      const id = uint(parts[1]);
      return id === null ? null : { kind: "delete", id };
    }
    default:
      return null;
  }
}

/** The combining marks that number a placeholder's row, column and the image
 * id's most significant byte: the mark at index n stands for n. kitty's
 * `gen/rowcolumn-diacritics.txt`, in order. */
export const DIACRITICS: readonly number[] = [
  0x0305,0x030D,0x030E,0x0310,0x0312,0x033D,0x033E,0x033F,0x0346,0x034A,0x034B,0x034C,
  0x0350,0x0351,0x0352,0x0357,0x035B,0x0363,0x0364,0x0365,0x0366,0x0367,0x0368,0x0369,
  0x036A,0x036B,0x036C,0x036D,0x036E,0x036F,0x0483,0x0484,0x0485,0x0486,0x0487,0x0592,
  0x0593,0x0594,0x0595,0x0597,0x0598,0x0599,0x059C,0x059D,0x059E,0x059F,0x05A0,0x05A1,
  0x05A8,0x05A9,0x05AB,0x05AC,0x05AF,0x05C4,0x0610,0x0611,0x0612,0x0613,0x0614,0x0615,
  0x0616,0x0617,0x0657,0x0658,0x0659,0x065A,0x065B,0x065D,0x065E,0x06D6,0x06D7,0x06D8,
  0x06D9,0x06DA,0x06DB,0x06DC,0x06DF,0x06E0,0x06E1,0x06E2,0x06E4,0x06E7,0x06E8,0x06EB,
  0x06EC,0x0730,0x0732,0x0733,0x0735,0x0736,0x073A,0x073D,0x073F,0x0740,0x0741,0x0743,
  0x0745,0x0747,0x0749,0x074A,0x07EB,0x07EC,0x07ED,0x07EE,0x07EF,0x07F0,0x07F1,0x07F3,
  0x0816,0x0817,0x0818,0x0819,0x081B,0x081C,0x081D,0x081E,0x081F,0x0820,0x0821,0x0822,
  0x0823,0x0825,0x0826,0x0827,0x0829,0x082A,0x082B,0x082C,0x082D,0x0951,0x0953,0x0954,
  0x0F82,0x0F83,0x0F86,0x0F87,0x135D,0x135E,0x135F,0x17DD,0x193A,0x1A17,0x1A75,0x1A76,
  0x1A77,0x1A78,0x1A79,0x1A7A,0x1A7B,0x1A7C,0x1B6B,0x1B6D,0x1B6E,0x1B6F,0x1B70,0x1B71,
  0x1B72,0x1B73,0x1CD0,0x1CD1,0x1CD2,0x1CDA,0x1CDB,0x1CE0,0x1DC0,0x1DC1,0x1DC3,0x1DC4,
  0x1DC5,0x1DC6,0x1DC7,0x1DC8,0x1DC9,0x1DCB,0x1DCC,0x1DD1,0x1DD2,0x1DD3,0x1DD4,0x1DD5,
  0x1DD6,0x1DD7,0x1DD8,0x1DD9,0x1DDA,0x1DDB,0x1DDC,0x1DDD,0x1DDE,0x1DDF,0x1DE0,0x1DE1,
  0x1DE2,0x1DE3,0x1DE4,0x1DE5,0x1DE6,0x1DFE,0x20D0,0x20D1,0x20D4,0x20D5,0x20D6,0x20D7,
  0x20DB,0x20DC,0x20E1,0x20E7,0x20E9,0x20F0,0x2CEF,0x2CF0,0x2CF1,0x2DE0,0x2DE1,0x2DE2,
  0x2DE3,0x2DE4,0x2DE5,0x2DE6,0x2DE7,0x2DE8,0x2DE9,0x2DEA,0x2DEB,0x2DEC,0x2DED,0x2DEE,
  0x2DEF,0x2DF0,0x2DF1,0x2DF2,0x2DF3,0x2DF4,0x2DF5,0x2DF6,0x2DF7,0x2DF8,0x2DF9,0x2DFA,
  0x2DFB,0x2DFC,0x2DFD,0x2DFE,0x2DFF,0xA66F,0xA67C,0xA67D,0xA6F0,0xA6F1,0xA8E0,0xA8E1,
  0xA8E2,0xA8E3,0xA8E4,0xA8E5,0xA8E6,0xA8E7,0xA8E8,0xA8E9,0xA8EA,0xA8EB,0xA8EC,0xA8ED,
  0xA8EE,0xA8EF,0xA8F0,0xA8F1,0xAAB0,0xAAB2,0xAAB3,0xAAB7,0xAAB8,0xAABE,0xAABF,0xAAC1,
  0xFE20,0xFE21,0xFE22,0xFE23,0xFE24,0xFE25,0xFE26,0x10A0F,0x10A38,0x1D185,0x1D186,0x1D187,
  0x1D188,0x1D189,0x1D1AA,0x1D1AB,0x1D1AC,0x1D1AD,0x1D242,0x1D243,0x1D244,
];

const DIACRITIC_INDEX = new Map(DIACRITICS.map((cp, i) => [cp, i]));

/** The number a diacritic stands for, or -1 for a mark that is not one. */
export function diacriticValue(codePoint: number): number {
  return DIACRITIC_INDEX.get(codePoint) ?? -1;
}

/** The diacritic standing for `n`, for tests and for anything that writes
 * placeholders itself. */
export function diacritic(n: number): string {
  const cp = DIACRITICS[n];
  if (cp === undefined) throw new RangeError(`no diacritic for ${n}`);
  return String.fromCodePoint(cp);
}

type Width = 0 | 1 | 2;
interface WidthProvider {
  readonly version: string;
  wcwidth(codepoint: number): Width;
  charProperties(codepoint: number, preceding: number): number;
}

/** The Unicode version the provider below registers as. */
export const PLACEHOLDER_UNICODE_VERSION = "6+kitty-placeholders";

/**
 * Make every placeholder diacritic a zero-width combining mark in an xterm
 * (browser or headless), as Unicode has them. xterm's default table predates
 * 134 of the 297, from index 34 on, and gives them a cell of their own: a
 * placeholder at row or column 34 or beyond would spill into the next cell and
 * shift the rest of the line. The server's headless terminal and every viewer
 * install the same provider, so their grids still agree.
 *
 * Wraps the active provider, reached through xterm's internals because the
 * public API registers providers but does not hand them out; without them the
 * terminal keeps its table and only large placements suffer.
 */
export function installPlaceholderWidths(term: { unicode: { register(p: WidthProvider): void; activeVersion: string } }): void {
  const base = (term as unknown as { _core?: { unicodeService?: { _activeProvider?: WidthProvider } } })._core?.unicodeService?._activeProvider;
  if (!base || typeof base.wcwidth !== "function") return;
  const wcwidth = (cp: number): Width => (DIACRITIC_INDEX.has(cp) ? 0 : base.wcwidth(cp));
  term.unicode.register({
    version: PLACEHOLDER_UNICODE_VERSION,
    wcwidth,
    // xterm's own V6 rule, over the widths above: a zero-width character
    // joins the one before it, taking the wider of the two.
    charProperties(codepoint, preceding) {
      let width: number = wcwidth(codepoint);
      let shouldJoin = width === 0 && preceding !== 0;
      if (shouldJoin) {
        const oldWidth = (preceding >> 1) & 3;
        if (oldWidth === 0) shouldJoin = false;
        else if (oldWidth > width) width = oldWidth;
      }
      return ((width & 3) << 1) | (shouldJoin ? 1 : 0);
    },
  });
  term.unicode.activeVersion = PLACEHOLDER_UNICODE_VERSION;
}

/** One cell's placeholder, as far as the cell itself says. */
export interface PlaceholderCell {
  /** The low 24 bits of the image id, from the foreground colour. */
  idLow: number;
  /** The placement id from the underline colour; 0 for any placement. */
  placement: number;
  /** -1 where the diacritic was omitted, to be inferred from the cell to the left. */
  row: number;
  col: number;
  msb: number;
}

/** A placeholder whose row, column and id are all known. */
export interface ResolvedPlaceholder {
  id: number;
  placement: number;
  row: number;
  col: number;
}

/** Read a cell's characters: U+10EEEE followed by up to three diacritics.
 * Null when the cell is not a placeholder. */
export function readPlaceholder(chars: string, idLow: number, placement: number): PlaceholderCell | null {
  if (chars.codePointAt(0) !== PLACEHOLDER) return null;
  const marks: number[] = [];
  // U+10EEEE is two UTF-16 units; the marks follow.
  for (const ch of chars.slice(2)) {
    const v = diacriticValue(ch.codePointAt(0)!);
    if (v < 0) break;
    marks.push(v);
    if (marks.length === 3) break;
  }
  return { idLow, placement, row: marks[0] ?? -1, col: marks[1] ?? -1, msb: marks[2] ?? -1 };
}

/** Fill in what a row's placeholders left out, left to right, by kitty's rules:
 * a missing column continues the cell to the left when it has the same colours
 * (and row, when this cell gives one), a missing id byte is inherited from such
 * a neighbour, and anything still missing is 0. `cells` is one buffer line, with
 * null for every cell that is not a placeholder. */
export function resolveRow(cells: readonly (PlaceholderCell | null)[]): (ResolvedPlaceholder | null)[] {
  const out: (ResolvedPlaceholder | null)[] = [];
  let prev: { cell: PlaceholderCell; row: number; col: number; msb: number } | null = null;
  for (const cell of cells) {
    if (!cell) {
      out.push(null);
      prev = null;
      continue;
    }
    let { row, col, msb } = cell;
    const same = prev !== null && prev.cell.idLow === cell.idLow && prev.cell.placement === cell.placement;
    if (same && prev) {
      if (row < 0) {
        row = prev.row;
        col = prev.col + 1;
        msb = prev.msb;
      } else if (col < 0) {
        if (row === prev.row) {
          col = prev.col + 1;
          msb = prev.msb;
        }
      } else if (msb < 0 && row === prev.row && col === prev.col + 1) {
        msb = prev.msb;
      }
    }
    row = Math.max(row, 0);
    col = Math.max(col, 0);
    msb = Math.max(msb, 0);
    prev = { cell, row, col, msb };
    out.push({ id: (msb * 0x1000000 + cell.idLow) >>> 0, placement: cell.placement, row, col });
  }
  return out;
}

/** The part of xterm's `IBufferCell` the scan reads. */
export interface CellLike {
  getChars(): string;
  isFgRGB(): boolean;
  isFgPalette(): boolean;
  getFgColor(): number;
}

/** The part of xterm's `IBufferLine` the scan reads. */
export interface LineLike<C extends CellLike> {
  getCell(x: number, cell?: C): C | undefined;
  translateToString(trimRight?: boolean): string;
}

/** The low 24 bits of a placeholder's image id from its foreground colour:
 * the RGB value itself, or the palette index. A default foreground names no
 * image, so the cell is not a placeholder. */
export function placeholderIdLow(isRGB: boolean, isPalette: boolean, color: number): number | null {
  if (isRGB) return color & 0xffffff;
  if (isPalette) return color & 0xff;
  return null;
}

const PLACEHOLDER_CHAR = String.fromCodePoint(PLACEHOLDER);

/** One buffer line's placeholders, resolved, indexed by column; null for a
 * line with none, which is nearly every line and so is ruled out with one
 * string search before any cell is read. `cell` is a scratch cell to reuse. */
export function scanLine<C extends CellLike>(line: LineLike<C>, cols: number, cell?: C): (ResolvedPlaceholder | null)[] | null {
  if (!line.translateToString(true).includes(PLACEHOLDER_CHAR)) return null;
  const cells: (PlaceholderCell | null)[] = [];
  let scratch = cell;
  for (let x = 0; x < cols; x++) {
    const c = line.getCell(x, scratch);
    scratch = c ?? scratch;
    const idLow = c ? placeholderIdLow(c.isFgRGB(), c.isFgPalette(), c.getFgColor()) : null;
    // The underline colour carries the placement id, but xterm's API does not
    // expose it; 0 means any placement, which is all Claude Code uses.
    cells.push(c && idLow !== null ? readPlaceholder(c.getChars(), idLow, 0) : null);
  }
  return resolveRow(cells);
}

/** Every image id a placeholder cell names anywhere in a buffer, scrollback
 * included: the images a viewer attaching now could be asked to paint. */
export function referencedImages<C extends CellLike>(
  buffer: { length: number; getLine(y: number): LineLike<C> | undefined; getNullCell(): C },
  cols: number,
): Set<number> {
  const ids = new Set<number>();
  const scratch = buffer.getNullCell();
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    const row = line && scanLine(line, cols, scratch);
    if (row) for (const p of row) if (p) ids.add(p.id);
  }
  return ids;
}
