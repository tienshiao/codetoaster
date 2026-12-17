import { test, expect, describe } from "bun:test";
import { deflateSync } from "node:zlib";
import { KittyGraphics, parseControl, type ClassicImage } from "./kitty-graphics";
import { encodePng } from "./image-codec";
import { parseViewerMessage, VIEWER_OSC, type ViewerMessage } from "./kitty-protocol";

const CELL = { width: 10, height: 20 };

function png(width: number, height: number): string {
  return Buffer.from(encodePng(new Uint8Array(width * height * 4).fill(200), width, height)).toString("base64");
}

function setup(limits?: { bytes: number }) {
  const replies: string[] = [];
  const classic: ClassicImage[] = [];
  const kitty = new KittyGraphics(
    (r) => replies.push(r),
    CELL,
    (img) => {
      classic.push(img);
      return { headless: "<placeholder>", clients: "<iip>" };
    },
    limits,
  );
  return { kitty, replies, classic };
}

/** The viewer messages in a clients string. */
function messages(clients: string | undefined): ViewerMessage[] {
  if (!clients) return [];
  const out: ViewerMessage[] = [];
  const re = new RegExp(`\\x1b\\]${VIEWER_OSC};([^\\x1b]*)\\x1b\\\\`, "g");
  for (const m of clients.matchAll(re)) out.push(parseViewerMessage(m[1]!)!);
  return out;
}

test("parseControl reads comma-separated single keys", () => {
  expect([...parseControl("a=T,U=1,q=2,f=100,i=7").entries()]).toEqual([
    ["a", "T"], ["U", "1"], ["q", "2"], ["f", "100"], ["i", "7"],
  ]);
});

describe("queries", () => {
  test("Claude Code's probe is answered OK and stores nothing", () => {
    const { kitty, replies } = setup();
    expect(kitty.handle("i=31,s=1,v=1,a=q,t=d,f=24;AAAA")).toBeNull();
    expect(replies).toEqual(["\x1b_Gi=31;OK\x1b\\"]);
    expect(kitty.replay()).toBe("");
  });

  test("a file, temp-file or shared-memory medium is refused with kitty's one error", () => {
    for (const t of ["f", "t", "s"]) {
      const { kitty, replies } = setup();
      kitty.handle(`i=31,s=1,v=1,a=q,t=${t},f=32;${Buffer.from("/etc/passwd").toString("base64")}`);
      expect(replies).toEqual(["\x1b_Gi=31;EBADF:Failed to read image file\x1b\\"]);
    }
  });

  test("raw pixels that come up short are an error", () => {
    const { kitty, replies } = setup();
    kitty.handle("i=31,s=2,v=2,a=q,f=24;AAAA");
    expect(replies[0]).toStartWith("\x1b_Gi=31;ENODATA");
  });

  test("a feature query repeats the keys supported for the action", () => {
    const { kitty, replies } = setup();
    kitty.handle("a=q,i=32,e=T,U=1,C=1");
    expect(replies).toEqual(["\x1b_Gi=32,e=T,U=1;OK\x1b\\"]);
  });

  test("a query without an id is not answered", () => {
    const { kitty, replies } = setup();
    kitty.handle("a=q,s=1,v=1,f=24;AAAA");
    expect(replies).toEqual([]);
  });
});

describe("virtual placements", () => {
  test("Claude Code's thumbnail reaches viewers as an image and a placement, silently", () => {
    const { kitty, replies } = setup();
    const data = png(64, 48);
    const out = kitty.handle(`a=T,U=1,q=2,f=100,i=11390133,c=13,r=5,p=1;${data}`);
    expect(replies).toEqual([]);
    expect(out!.headless).toBe("");
    expect(messages(out!.clients)).toEqual([
      { kind: "image", id: 11390133, width: 64, height: 48, base64: data },
      { kind: "place", id: 11390133, placement: 1, cols: 13, rows: 5 },
    ]);
  });

  test("a chunked upload is held until its last chunk", () => {
    const { kitty } = setup();
    const data = png(8, 8);
    const cut = 16;
    expect(kitty.handle(`a=T,U=1,q=2,f=100,i=5,c=2,r=1,m=1;${data.slice(0, cut)}`)).toBeNull();
    const out = kitty.handle(`m=0;${data.slice(cut)}`);
    expect(messages(out!.clients)[0]).toEqual({ kind: "image", id: 5, width: 8, height: 8, base64: data });
  });

  test("a new command in the middle of a chunked upload abandons it", () => {
    const { kitty } = setup();
    kitty.handle(`a=T,U=1,q=2,f=100,i=5,m=1;${png(8, 8).slice(0, 16)}`);
    kitty.handle("a=d,d=A");
    expect(kitty.handle("m=0;AAAA")).toBeNull();
    expect(kitty.replay()).toBe("");
  });

  test("raw RGB and zlib-compressed payloads are normalised to PNG", () => {
    const { kitty } = setup();
    const rgb = Buffer.alloc(3 * 4 * 2, 0x80);
    const out = kitty.handle(`a=T,U=1,q=2,f=24,s=4,v=2,o=z,i=9;${deflateSync(rgb).toString("base64")}`);
    const [image] = messages(out!.clients);
    expect(image).toMatchObject({ kind: "image", id: 9, width: 4, height: 2 });
    expect(Buffer.from((image as { base64: string }).base64, "base64").subarray(1, 4).toString()).toBe("PNG");
  });

  test("a placement without c and r is sized against the canonical cell", () => {
    const { kitty } = setup();
    const out = kitty.handle(`a=T,U=1,q=2,f=100,i=3;${png(25, 45)}`);
    expect(messages(out!.clients)[1]).toEqual({ kind: "place", id: 3, placement: 0, cols: 3, rows: 3 });
  });

  test("transmit then put sends the pixels only with the first placement", () => {
    const { kitty, replies } = setup();
    expect(kitty.handle(`a=t,f=100,i=4;${png(8, 8)}`)).toBeNull();
    expect(replies).toEqual(["\x1b_Gi=4;OK\x1b\\"]);
    const first = messages(kitty.handle("a=p,U=1,i=4,c=1,r=1,q=1")!.clients);
    expect(first.map((m) => m.kind)).toEqual(["image", "place"]);
    const second = messages(kitty.handle("a=p,U=1,i=4,p=2,c=2,r=1,q=1")!.clients);
    expect(second.map((m) => m.kind)).toEqual(["place"]);
  });

  test("a put of an unknown image is ENOENT", () => {
    const { kitty, replies } = setup();
    kitty.handle("a=p,U=1,i=99");
    expect(replies[0]).toStartWith("\x1b_Gi=99;ENOENT");
  });

  test("an image number gets an id of the terminal's choosing in the reply", () => {
    const { kitty, replies } = setup();
    kitty.handle(`a=T,U=1,f=100,I=13;${png(8, 8)}`);
    expect(replies[0]).toMatch(/^\x1b_Gi=\d+,I=13;OK\x1b\\$/);
    expect(kitty.handle("a=p,U=1,I=13,q=2")).not.toBeNull();
  });

  test("both i and I is EINVAL", () => {
    const { kitty, replies } = setup();
    kitty.handle(`a=t,f=100,i=1,I=2;${png(8, 8)}`);
    expect(replies[0]).toStartWith("\x1b_Gi=1,I=2;EINVAL");
  });
});

describe("deletion, replay and limits", () => {
  test("d=I forgets the image in viewers and in the replay", () => {
    const { kitty } = setup();
    kitty.handle(`a=T,U=1,q=2,f=100,i=7,c=2,r=1;${png(8, 8)}`);
    expect(messages(kitty.handle("a=d,d=I,i=7,q=2")!.clients)).toEqual([{ kind: "delete", id: 7 }]);
    expect(kitty.replay()).toBe("");
    expect(kitty.handle("a=p,U=1,i=7,q=2")).toBeNull();
  });

  test("d=I with p drops that placement only, and frees the data with the last", () => {
    const { kitty } = setup();
    kitty.handle(`a=T,U=1,q=2,f=100,i=7,p=1,c=2,r=1;${png(8, 8)}`);
    kitty.handle("a=p,U=1,i=7,p=2,c=4,r=2,q=2");
    expect(messages(kitty.handle("a=d,d=I,i=7,p=1,q=2")!.clients)).toEqual([
      { kind: "delete", id: 7 },
      { kind: "image", id: 7, width: 8, height: 8, base64: png(8, 8) },
      { kind: "place", id: 7, placement: 2, cols: 4, rows: 2 },
    ]);
    expect(messages(kitty.handle("a=d,d=I,i=7,p=2,q=2")!.clients)).toEqual([{ kind: "delete", id: 7 }]);
    expect(kitty.replay()).toBe("");
    expect(kitty.handle("a=p,U=1,i=7,q=2")).toBeNull();
  });

  test("d=i drops the pixels from viewers but keeps the data for the next put", () => {
    const { kitty } = setup();
    kitty.handle(`a=T,U=1,q=2,f=100,i=7,c=2,r=1;${png(8, 8)}`);
    expect(messages(kitty.handle("a=d,d=i,i=7")!.clients)).toEqual([{ kind: "delete", id: 7 }]);
    expect(kitty.replay()).toBe("");
    expect(messages(kitty.handle("a=p,U=1,i=7,c=2,r=1,q=2")!.clients).map((m) => m.kind)).toEqual(["image", "place"]);
  });

  test("replay re-sends every image viewers hold, with its placements", () => {
    const { kitty } = setup();
    kitty.handle(`a=T,U=1,q=2,f=100,i=1,c=2,r=1;${png(8, 8)}`);
    kitty.handle(`a=T,U=1,q=2,f=100,i=2,c=3,r=2,p=4;${png(8, 8)}`);
    expect(messages(kitty.replay()).map((m) => [m.kind, "id" in m ? m.id : null])).toEqual([
      ["image", 1], ["place", 1], ["image", 2], ["place", 2],
    ]);
  });

  test("replay skips images no placeholder names any more, but keeps ones not printed yet", () => {
    const { kitty } = setup();
    for (const i of [1, 2, 3, 4]) kitty.handle(`a=T,U=1,q=2,f=100,i=${i},c=2,r=1;${png(8, 8)}`);
    // 1 and 3 have left the buffer, 2 and 4 are still in it.
    const imageIds = (out: string) => messages(out).filter((m) => m.kind === "image").map((m) => (m as { id: number }).id);
    expect(imageIds(kitty.replay(new Set([2, 4])))).toEqual([2, 4]);
    // 3 and 4 came after the newest one named, so may be about to be printed.
    expect(imageIds(kitty.replay(new Set([2])))).toEqual([2, 3, 4]);
    // Nothing named: every image is still pending.
    expect(messages(kitty.replay(new Set())).filter((m) => m.kind === "image")).toHaveLength(4);
    // The store keeps the skipped ones: a later placement still finds image 1.
    expect(messages(kitty.handle("a=p,U=1,i=1,c=2,r=1,q=2")!.clients).map((m) => m.kind)).toEqual(["place"]);
  });

  test("re-transmitting an id replaces the image", () => {
    const { kitty } = setup();
    kitty.handle(`a=T,U=1,q=2,f=100,i=1,c=2,r=1;${png(8, 8)}`);
    const out = messages(kitty.handle(`a=T,U=1,q=2,f=100,i=1,c=2,r=1;${png(16, 8)}`)!.clients);
    expect(out.map((m) => m.kind)).toEqual(["delete", "image", "place"]);
    expect(messages(kitty.replay()).filter((m) => m.kind === "image")).toHaveLength(1);
  });

  test("past the byte cap the oldest image is evicted", () => {
    const data = png(8, 8);
    const { kitty } = setup({ bytes: data.length * 2 });
    kitty.handle(`a=T,U=1,q=2,f=100,i=1;${data}`);
    kitty.handle(`a=T,U=1,q=2,f=100,i=2;${data}`);
    const out = messages(kitty.handle(`a=T,U=1,q=2,f=100,i=3;${data}`)!.clients);
    expect(out[0]).toEqual({ kind: "delete", id: 1 });
    expect(messages(kitty.replay()).filter((m) => m.kind === "image").map((m) => (m as { id: number }).id)).toEqual([2, 3]);
  });

  test("reset forgets everything", () => {
    const { kitty } = setup();
    kitty.handle(`a=T,U=1,q=2,f=100,i=1;${png(8, 8)}`);
    kitty.reset();
    expect(kitty.replay()).toBe("");
  });
});

describe("classic placements", () => {
  test("a=T without U goes to the inline-image road with its cell box", () => {
    const { kitty, classic } = setup();
    const out = kitty.handle(`a=T,q=2,f=100,c=4,r=2;${png(40, 40)}`);
    expect(out).toEqual({ headless: "<placeholder>", clients: "<iip>" });
    expect(classic[0]).toMatchObject({ cols: 4, rows: 2 });
  });

  test("C=1 (cursor stays put) is not displayed", () => {
    const { kitty, classic } = setup();
    expect(kitty.handle(`a=T,q=2,f=100,C=1;${png(40, 40)}`)).toBeNull();
    expect(classic).toEqual([]);
  });

  test("a garbage payload is dropped and, with an id, answered", () => {
    const { kitty, replies } = setup();
    expect(kitty.handle("a=T,f=100,i=3;bm90IGEgcG5n")).toBeNull();
    expect(replies[0]).toStartWith("\x1b_Gi=3;EBADPNG");
  });
});
