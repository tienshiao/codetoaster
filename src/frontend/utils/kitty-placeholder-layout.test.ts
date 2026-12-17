import { test, expect, describe, afterEach } from "bun:test";
import { Terminal } from "@xterm/headless";
import { diacritic, encodeViewerMessage, type ResolvedPlaceholder } from "@/lib/xtmux/kitty-protocol";
import { fitImage, naturalPlacement, placeholderIdLow, scanLine, tileFor, xterm256 } from "./kitty-placeholder-layout";
import { KittyPlaceholderAddon, type DecodeImage } from "./kitty-placeholder-addon";

const made: Terminal[] = [];
function terminal(cols = 40, rows = 10): Terminal {
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  made.push(term);
  return term;
}
afterEach(() => {
  for (const term of made.splice(0)) term.dispose();
});

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const P = String.fromCodePoint(0x10eeee);

function scan(term: Terminal, y: number): (ResolvedPlaceholder | null)[] | null {
  const line = term.buffer.active.getLine(y)!;
  return scanLine(line, term.cols, term.buffer.active.getNullCell());
}

describe("placeholderIdLow", () => {
  test("RGB foreground is the id", () => {
    expect(placeholderIdLow(true, false, 0xadccb5)).toBe(0xadccb5);
  });
  test("palette foreground is the index", () => {
    expect(placeholderIdLow(false, true, 42)).toBe(42);
  });
  test("default foreground names no image", () => {
    expect(placeholderIdLow(false, false, 0)).toBeNull();
  });
});

describe("fitImage", () => {
  test("a wide image is letterboxed top and bottom, centred", () => {
    expect(fitImage(200, 100, 100, 100)).toEqual({ x: 0, y: 25, w: 100, h: 50 });
  });
  test("a tall image is pillarboxed", () => {
    expect(fitImage(50, 100, 100, 100)).toEqual({ x: 25, y: 0, w: 50, h: 100 });
  });
  test("a small image is scaled up to fit", () => {
    expect(fitImage(10, 10, 40, 20)).toEqual({ x: 10, y: 0, w: 20, h: 20 });
  });
});

describe("naturalPlacement", () => {
  test("rounds up to whole cells, at least one", () => {
    expect(naturalPlacement(100, 50, 8, 16)).toEqual({ cols: 13, rows: 4 });
    expect(naturalPlacement(1, 1, 8, 16)).toEqual({ cols: 1, rows: 1 });
  });
});

describe("tileFor", () => {
  // A 200×100 image in a 100×100 box of 10×10 cells: fitted at y 25..75, half scale.
  const fitted = fitImage(200, 100, 100, 100);
  test("an interior cell maps to its scaled source", () => {
    expect(tileFor(200, 100, fitted, { x: 30, y: 30, w: 10, h: 10 })).toEqual({
      src: { x: 60, y: 10, w: 20, h: 20 },
      dest: { x: 30, y: 30, w: 10, h: 10 },
    });
  });
  test("a cell straddling the letterbox edge gets only the image part", () => {
    expect(tileFor(200, 100, fitted, { x: 0, y: 20, w: 10, h: 10 })).toEqual({
      src: { x: 0, y: 0, w: 20, h: 10 },
      dest: { x: 0, y: 25, w: 10, h: 5 },
    });
  });
  test("a cell all in the letterbox is null", () => {
    expect(tileFor(200, 100, fitted, { x: 0, y: 0, w: 10, h: 10 })).toBeNull();
    expect(tileFor(200, 100, fitted, { x: 0, y: 80, w: 10, h: 10 })).toBeNull();
  });
  test("the source never runs past the image", () => {
    const t = tileFor(200, 100, fitted, { x: 90, y: 70, w: 10.4, h: 10 })!;
    expect(t.src.x + t.src.w).toBeLessThanOrEqual(200);
    expect(t.src.y + t.src.h).toBeLessThanOrEqual(100);
  });
});

describe("xterm256", () => {
  test("cube and greys", () => {
    expect(xterm256(16)).toBe("rgb(0,0,0)");
    expect(xterm256(196)).toBe("rgb(255,0,0)");
    expect(xterm256(231)).toBe("rgb(255,255,255)");
    expect(xterm256(232)).toBe("rgb(8,8,8)");
    expect(xterm256(255)).toBe("rgb(238,238,238)");
    expect(xterm256(15)).toBeNull();
  });
});

describe("scanLine against xterm's own buffer", () => {
  test("Claude Code's rows: RGB id, row and column on every cell", async () => {
    const term = terminal();
    let out = "\x1b[38;2;173;204;181m";
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 13; c++) out += P + diacritic(r) + diacritic(c);
      out += "\r\n";
    }
    await write(term, out.slice(0, -2));
    // xterm folded the marks into the placeholder cell: 13 cells, not 39.
    expect(term.buffer.active.cursorX).toBe(13);
    expect(term.buffer.active.getLine(0)!.getCell(0)!.getWidth()).toBe(1);
    expect(term.buffer.active.getLine(0)!.getCell(13)!.getChars()).toBe("");
    for (let r = 0; r < 5; r++) {
      const row = scan(term, r)!;
      expect(row.slice(0, 13)).toEqual(
        Array.from({ length: 13 }, (_, c) => ({ id: 11390133, placement: 0, row: r, col: c })),
      );
      expect(row[13]).toBeNull();
    }
  });

  test("columns inferred from the first cell's row", async () => {
    const term = terminal();
    await write(term, "ab\x1b[38;2;0;0;7m" + P + diacritic(2) + P + P + "\x1b[39m" + P);
    const row = scan(term, 0)!;
    expect(row.slice(0, 6)).toEqual([
      null,
      null,
      { id: 7, placement: 0, row: 2, col: 0 },
      { id: 7, placement: 0, row: 2, col: 1 },
      { id: 7, placement: 0, row: 2, col: 2 },
      // Default foreground: not an image.
      null,
    ]);
  });

  test("256-colour foreground names the image by palette index", async () => {
    const term = terminal();
    await write(term, "\x1b[38;5;42m" + P + diacritic(0) + diacritic(0) + P + diacritic(0) + diacritic(1));
    expect(scan(term, 0)!.slice(0, 2)).toEqual([
      { id: 42, placement: 0, row: 0, col: 0 },
      { id: 42, placement: 0, row: 0, col: 1 },
    ]);
  });

  test("the id's top byte from the third diacritic", async () => {
    const term = terminal();
    await write(term, "\x1b[38;2;0;0;1m" + P + diacritic(0) + diacritic(0) + diacritic(3));
    expect(scan(term, 0)![0]).toEqual({ id: 0x03000001, placement: 0, row: 0, col: 0 });
  });

  test("a line without placeholders is null", async () => {
    const term = terminal();
    await write(term, "\x1b[38;2;1;2;3mplain text");
    expect(scan(term, 0)).toBeNull();
  });
});

describe("KittyPlaceholderAddon's store", () => {
  // Headless has no renderer, so no onRender; the addon only subscribes to it.
  function withAddon(decode: DecodeImage) {
    const term = terminal();
    (term as unknown as { onRender: () => { dispose(): void } }).onRender = () => ({ dispose() {} });
    const addon = new KittyPlaceholderAddon(decode);
    term.loadAddon(addon as never);
    return { term, addon };
  }
  const bitmap = () => {
    const b = { width: 2, height: 2, closed: false, close() { b.closed = true; } };
    return b;
  };
  const img = (id: number) => encodeViewerMessage({ kind: "image", id, width: 2, height: 2, base64: "AAAA" });

  test("keeps images from the OSC, forgets them on delete and on RIS", async () => {
    const { term, addon } = withAddon(async () => bitmap() as unknown as ImageBitmap);
    await write(term, img(1) + img(2));
    expect(addon.imageCount).toBe(2);
    await write(term, encodeViewerMessage({ kind: "delete", id: 1 }));
    expect(addon.imageCount).toBe(1);
    await write(term, "hello\x1bc");
    expect(addon.imageCount).toBe(0);
    // xterm's own reset still ran.
    expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe("");
    await write(term, img(3) + encodeViewerMessage({ kind: "delete", id: null }));
    expect(addon.imageCount).toBe(0);
  });

  test("an image the browser cannot decode is dropped", async () => {
    const { term, addon } = withAddon(() => Promise.reject(new Error("bad png")));
    await write(term, img(1));
    await Promise.resolve();
    await Promise.resolve();
    expect(addon.imageCount).toBe(0);
  });

  test("the OSC is consumed, not printed", async () => {
    const { term } = withAddon(async () => bitmap() as unknown as ImageBitmap);
    await write(term, img(1) + "x");
    expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe("x");
  });

  test("a decode superseded by a newer image or a delete is closed, not kept", async () => {
    const pending: Array<(b: ImageBitmap) => void> = [];
    const { term } = withAddon(() => new Promise((resolve) => pending.push(resolve)));
    await write(term, img(5) + img(5));
    const first = bitmap();
    pending[0]!(first as unknown as ImageBitmap);
    await Promise.resolve();
    expect(first.closed).toBe(true);

    await write(term, encodeViewerMessage({ kind: "delete", id: 5 }));
    const second = bitmap();
    pending[1]!(second as unknown as ImageBitmap);
    await Promise.resolve();
    expect(second.closed).toBe(true);
  });
});
