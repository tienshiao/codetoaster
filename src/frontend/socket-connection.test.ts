import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createSocketConnection } from "./socket-connection";

/**
 * The reconnect loop (TASK-159.4). What matters for a peer is that an open
 * through the hub is not proof the peer is there: the hub accepts the upgrade,
 * then closes it when the peer does not answer, so resetting the backoff on
 * open would retry a dead peer every second for good.
 */

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

const createSocket = (url: string) => new FakeSocket(url) as unknown as WebSocket;

beforeEach(() => {
  FakeSocket.all = [];
  jest.useFakeTimers();
  // No jitter, so the delays are the backoff itself.
  jest.spyOn(Math, "random").mockReturnValue(0.5);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** The delay before the next attempt after a close, in ms. */
function nextDelay(): number {
  const before = FakeSocket.all.length;
  for (let ms = 1; ms <= 60_000; ms++) {
    jest.advanceTimersByTime(1);
    if (FakeSocket.all.length > before) return ms;
  }
  throw new Error("no reconnect");
}

test("a socket healthy on open starts every backoff from a second", () => {
  createSocketConnection({ url: "u", onMessage() {}, onConnect() {}, createSocket });
  for (let i = 0; i < 3; i++) {
    const socket = FakeSocket.all.at(-1)!;
    socket.open();
    socket.close();
    expect(nextDelay()).toBe(1000);
  }
});

test("a peer's backoff grows through opens until it is marked healthy", () => {
  const connection = createSocketConnection({
    url: "u",
    onMessage() {},
    onConnect() {},
    healthyOnOpen: false,
    createSocket,
  });
  const delays: number[] = [];
  for (let i = 0; i < 3; i++) {
    const socket = FakeSocket.all.at(-1)!;
    socket.open();
    socket.close();
    delays.push(nextDelay());
  }
  expect(delays).toEqual([1000, 2000, 4000]);

  FakeSocket.all.at(-1)!.open();
  connection.markHealthy();
  FakeSocket.all.at(-1)!.close();
  expect(nextDelay()).toBe(1000);
});

test("every close is reported, an attempt that never opened included; close() ends it", () => {
  let disconnects = 0;
  const connection = createSocketConnection({
    url: "u",
    onMessage() {},
    onConnect() {},
    onDisconnect: () => disconnects++,
    createSocket,
  });
  FakeSocket.all[0]!.close();
  expect(disconnects).toBe(1);
  nextDelay();

  connection.close();
  expect(disconnects).toBe(1);
  jest.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(2);
});

test("frames are parsed and sends go out only while open", () => {
  const received: unknown[] = [];
  const connection = createSocketConnection({
    url: "u",
    onMessage: (m) => received.push(m),
    onConnect() {},
    createSocket,
  });
  const socket = FakeSocket.all[0]!;
  connection.send({ type: "list" });
  expect(socket.sent).toEqual([]);
  socket.open();
  connection.send({ type: "list" });
  expect(socket.sent).toEqual(['{"type":"list"}']);
  socket.onmessage?.({ data: '{"type":"tasks","list":[]}' });
  socket.onmessage?.({ data: "not json" });
  expect(received).toEqual([{ type: "tasks", list: [] }]);
});
