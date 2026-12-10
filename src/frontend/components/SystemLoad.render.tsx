import { test, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { LoadSample } from "@/lib/xtmux/types";
import type { SocketSubscriber } from "@/frontend/pty-router";

/**
 * The rail meter, fed the way the app feeds it (TASK-149): frames into the task
 * store's one socket subscriber, through the load store, out of the meter —
 * live, with no reload in between.
 */

const stubs = vi.hoisted(() => ({ subscriber: null as SocketSubscriber | null }));

vi.mock("@/frontend/PtyContext", () => {
  const pty = {
    isConnected: true,
    send: vi.fn(),
    subscribe: (subscriber: SocketSubscriber) => {
      stubs.subscriber = subscriber;
      return () => {
        stubs.subscriber = null;
      };
    },
  };
  const hub = { machines: { self: "", peers: [] }, keys: [undefined], get: () => pty };
  return { usePtyHub: () => hub };
});
vi.mock("@/frontend/hooks/use-notification-sound", () => ({ playNotificationSound: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const { TaskProvider } = await import("@/frontend/TaskContext");
const { SystemLoad } = await import("./SystemLoad");
const { systemLoad, systemLoadOf } = await import("@/frontend/system-load-store");

const GiB = 2 ** 30;

const sample = (at: number, cpu: number, usedGiB = 32, freeGiB = 200): LoadSample => ({
  at,
  cpu,
  load: [1, 1, 1],
  cores: 4,
  memory: { total: 64 * GiB, used: usedGiB * GiB, pressure: null, swap: null, breakdown: null },
  disk: [{ id: "1", holds: ["CodeToaster data"], total: 900 * GiB, free: freeGiB * GiB }],
});

/** The meter's own figure, without its caption. */
const figure = (meter: HTMLElement) => meter.querySelector("[data-figure]")!.textContent;

test("the history on connect, then each tick, then a dash when the socket drops", () => {
  render(
    <TaskProvider>
      <SystemLoad />
    </TaskProvider>,
  );
  const cpu = screen.getByRole("meter", { name: "System load" });
  const memory = screen.getByRole("meter", { name: "Memory" });
  const disk = screen.getByRole("meter", { name: "Disk space" });
  for (const m of [cpu, memory, disk]) expect(figure(m)).toBe("–");

  act(() =>
    stubs.subscriber!.onMessage!({
      type: "loadHistory",
      intervalMs: 2_000,
      capacity: 300,
      samples: [sample(1_000, 12), sample(3_000, 17)],
    }),
  );
  expect(figure(cpu)).toBe("17%");
  expect(figure(memory)).toBe("50%");
  expect(figure(disk)).toBe("200G");

  act(() => stubs.subscriber!.onMessage!({ type: "load", sample: sample(5_000, 91, 60, 4) }));
  expect(figure(cpu)).toBe("91%");
  expect(cpu.getAttribute("aria-valuetext")).toBe("CPU 91%, high");
  expect(figure(memory)).toBe("94%");
  expect(memory.getAttribute("aria-valuetext")).toBe("Memory 94% used, high");
  expect(figure(disk)).toBe("4G");
  expect(disk.getAttribute("aria-valuetext")).toBe("4 GB free of 900 GB, low");

  // A stale figure shown as live is worse than none; the reconnect's history
  // puts it back.
  act(() => stubs.subscriber!.onDisconnect!());
  for (const m of [cpu, memory, disk]) expect(figure(m)).toBe("–");
});

test("a peer's meters read the peer's store and say whose they are", () => {
  systemLoadOf("studio").replace({
    type: "loadHistory",
    intervalMs: 2_000,
    capacity: 300,
    samples: [sample(1_000, 64)],
  });
  const { rerender } = render(<SystemLoad machine="studio" label="studio" />);
  const cpu = screen.getByRole("meter", { name: "System load on studio" });
  expect(figure(cpu)).toBe("64%");
  expect(screen.getByRole("meter", { name: "Memory on studio" })).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Disk space on studio" })).toBeTruthy();

  // Back to a task of this machine's: its own figures, and with no peers to
  // tell apart, no name.
  act(() => systemLoad.reset());
  rerender(<SystemLoad />);
  expect(figure(screen.getByRole("meter", { name: "System load" }))).toBe("–");
});
