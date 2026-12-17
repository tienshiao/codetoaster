import { test, expect } from "bun:test";
import { Terminal } from "@xterm/headless";
import {
  DIACRITICS,
  diacritic,
  diacriticValue,
  encodeViewerMessage,
  installPlaceholderWidths,
  referencedImages,
  parseViewerMessage,
  readPlaceholder,
  resolveRow,
  VIEWER_OSC,
  type ViewerMessage,
} from "./kitty-protocol";

test("viewer messages survive encode and parse", () => {
  const all: ViewerMessage[] = [
    { kind: "image", id: 11390133, width: 64, height: 48, base64: "iVBORw0KGgo=" },
    { kind: "place", id: 7, placement: 1, cols: 13, rows: 5 },
    { kind: "delete", id: 7 },
    { kind: "delete", id: null },
  ];
  for (const m of all) {
    const prefix = `\x1b]${VIEWER_OSC};`;
    const seq = encodeViewerMessage(m);
    expect(seq.startsWith(prefix)).toBe(true);
    expect(parseViewerMessage(seq.slice(prefix.length, -2))).toEqual(m);
  }
});

test("a malformed viewer message is null", () => {
  for (const bad of ["", "img;1;2", "img;x;1;1;AAAA", "place;1;0;0;1", "del;", "del;abc", "nope;1"]) {
    expect(parseViewerMessage(bad)).toBeNull();
  }
});

test("the diacritic table is kitty's: 297 marks, numbered in order", () => {
  expect(DIACRITICS).toHaveLength(297);
  expect(diacriticValue(0x0305)).toBe(0);
  expect(diacriticValue(0x030d)).toBe(1);
  expect(diacriticValue(0x1d244)).toBe(296);
  expect(diacriticValue(0x41)).toBe(-1);
});

test("a row's omitted diacritics are inferred left to right", () => {
  const P = "\u{10EEEE}";
  const cells = [readPlaceholder(P + diacritic(3), 42, 0), readPlaceholder(P, 42, 0), readPlaceholder(P, 42, 0)];
  expect(resolveRow(cells)).toEqual([
    { id: 42, placement: 0, row: 3, col: 0 },
    { id: 42, placement: 0, row: 3, col: 1 },
    { id: 42, placement: 0, row: 3, col: 2 },
  ]);
});

test("the third diacritic is the id's top byte, and carries to the right", () => {
  const P = "\u{10EEEE}";
  const cells = [readPlaceholder(P + diacritic(0) + diacritic(0) + diacritic(2), 42, 0), readPlaceholder(P + diacritic(0) + diacritic(1), 42, 0)];
  expect(resolveRow(cells).map((c) => c?.id)).toEqual([42 + (2 << 24), 42 + (2 << 24)]);
});

// xterm's default table gives the later diacritics a cell of their own; the
// provider makes every one of them join the placeholder before it.
test("every diacritic joins its placeholder's cell once the widths are installed", async () => {
  const term = new Terminal({ cols: 400, rows: 2, allowProposedApi: true });
  installPlaceholderWidths(term);
  const line = DIACRITICS.map((_, i) => `\u{10EEEE}${diacritic(0)}${diacritic(i)}`).join("");
  await new Promise<void>((resolve) => term.write(line, resolve));
  expect(term.buffer.active.cursorX).toBe(DIACRITICS.length);
  const cell = term.buffer.active.getLine(0)!.getCell(296)!;
  expect([...cell.getChars()].map((c) => c.codePointAt(0))).toEqual([0x10eeee, 0x0305, 0x1d244]);
  // Ordinary text keeps its widths.
  await new Promise<void>((resolve) => term.write("\r\n漢a", resolve));
  expect(term.buffer.active.cursorX).toBe(3);
  term.dispose();
});

test("referencedImages finds the ids placeholder cells name, scrollback included", async () => {
  const term = new Terminal({ cols: 20, rows: 3, scrollback: 50, allowProposedApi: true });
  installPlaceholderWidths(term);
  const P = "\u{10EEEE}";
  // Image 0x0a0b0c by RGB, image 5 by palette index, with a top byte of 2.
  let out = `\x1b[38;2;10;11;12m${P}${diacritic(0)}${diacritic(0)}${P}\x1b[m\r\n`;
  out += `\x1b[38;5;5m${P}${diacritic(0)}${diacritic(0)}${diacritic(2)}\x1b[m\r\n`;
  out += "plain\r\n".repeat(5);
  await new Promise<void>((resolve) => term.write(out, resolve));
  expect([...referencedImages(term.buffer.active, term.cols)].sort()).toEqual([0x0a0b0c, 5 + (2 << 24)].sort());
  term.dispose();
});
