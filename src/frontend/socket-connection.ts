import type { ClientMessage, ServerMessage } from "../lib/xtmux/types";

/**
 * One terminal socket that keeps itself open: connect, and on every close
 * reconnect after an exponential backoff with jitter.
 *
 * A plain object rather than a hook, because the page holds one per machine
 * (TASK-159.4) and the set of machines is only known once `/api/machines` has
 * answered — a hook per socket cannot be called a variable number of times.
 */
export interface SocketConnectionOptions {
  url: string;
  onMessage: (message: ServerMessage) => void;
  onConnect: () => void;
  /** Every close, including an attempt that never opened. */
  onDisconnect?: () => void;
  /**
   * Whether an open socket counts as a healthy one and resets the backoff.
   *
   * True for this daemon's own socket. A peer's goes through the hub, which
   * accepts the upgrade before it has dialled the peer and closes it again if
   * the peer is not there — so an open proves nothing, and resetting on it
   * would retry a dead peer every second for good. Its owner calls
   * `markHealthy` once the peer has actually answered.
   */
  healthyOnOpen?: boolean;
  /** For tests. */
  createSocket?: (url: string) => WebSocket;
}

export interface SocketConnection {
  /** Dropped unless the socket is open, as it always was: everything sent
   * here is re-sent by its owner on the next connect. */
  send: (message: ClientMessage) => void;
  markHealthy: () => void;
  /** Close for good: no reconnect follows, and no callback fires. */
  close: () => void;
}

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

export function createSocketConnection({
  url,
  onMessage,
  onConnect,
  onDisconnect,
  healthyOnOpen = true,
  createSocket = (u) => new WebSocket(u),
}: SocketConnectionOptions): SocketConnection {
  let ws: WebSocket | null = null;
  let closed = false;
  let backoff = INITIAL_BACKOFF_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function connect() {
    if (closed) return;
    const socket = createSocket(url);
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket) return;
      if (healthyOnOpen) backoff = INITIAL_BACKOFF_MS;
      onConnect();
    };

    socket.onmessage = (e) => {
      if (ws !== socket) return;
      let message;
      try {
        message = JSON.parse(e.data);
      } catch {
        return;
      }
      onMessage(message);
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      onDisconnect?.();
      if (closed) return;
      const base = backoff;
      const jitter = base * (0.7 + Math.random() * 0.6); // ±30%
      timer = setTimeout(connect, jitter);
      backoff = Math.min(base * 2, MAX_BACKOFF_MS);
    };
  }

  connect();

  return {
    send(message) {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    },
    markHealthy() {
      backoff = INITIAL_BACKOFF_MS;
    },
    close() {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      const socket = ws;
      // Detached before closing, so the close handler sees a socket that is no
      // longer ours and neither reports nor reconnects.
      ws = null;
      socket?.close();
    },
  };
}
