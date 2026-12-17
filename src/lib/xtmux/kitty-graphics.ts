/**
 * Kitty graphics on the server side of the terminal (TASK-171).
 *
 * A program's `APC G <control> ; <payload> ST` arrives here, lifted out of the
 * PTY's output by `ImageStream`. The server is the terminal the program talks
 * to, so it is the one that answers (`a=q`, and the acknowledgements a command
 * with an id asks for) and the one that keeps the images; a viewer only paints.
 *
 * Two kinds of placement, handled in two different ways:
 *
 * - A *virtual* placement (`U=1`) draws nothing by itself. The program prints
 *   U+10EEEE placeholder cells, ordinary text that the headless terminal and
 *   every viewer lay out identically, and each viewer paints the image over the
 *   cells that reference it. So the image and its placement go to viewers on
 *   the private channel in `kitty-protocol.ts`, the headless terminal gets
 *   nothing, and `replay` hands a reattaching viewer everything still alive.
 *   This is the form Claude Code uses.
 * - A *classic* placement draws at the cursor and moves it. That is what an
 *   iTerm inline image does, so it goes down TASK-98's road: `placeClassic`
 *   boxes it into cells, the headless terminal moves its cursor, the viewers
 *   get an OSC 1337. `C=1` (do not move the cursor) has no equivalent there
 *   and is not displayed.
 *
 * Only direct transmission (`t=d`) is accepted. A file, temporary file or
 * shared-memory medium would have the daemon read whatever path bytes in a
 * terminal name, and delete it for `t=t`; every such request gets kitty's one
 * "could not read" error, so a program falls back to sending the bytes.
 */

import { inflateSync } from "node:zlib";
import { encodePng, readImageHeader } from "./image-codec";
import { PIXEL_LIMIT, SEQUENCE_SIZE_LIMIT } from "./image-stream";
import { encodeViewerMessage } from "./kitty-protocol";

/** Base64 bytes of kitty images one PTY keeps, oldest evicted first. */
export const KITTY_BYTES_LIMIT = 64 * 1024 * 1024;

/** The cell size images without an explicit `c`/`r` are measured against;
 * `inline-images.ts` passes its `CELL`, the one every size query reports. */
export interface Cell {
  width: number;
  height: number;
}

/** What a classic placement needs from the TASK-98 pipeline. */
export interface ClassicImage {
  cols: number;
  rows: number;
  base64: string;
  bytes: number;
}

/** What a command turns into for each side; the same shape as `Substitute`. */
export interface KittyOutput {
  headless: string;
  clients: string;
}

interface Placement {
  cols: number;
  rows: number;
}

interface KittyImage {
  id: number;
  /** The `I` it was created under, if any. */
  number: number;
  width: number;
  height: number;
  /** PNG, base64. */
  base64: string;
  /** Virtual placements, by placement id. */
  placements: Map<number, Placement>;
  /** Whether viewers currently hold the pixels. A lowercase delete keeps the
   * data here but has viewers drop it; the next placement sends it again. */
  sent: boolean;
}

type Control = Map<string, string>;

/** A command's control keys: single-letter keys, comma-separated. */
export function parseControl(s: string): Control {
  const out: Control = new Map();
  for (const part of s.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    out.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return out;
}

function num(control: Control, key: string, fallback = 0): number {
  const v = control.get(key);
  if (v === undefined || !/^-?\d{1,10}$/.test(v)) return fallback;
  return Number(v);
}

class KittyError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const FILE_ERROR = new KittyError("EBADF", "Failed to read image file");

export class KittyGraphics {
  private images = new Map<number, KittyImage>();
  private bytes = 0;
  /** A chunked upload in progress: its first command's control, the parts so far. */
  private upload: { control: Control; parts: string[]; held: number } | null = null;
  /** Ids handed out for `I=` and anonymous images; kept clear of the ids
   * programs choose by counting down from the top of the range. */
  private nextAssigned = 0xffffffff;

  constructor(
    private readonly reply: (data: string) => void,
    private readonly cell: Cell,
    private readonly placeClassic: (image: ClassicImage) => KittyOutput | null,
    private readonly limits = { bytes: KITTY_BYTES_LIMIT },
  ) {}

  /** One captured command (the APC body after `G`). */
  handle(body: string): KittyOutput | null {
    const semi = body.indexOf(";");
    const control = parseControl(semi < 0 ? body : body.slice(0, semi));
    const payload = semi < 0 ? "" : body.slice(semi + 1);

    // A continuation chunk carries only m (and q); everything else came with
    // the first one, and the image is processed once the last arrives.
    if (this.upload) {
      const isContinuation = [...control.keys()].every((k) => k === "m" || k === "q");
      if (isContinuation) {
        this.upload.held += payload.length;
        if (this.upload.held > SEQUENCE_SIZE_LIMIT) {
          // Too big to keep. Swallow the rest of it; answer once it ends.
          const { control: first } = this.upload;
          this.upload.parts = [];
          if (control.get("m") !== "1") {
            this.upload = null;
            this.fail(first, new KittyError("EFBIG", "Image too large"));
          }
          return null;
        }
        this.upload.parts.push(payload);
        if (control.get("m") === "1") return null;
        const { control: first, parts } = this.upload;
        this.upload = null;
        return this.run(first, parts.join(""));
      }
      // A new command before the last chunk: the upload is abandoned.
      this.upload = null;
    }
    if (control.get("m") === "1") {
      const action = control.get("a") ?? "t";
      if (action === "t" || action === "T" || action === "q") {
        this.upload = { control, parts: [payload], held: payload.length };
        return null;
      }
    }
    return this.run(control, payload);
  }

  private run(control: Control, payload: string): KittyOutput | null {
    const action = control.get("a") ?? "t";
    try {
      if (control.has("i") && control.has("I")) throw new KittyError("EINVAL", "Must not specify both i and I");
      switch (action) {
        case "q":
          return this.query(control, payload);
        case "t":
        case "T":
          return this.transmit(control, payload, action === "T");
        case "p":
          return this.put(control);
        case "d":
          return this.delete(control);
        default:
          throw new KittyError("EINVAL", `Unsupported action: ${action}`);
      }
    } catch (e) {
      if (e instanceof KittyError) this.fail(control, e);
      return null;
    }
  }

  /** `a=q`: load without storing, and say whether it worked. A feature query
   * (`e=`) names an action and the keys it would use; the reply repeats the
   * ones this terminal does. */
  private query(control: Control, payload: string): KittyOutput | null {
    const id = num(control, "i");
    if (!id) return null;
    const feature = control.get("e");
    if (feature !== undefined) {
      const keys: string[] = [];
      if (["t", "T", "p", "q", "d"].includes(feature)) {
        keys.push(`e=${feature}`);
        if (control.get("U") === "1" && (feature === "T" || feature === "p")) keys.push("U=1");
        const f = control.get("f");
        if (f && ["24", "32", "100"].includes(f)) keys.push(`f=${f}`);
        if (control.get("o") === "z") keys.push("o=z");
      }
      this.reply(`\x1b_Gi=${id}${keys.length ? "," + keys.join(",") : ""};OK\x1b\\`);
      return null;
    }
    this.load(control, payload);
    // A query is answered whatever q says: it is the question.
    this.reply(`\x1b_Gi=${id};OK\x1b\\`);
    return null;
  }

  private transmit(control: Control, payload: string, display: boolean): KittyOutput | null {
    const loaded = this.load(control, payload);
    const number = num(control, "I");
    let id = num(control, "i");
    if (!id) id = this.assignId();
    // Re-transmitting an id replaces the image and everything placed from it.
    const out: string[] = [];
    if (this.images.has(id)) out.push(this.forget(id));
    const image: KittyImage = { id, number, ...loaded, placements: new Map(), sent: false };
    this.images.set(id, image);
    this.bytes += image.base64.length;
    const evicted = this.evict(id);
    this.ack(control, id);
    let result: KittyOutput = { headless: "", clients: out.join("") + evicted };
    if (display) result = merge(result, this.place(image, control));
    return result.headless || result.clients ? result : null;
  }

  private put(control: Control): KittyOutput | null {
    const image = this.find(control);
    if (!image) throw new KittyError("ENOENT", "No image with the specified id");
    this.ack(control, image.id);
    const out = this.place(image, control);
    return out.headless || out.clients ? out : null;
  }

  private place(image: KittyImage, control: Control): KittyOutput {
    if (control.get("U") === "1") {
      const { cols, rows } = this.cells(image, control);
      const placement = num(control, "p");
      image.placements.set(placement, { cols, rows });
      let clients = "";
      if (!image.sent) {
        clients += encodeViewerMessage({ kind: "image", id: image.id, width: image.width, height: image.height, base64: image.base64 });
        image.sent = true;
      }
      clients += encodeViewerMessage({ kind: "place", id: image.id, placement, cols, rows });
      return { headless: "", clients };
    }
    if (control.get("C") === "1") return { headless: "", clients: "" };
    const { cols, rows } = this.cells(image, control);
    const bytes = Math.floor((image.base64.length * 3) / 4) - (image.base64.endsWith("==") ? 2 : image.base64.endsWith("=") ? 1 : 0);
    return this.placeClassic({ cols, rows, base64: image.base64, bytes }) ?? { headless: "", clients: "" };
  }

  private delete(control: Control): KittyOutput | null {
    // A delete aborts any chunked upload in progress (already dropped by
    // `handle` on seeing a non-continuation command).
    const what = control.get("d") ?? "a";
    const free = what === what.toUpperCase();
    let victims: KittyImage[] = [];
    switch (what.toLowerCase()) {
      case "i": {
        const image = this.images.get(num(control, "i"));
        if (image) victims = [image];
        break;
      }
      case "n": {
        const image = this.find(control);
        if (image) victims = [image];
        break;
      }
      case "r": {
        const [from, to] = [num(control, "x"), num(control, "y")];
        victims = [...this.images.values()].filter((img) => img.id >= from && img.id <= to);
        break;
      }
      default:
        // Every other target is a cell, a column, a z-index or "everything
        // visible": things virtual placements do not have, and classic ones
        // here live in TASK-98's records, which a delete does not reach.
        return null;
    }
    const placement = num(control, "p");
    const byPlacement = placement !== 0 && (what.toLowerCase() === "i" || what.toLowerCase() === "n");
    let clients = "";
    for (const image of victims) {
      if (byPlacement) {
        // One placement of the image. Viewers know placements only by image,
        // so they drop the pixels and get the rest back on the next send. The
        // uppercase form also frees the data once nothing else is placed.
        image.placements.delete(placement);
        if (free && image.placements.size === 0) {
          clients += this.forget(image.id);
          continue;
        }
        if (image.sent) clients += this.unsend(image);
        if (image.placements.size > 0) clients += this.resend(image);
      } else if (free) {
        clients += this.forget(image.id);
      } else {
        image.placements.clear();
        if (image.sent) clients += this.unsend(image);
      }
    }
    return clients ? { headless: "", clients } : null;
  }

  /** How many images the store holds. */
  get size(): number {
    return this.images.size;
  }

  /** RIS: every image goes. The viewer's own RIS handler clears its copy. */
  reset(): void {
    this.images.clear();
    this.bytes = 0;
    this.upload = null;
  }

  /** What a viewer attaching now needs to paint what the buffer holds: the
   * images viewers hold that a placeholder cell still names (`referenced`),
   * and any sent after the newest of those, which the program may not have
   * printed yet. An image whose cells have all left the scrollback is not
   * sent, so a long session does not ship every screenshot it ever pasted on
   * each attach; the store keeps it, and live viewers keep their copy, until
   * a delete or eviction. A program that prints it again later leaves blank
   * cells only in a viewer that attached in between. */
  replay(referenced: ReadonlySet<number> = new Set()): string {
    const all = [...this.images.values()];
    let last = -1;
    all.forEach((image, i) => {
      if (referenced.has(image.id)) last = i;
    });
    let out = "";
    all.forEach((image, i) => {
      if (image.sent && (i > last || referenced.has(image.id))) out += this.resend(image);
    });
    return out;
  }

  private resend(image: KittyImage): string {
    let out = encodeViewerMessage({ kind: "image", id: image.id, width: image.width, height: image.height, base64: image.base64 });
    for (const [placement, { cols, rows }] of image.placements) {
      out += encodeViewerMessage({ kind: "place", id: image.id, placement, cols, rows });
    }
    image.sent = true;
    return out;
  }

  private unsend(image: KittyImage): string {
    image.sent = false;
    return encodeViewerMessage({ kind: "delete", id: image.id });
  }

  private forget(id: number): string {
    const image = this.images.get(id);
    if (!image) return "";
    this.images.delete(id);
    this.bytes -= image.base64.length;
    return image.sent ? encodeViewerMessage({ kind: "delete", id }) : "";
  }

  /** Oldest first, never the one just stored. */
  private evict(keep: number): string {
    let out = "";
    for (const id of this.images.keys()) {
      if (this.bytes <= this.limits.bytes) break;
      if (id !== keep) out += this.forget(id);
    }
    return out;
  }

  /** The image a command names: by id, or the newest with its number. */
  private find(control: Control): KittyImage | undefined {
    const id = num(control, "i");
    if (id) return this.images.get(id);
    const number = num(control, "I");
    if (!number) return undefined;
    let newest: KittyImage | undefined;
    for (const image of this.images.values()) if (image.number === number) newest = image;
    return newest;
  }

  private assignId(): number {
    while (this.images.has(this.nextAssigned)) this.nextAssigned--;
    return this.nextAssigned--;
  }

  /** The cell box a placement takes: `c` and `r` as given, the missing one from
   * the image's aspect ratio, both from its pixel size against the canonical
   * cell when neither is. */
  private cells(image: KittyImage, control: Control): Placement {
    let cols = num(control, "c");
    let rows = num(control, "r");
    const { width: cw, height: ch } = this.cell;
    if (cols > 0 && rows <= 0) rows = Math.ceil((image.height * cols * cw) / image.width / ch);
    else if (rows > 0 && cols <= 0) cols = Math.ceil((image.width * rows * ch) / image.height / cw);
    else if (cols <= 0 && rows <= 0) {
      cols = Math.ceil(image.width / cw);
      rows = Math.ceil(image.height / ch);
    }
    return { cols: Math.max(1, cols), rows: Math.max(1, rows) };
  }

  /** Read a payload into a PNG: decode the base64, inflate `o=z`, and for raw
   * pixels encode them, so a viewer only ever decodes PNG. */
  private load(control: Control, payload: string): { width: number; height: number; base64: string } {
    const medium = control.get("t") ?? "d";
    if (medium !== "d") throw FILE_ERROR;
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) throw new KittyError("EINVAL", "Payload is not base64");
    let data: Uint8Array = Buffer.from(payload, "base64");
    if (control.get("o") === "z") {
      try {
        data = inflateSync(data, { maxOutputLength: PIXEL_LIMIT * 4 });
      } catch {
        throw new KittyError("EINVAL", "Failed to decompress payload");
      }
    }
    const format = control.get("f") ?? "32";
    if (format === "100") {
      const header = readImageHeader(data);
      if (!header || header.mime !== "image/png") throw new KittyError("EBADPNG", "Not a PNG");
      if (header.width * header.height >= PIXEL_LIMIT) throw new KittyError("EFBIG", "Image too large");
      return { width: header.width, height: header.height, base64: control.get("o") === "z" ? Buffer.from(data).toString("base64") : payload };
    }
    if (format !== "24" && format !== "32") throw new KittyError("EINVAL", `Unsupported format: ${format}`);
    const width = num(control, "s");
    const height = num(control, "v");
    if (width <= 0 || height <= 0) throw new KittyError("EINVAL", "Width and height are required for raw pixels");
    if (width * height >= PIXEL_LIMIT) throw new KittyError("EFBIG", "Image too large");
    const bpp = format === "24" ? 3 : 4;
    if (data.length < width * height * bpp) throw new KittyError("ENODATA", "Insufficient image data");
    let rgba: Uint8Array;
    if (bpp === 4) rgba = data.subarray(0, width * height * 4);
    else {
      rgba = new Uint8Array(width * height * 4);
      for (let p = 0, q = 0; p < width * height * 3; p += 3, q += 4) {
        rgba[q] = data[p]!;
        rgba[q + 1] = data[p + 1]!;
        rgba[q + 2] = data[p + 2]!;
        rgba[q + 3] = 255;
      }
    }
    return { width, height, base64: Buffer.from(encodePng(rgba, width, height)).toString("base64") };
  }

  /** The acknowledgement a command with an id or number gets, unless `q`
   * silences it. */
  private ack(control: Control, id: number): void {
    if (num(control, "q") >= 1) return;
    const number = num(control, "I");
    if (!control.has("i") && !number) return;
    const placement = num(control, "p");
    this.reply(`\x1b_Gi=${id}${number ? `,I=${number}` : ""}${placement ? `,p=${placement}` : ""};OK\x1b\\`);
  }

  private fail(control: Control, e: KittyError): void {
    const quiet = num(control, "q");
    const id = num(control, "i");
    const number = num(control, "I");
    // A query is answered whatever q says; anything else only when it named
    // an image and did not ask for silence about failures.
    if (control.get("a") !== "q" && quiet >= 2) return;
    if (!id && !number) return;
    this.reply(`\x1b_G${id ? `i=${id}` : ""}${number ? `${id ? "," : ""}I=${number}` : ""};${e.code}:${e.message}\x1b\\`);
  }
}

function merge(a: KittyOutput, b: KittyOutput): KittyOutput {
  return { headless: a.headless + b.headless, clients: a.clients + b.clients };
}
