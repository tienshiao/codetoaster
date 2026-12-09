import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createSocketConnection, type SocketConnection } from "./socket-connection";
import { createPtyRouter, type PtyRouter } from "./pty-router";
import { useMachineScope } from "./machine-scope";
import { terminalUrl } from "./machines";
import type { ClientMessage } from "../lib/xtmux/types";

export type { PtySink, SocketSubscriber } from "./pty-router";

/**
 * The socket multiplexer (§7.4).
 *
 * This owns the connections; `pty-router.ts` owns the routing rules. Which
 * task is on screen, which PTY a tab is attached to and when to attach are all
 * policy that lives above here — the router only knows ptyIds.
 *
 * One connection and one router per machine (TASK-159.4): this daemon's,
 * opened at once, and one per peer `/api/machines` names, tunnelled through
 * the hub. A component reaches the one its `MachineScope` names through
 * `usePty()`; the task store, which hears every machine, uses `usePtyHub()`.
 */
export interface PtyContextValue
  // The socket's own callbacks are not part of the API a component gets: a
  // consumer that could call `handleConnect` could fake a reconnect and clear
  // every attachment out from under the terminals.
  extends Omit<PtyRouter, "route" | "handleConnect" | "handleDisconnect"> {
  isConnected: boolean;
  /** Client messages that are not PTY traffic: list, kill, acknowledge,
   * project CRUD. */
  send: (message: ClientMessage) => void;
}

/** What `/api/machines` says: this daemon's name and its peers'. */
export interface MachineList {
  self: string;
  peers: string[];
}

export interface PtyHubValue {
  /** Null until `/api/machines` has answered. A daemon without the route
   * answers as one with no peers. */
  machines: MachineList | null;
  /** Every machine with a socket: this one (`undefined`) first, then the
   * peers in the order the hub lists them. */
  keys: readonly (string | undefined)[];
  /** A machine's routing. A machine with no socket — a peer not yet listed,
   * or one since removed — gets an inert, disconnected value rather than this
   * machine's, so nothing meant for it can land here. */
  get: (machine: string | undefined) => PtyContextValue;
}

type MachineKey = string | undefined;

interface Entry {
  router: PtyRouter;
  connection: SocketConnection | null;
  /**
   * Stable across reconnects, deliberately. `isConnected` re-memoizes the
   * context value, and a `send` that changed identity with it would ripple out
   * through every callback built on it — including the terminal's `onReady`,
   * whose identity is in the init effect's dependencies. That effect disposes
   * the xterm instance and builds a new one, so an unstable `send` tears the
   * user's grid down and rebuilds it on every connect and every drop.
   */
  send: (message: ClientMessage) => void;
}

/** The router is built once per machine and outlives every reconnect, because
 * the queues and the attached set are this client's state, not the socket's. */
function makeEntry(): Entry {
  const entry: Entry = {
    router: null!,
    connection: null,
    send: (message) => entry.connection?.send(message),
  };
  entry.router = createPtyRouter(entry.send);
  return entry;
}

function valueOf(entry: Entry, isConnected: boolean): PtyContextValue {
  return { ...entry.router, isConnected, send: entry.send };
}

const INERT: PtyContextValue = valueOf(makeEntry(), false);

/** Null when the hub could not be asked at all: unknown is not "no peers". */
async function fetchMachines(): Promise<MachineList | null> {
  try {
    const response = await fetch("/api/machines");
    // An older daemon has no such route, and has no peers either.
    if (response.status === 404) return { self: "", peers: [] };
    if (!response.ok) return null;
    const body = (await response.json()) as { self?: unknown; peers?: unknown };
    const peers = Array.isArray(body.peers)
      ? body.peers
          .map((p: { name?: unknown }) => p?.name)
          .filter((name): name is string => typeof name === "string" && name !== "")
      : [];
    return { self: typeof body.self === "string" ? body.self : "", peers };
  } catch {
    return null;
  }
}

const MACHINES_RETRY_MS = 5_000;

const sameList =(a: MachineList | null, b: MachineList) =>
  a !== null && a.self === b.self && a.peers.join("\0") === b.peers.join("\0");

const PtyHubContext = createContext<PtyHubValue | null>(null);

export function PtyProvider({ children }: { children: ReactNode }) {
  const entriesRef = useRef<Map<MachineKey, Entry> | null>(null);
  if (entriesRef.current === null) entriesRef.current = new Map([[undefined, makeEntry()]]);
  const entries = entriesRef.current;

  const [machines, setMachines] = useState<MachineList | null>(null);
  const [connected, setConnected] = useState<ReadonlyMap<MachineKey, boolean>>(() => new Map());
  const mountedRef = useRef(false);

  const setMachineConnected = useCallback((key: MachineKey, value: boolean) => {
    setConnected((prev) => (prev.get(key) === value ? prev : new Map(prev).set(key, value)));
  }, []);

  // Asked on every connect of this daemon's socket, the first included: a
  // daemon that restarted may have been given a different list.
  //
  // A failure is retried rather than read as "no peers": the store does not
  // sweep stored layouts, and a deep link does not give up on a task, until
  // the list is known.
  //
  // Latest wins. A `machines` frame can ask while a connect's ask is still in
  // flight, and an older answer landing after a newer one would close the
  // socket of a peer the newer one had just named. An older answer is still
  // taken when nothing newer has been, so a newer ask that fails does not
  // throw away the list an older one brought; only the latest ask retries.
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const askRef = useRef(0);
  const appliedRef = useRef(0);
  const refreshMachines = useCallback(async () => {
    if (retryRef.current !== null) clearTimeout(retryRef.current);
    retryRef.current = null;
    const ask = ++askRef.current;
    const list = await fetchMachines();
    if (!mountedRef.current) return;
    if (!list) {
      if (ask === askRef.current) {
        retryRef.current = setTimeout(() => void refreshMachines(), MACHINES_RETRY_MS);
      }
      return;
    }
    if (ask < appliedRef.current) return;
    appliedRef.current = ask;
    setMachines((prev) => (sameList(prev, list) ? prev : list));
  }, []);

  // The peers' routers exist from the render that first names them, so the
  // values below and any scope naming one are ready before the effect that
  // opens their sockets runs.
  for (const peer of machines?.peers ?? []) {
    if (!entries.has(peer)) entries.set(peer, makeEntry());
  }

  const open = useCallback(
    (key: MachineKey) => {
      const entry = entries.get(key);
      if (!entry || entry.connection) return;
      entry.connection = createSocketConnection({
        url: terminalUrl(key),
        healthyOnOpen: key === undefined,
        onMessage: (message) => {
          // This daemon's peer list changed while it ran — discovery found a
          // machine, or lost one (TASK-159.5) — so ask for it again, and the
          // peers effect below opens or closes the sockets it names. Only
          // ours: a peer's list is the peer's business, and the hub's own is
          // the only one this page draws.
          if (message.type === "machines") {
            if (key === undefined) void refreshMachines();
            return;
          }
          entry.router.route(message);
          // The first proof a peer is really there (see `healthyOnOpen`), and
          // so when its terminals may attach: going by the open, every pane
          // on a dead peer's task would attach and be dropped on each retry.
          if (key !== undefined && message.type === "tasks") {
            entry.connection?.markHealthy();
            setMachineConnected(key, true);
          }
        },
        onConnect: () => {
          if (key === undefined) setMachineConnected(key, true);
          // Still on the open, for a peer too: it is what asks for the list
          // that the snapshot above answers.
          entry.router.handleConnect();
          if (key === undefined) void refreshMachines();
        },
        onDisconnect: () => {
          setMachineConnected(key, false);
          entry.router.handleDisconnect();
        },
      });
    },
    [entries, setMachineConnected, refreshMachines],
  );

  // This daemon's socket opens at once and waits on nothing: the task list,
  // and everything with no peers at all, must not depend on `/api/machines`.
  useEffect(() => {
    mountedRef.current = true;
    open(undefined);
    return () => {
      mountedRef.current = false;
      if (retryRef.current !== null) clearTimeout(retryRef.current);
      retryRef.current = null;
      for (const entry of entries.values()) {
        entry.connection?.close();
        entry.connection = null;
      }
    };
  }, [entries, open]);

  // Peers follow the list: one socket each for the ones it names, and a
  // removed one closed and forgotten. A peer still listed is left alone, so a
  // change to the list does not drop anyone else's terminals.
  useEffect(() => {
    const peers = new Set(machines?.peers ?? []);
    for (const peer of peers) open(peer);
    for (const [key, entry] of entries) {
      if (key === undefined || peers.has(key)) continue;
      entry.connection?.close();
      entries.delete(key);
      setConnected((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    }
  }, [machines, entries, open]);

  // One value per machine, rebuilt only for the machine whose connection
  // changed: a peer dropping must not hand this machine's terminals a new
  // `attach` and re-run every attach effect on the page.
  //
  // `keys` keeps its identity until the list itself changes, for the store's
  // subscription effect, which re-runs on it.
  const keys = useMemo<MachineKey[]>(() => [undefined, ...(machines?.peers ?? [])], [machines]);
  const valuesRef = useRef<Map<MachineKey, PtyContextValue>>(new Map());
  const values = useMemo(() => {
    const next = new Map<MachineKey, PtyContextValue>();
    for (const key of keys) {
      const entry = entries.get(key);
      if (!entry) continue;
      const isConnected = connected.get(key) ?? false;
      const prev = valuesRef.current.get(key);
      next.set(
        key,
        prev && prev.isConnected === isConnected && prev.attach === entry.router.attach
          ? prev
          : valueOf(entry, isConnected),
      );
    }
    valuesRef.current = next;
    return next;
  }, [entries, keys, connected]);

  const hub = useMemo<PtyHubValue>(
    () => ({ machines, keys, get: (machine) => values.get(machine) ?? INERT }),
    [machines, keys, values],
  );

  return <PtyHubContext.Provider value={hub}>{children}</PtyHubContext.Provider>;
}

/** Every machine's routing, for the store that listens to all of them. */
export function usePtyHub(): PtyHubValue {
  const value = useContext(PtyHubContext);
  if (!value) throw new Error("usePtyHub must be used within a PtyProvider");
  return value;
}

/** The routing of the machine the nearest `MachineScope` names — this one,
 * outside any. */
export function usePty(): PtyContextValue {
  const hub = useContext(PtyHubContext);
  const machine = useMachineScope();
  if (!hub) throw new Error("usePty must be used within a PtyProvider");
  return hub.get(machine);
}

/** For components that render outside a provider — a design-system preview of
 * the terminal, say — where routing is simply not available and that is fine. */
export function usePtyOptional(): PtyContextValue | null {
  const hub = useContext(PtyHubContext);
  const machine = useMachineScope();
  return hub ? hub.get(machine) : null;
}
