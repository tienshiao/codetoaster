import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { useEffect } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { PtyProvider, usePty, usePtyHub, type PtyContextValue } from "./PtyContext";
import { MachineScope } from "./machine-scope";

/**
 * One socket per machine (TASK-159.4), and `usePty()` resolving through the
 * nearest `MachineScope`.
 *
 * Lifecycle, so a mounted provider: when the peer sockets open relative to
 * `/api/machines`, which value a scoped consumer holds, and that a peer's
 * connection changing does not hand this machine's terminals a new value —
 * the identity their attach effects are keyed on.
 */

class FakeSocket {
  static all: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: unknown[] = [];
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    act(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  drop() {
    act(() => this.close());
  }
  receive(message: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(message) }));
  }
}

const socketFor = (machine?: string) =>
  FakeSocket.all.findLast((s) =>
    machine === undefined ? s.url.endsWith("/terminal") : s.url.endsWith(`?machine=${machine}`),
  );

let machinesResponse: () => Response;

beforeEach(() => {
  FakeSocket.all = [];
  machinesResponse = () =>
    new Response(JSON.stringify({ self: "laptop", peers: [{ name: "box" }] }), { status: 200 });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/machines") return machinesResponse();
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Seen {
  local?: PtyContextValue;
  box?: PtyContextValue;
  peers?: string[] | null;
}

function Probe({ seen, slot }: { seen: Seen; slot: "local" | "box" }) {
  seen[slot] = usePty();
  return null;
}

function Hub({ seen }: { seen: Seen }) {
  seen.peers = usePtyHub().machines?.peers ?? null;
  return null;
}

function mount(seen: Seen) {
  return render(
    <PtyProvider>
      <Hub seen={seen} />
      <Probe seen={seen} slot="local" />
      <MachineScope machine="box">
        <Probe seen={seen} slot="box" />
      </MachineScope>
    </PtyProvider>,
  );
}

test("this machine's socket opens at once; a peer's once the hub has named it", async () => {
  const seen: Seen = {};
  mount(seen);

  // Before anything has answered: only this machine's, and the scoped
  // consumer holds an inert value rather than this machine's routing.
  expect(FakeSocket.all.map((s) => s.url)).toEqual([`ws://${location.host}/terminal`]);
  expect(seen.box).not.toBe(seen.local);
  expect(seen.box!.isConnected).toBe(false);

  // The machine list is asked for on connect.
  socketFor()!.open();
  await waitFor(() => expect(socketFor("box")).toBeDefined());
  expect(seen.peers).toEqual(["box"]);
  expect(seen.local!.isConnected).toBe(true);
  expect(seen.box!.isConnected).toBe(false);

  // The hub accepts a peer's socket before it has reached the peer, so an
  // open is not yet a connection: its terminals wait for the peer's own word.
  socketFor("box")!.open();
  expect(seen.box!.isConnected).toBe(false);
  socketFor("box")!.receive({ type: "tasks", list: [], projects: [] });
  expect(seen.box!.isConnected).toBe(true);
});

test("a scoped consumer's traffic goes to its machine's socket, and only there", async () => {
  const seen: Seen = {};
  mount(seen);
  socketFor()!.open();
  await waitFor(() => expect(socketFor("box")).toBeDefined());
  socketFor("box")!.open();
  const local = socketFor()!;
  const box = socketFor("box")!;
  local.sent = [];

  act(() => seen.box!.attach("p1", { cols: 80, rows: 24 }));
  act(() => seen.box!.sendInput("p1", "ls\r"));

  expect(box.sent).toEqual([
    { type: "attach", ptyId: "p1", cols: 80, rows: 24 },
    { type: "input", ptyId: "p1", data: "ls\r" },
  ]);
  expect(local.sent).toEqual([]);
});

test("a peer dropping and coming back leaves this machine's value as it was", async () => {
  const seen: Seen = {};
  mount(seen);
  socketFor()!.open();
  await waitFor(() => expect(socketFor("box")).toBeDefined());
  socketFor("box")!.open();
  socketFor("box")!.receive({ type: "tasks", list: [], projects: [] });
  expect(seen.box!.isConnected).toBe(true);
  const local = seen.local;

  socketFor("box")!.drop();
  expect(seen.box!.isConnected).toBe(false);
  expect(seen.local).toBe(local);
});

test("a daemon without the route has no peers", async () => {
  machinesResponse = () => new Response("not found", { status: 404 });
  const seen: Seen = {};
  mount(seen);
  socketFor()!.open();
  await waitFor(() => expect(seen.peers).toEqual([]));
  expect(FakeSocket.all).toHaveLength(1);
});

test("a peer gone from the list is closed and its consumers go inert", async () => {
  const seen: Seen = {};
  mount(seen);
  socketFor()!.open();
  await waitFor(() => expect(socketFor("box")).toBeDefined());
  socketFor("box")!.open();
  const box = socketFor("box")!;

  // A reconnect asks again, and this time the peer is not configured.
  machinesResponse = () => new Response(JSON.stringify({ self: "laptop", peers: [] }), { status: 200 });
  const first = socketFor()!;
  first.drop();
  // The reconnect is on a backoff of about a second.
  await waitFor(() => expect(socketFor()).not.toBe(first), { timeout: 3000 });
  socketFor()!.open();
  await waitFor(() => expect(seen.peers).toEqual([]));
  expect(box.readyState).toBe(3);
  expect(seen.box!.isConnected).toBe(false);
});

test("a machines frame on this machine's socket opens a socket to the peer it adds", async () => {
  const seen: Seen = {};
  const subscribed: unknown[] = [];
  function Listen() {
    const pty = usePty();
    useEffect(() => pty.subscribe({ onMessage: (m) => subscribed.push(m) }), [pty]);
    return null;
  }
  render(
    <PtyProvider>
      <Hub seen={seen} />
      <Listen />
    </PtyProvider>,
  );
  socketFor()!.open();
  await waitFor(() => expect(socketFor("box")).toBeDefined());
  const box = socketFor("box")!;
  box.open();
  const fetches = () => (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
  const before = fetches();

  // Discovery found a machine while the daemon ran: no reconnect, just the
  // frame, and the list is asked for again.
  machinesResponse = () =>
    new Response(JSON.stringify({ self: "laptop", peers: [{ name: "box" }, { name: "studio" }] }), {
      status: 200,
    });
  socketFor()!.receive({ type: "machines" });
  await waitFor(() => expect(socketFor("studio")).toBeDefined());
  expect(seen.peers).toEqual(["box", "studio"]);
  expect(fetches()).toBe(before + 1);
  // The peer already listed keeps its socket, and the frame is the
  // provider's: nothing subscribed to the socket is handed it.
  expect(socketFor("box")).toBe(box);
  expect(box.readyState).toBe(1);
  expect(subscribed).toEqual([]);

  // A peer's own list is the peer's business.
  box.receive({ type: "machines" });
  expect(fetches()).toBe(before + 1);
});

test("overlapping asks: a newer answer wins, and a newer failure does not discard an older answer", async () => {
  const pending: Array<(r: Response) => void> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url !== "/api/machines") throw new Error(`unexpected fetch ${url}`);
      return new Promise<Response>((resolve) => pending.push(resolve));
    }),
  );
  const list = (...peers: string[]) =>
    new Response(JSON.stringify({ self: "laptop", peers: peers.map((name) => ({ name })) }), {
      status: 200,
    });
  const seen: Seen = {};
  render(
    <PtyProvider>
      <Hub seen={seen} />
    </PtyProvider>,
  );

  // The connect's ask, then a frame's, both out at once; the newer answers
  // first and the older lands after it with a shorter list.
  socketFor()!.open();
  socketFor()!.receive({ type: "machines" });
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => pending[1]!(list("box", "studio")));
  await waitFor(() => expect(seen.peers).toEqual(["box", "studio"]));
  await act(async () => pending[0]!(list("box")));
  expect(seen.peers).toEqual(["box", "studio"]);

  // Two more out at once; this time the newer one fails. The older one's list
  // is still the freshest there is, and is taken.
  socketFor()!.receive({ type: "machines" });
  socketFor()!.receive({ type: "machines" });
  await waitFor(() => expect(pending).toHaveLength(4));
  await act(async () => pending[3]!(new Response("", { status: 500 })));
  await act(async () => pending[2]!(list("box", "studio", "air")));
  await waitFor(() => expect(seen.peers).toEqual(["box", "studio", "air"]));
});
