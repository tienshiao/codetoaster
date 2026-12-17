import { test, expect, afterEach, beforeEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pty, TERMINAL_NAME } from "./pty";
import { encodePng } from "./image-codec";
import { diacritic, VIEWER_OSC } from "./kitty-protocol";
import type { ClientInfo, ServerMessage } from "./types";
import { TEST_SHELL } from "../../../test/shell";
import { waitFor } from "../../../test/wait";

// TASK-171 end to end: what a program running in a PTY gets back when it asks
// about kitty graphics, and what viewers get when it draws with placeholders.

function client(id: string, received: ServerMessage[]): ClientInfo {
  return {
    id,
    ws: { send: (data: string) => received.push(JSON.parse(data)) } as unknown as ClientInfo["ws"],
    size: { cols: 80, rows: 24 },
  };
}

// Everything the terminal writes back into the PTY, in order.
function writesInto(pty: Pty): string[] {
  const writes: string[] = [];
  const write = pty.write.bind(pty);
  pty.write = (data: string) => {
    writes.push(data);
    write(data);
  };
  return writes;
}

let dir: string;
let ptys: Pty[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "codetoaster-kitty-"));
});
afterEach(async () => {
  for (const pty of ptys.splice(0)) pty.kill();
  await rm(dir, { recursive: true, force: true });
});

async function run(bytes: string, options = {}): Promise<Pty> {
  const file = join(dir, "out.bin");
  await Bun.write(file, bytes);
  const pty = new Pty("kitty", [TEST_SHELL, "-c", `cat '${file}'; sleep 3`], 80, 24, options);
  ptys.push(pty);
  return pty;
}

// Claude Code's probe, byte for byte: the graphics query, then a Primary DA
// as the sentinel. Support is read from which answer comes first, so the
// graphics one has to be written before the DA's.
test("a kitty graphics query is answered before the Primary DA behind it", async () => {
  const pty = await run("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
  const writes = writesInto(pty);
  expect(await waitFor(() => writes.length >= 2)).toBe(true);
  expect(writes).toEqual(["\x1b_Gi=31;OK\x1b\\", "\x1b[?62;4;9;22c"]);
});

test("XTVERSION names CodeToaster, or whatever the PTY's owner chose", async () => {
  const plain = await run("\x1b[>0q");
  const plainWrites = writesInto(plain);
  const agent = await run("\x1b[>q", { terminalName: "ghostty 1.4.0" });
  const agentWrites = writesInto(agent);
  expect(await waitFor(() => plainWrites.length > 0 && agentWrites.length > 0)).toBe(true);
  expect(TERMINAL_NAME).toMatch(/^CodeToaster\(\d+\.\d+\.\d+\)$/);
  expect(plainWrites).toEqual([`\x1bP>|${TERMINAL_NAME}\x1b\\`]);
  expect(agentWrites).toEqual(["\x1bP>|ghostty 1.4.0\x1b\\"]);
});

test("a placeholder thumbnail reaches viewers as pixels plus text, and survives a reattach", async () => {
  const png = Buffer.from(encodePng(new Uint8Array(20 * 20 * 4).fill(255), 20, 20)).toString("base64");
  const id = 0xadccb5;
  const fg = `\x1b[38;2;${(id >> 16) & 255};${(id >> 8) & 255};${id & 255}m`;
  const cell = (r: number, c: number) => `\u{10EEEE}${diacritic(r)}${diacritic(c)}`;
  const bytes =
    `\x1b_Ga=T,U=1,q=2,f=100,i=${id},c=2,r=2,p=1;${png}\x1b\\` +
    `${fg}${cell(0, 0)}${cell(0, 1)}\x1b[39m\r\n${fg}${cell(1, 0)}${cell(1, 1)}\x1b[39m\r\nDONE`;
  const received: ServerMessage[] = [];
  const pty = await run(bytes);
  const writes = writesInto(pty);
  pty.addClient(client("viewer", received));
  expect(await waitFor(() => pty.serialize().includes("DONE"))).toBe(true);

  // q=2: the program asked for silence.
  expect(writes).toEqual([]);
  const data = received.filter((m) => m.type === "data").map((m) => (m as { data: string }).data).join("");
  expect(data).not.toContain("\x1b_G");
  expect(data).toContain(`\x1b]${VIEWER_OSC};img;${id};20;20;${png}\x1b\\`);
  expect(data).toContain(`\x1b]${VIEWER_OSC};place;${id};1;2;2\x1b\\`);
  expect(data).toContain(cell(1, 1));

  // A later viewer is restored from the image first, then the cells.
  const later: ServerMessage[] = [];
  pty.addClient(client("later", later));
  const restore = (later.find((m) => m.type === "restore") as { data: string } | undefined)?.data ?? "";
  expect(restore.startsWith(`\x1b]${VIEWER_OSC};img;${id};20;20;`)).toBe(true);
  expect(restore.indexOf(`place;${id};1;2;2`)).toBeLessThan(restore.indexOf(cell(0, 0)));
  expect(restore).toContain(cell(1, 1));
});

test("RIS forgets kitty images, so a later restore carries none", async () => {
  const png = Buffer.from(encodePng(new Uint8Array(4 * 4 * 4), 4, 4)).toString("base64");
  const pty = await run(`\x1b_Ga=T,U=1,q=2,f=100,i=9;${png}\x1b\\\x1bcDONE`);
  expect(await waitFor(() => pty.serialize().includes("DONE"))).toBe(true);
  expect(pty.serialize()).not.toContain(`\x1b]${VIEWER_OSC}`);
});

// Kitty commands are handled as they are lifted out of the stream, and the
// headless terminal parses a RIS later: an image sent right behind a RIS has
// to survive it, as it does in every viewer.
test("an image transmitted just after a RIS survives it", async () => {
  const png = Buffer.from(encodePng(new Uint8Array(4 * 4 * 4), 4, 4)).toString("base64");
  const pty = await run(`\x1bc\x1b_Ga=T,U=1,q=2,f=100,i=9;${png}\x1b\\DONE`);
  expect(await waitFor(() => pty.serialize().includes("DONE"))).toBe(true);
  expect(pty.serialize()).toContain(`\x1b]${VIEWER_OSC};img;9;4;4;`);
});
