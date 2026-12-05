import { test, expect, describe, vi, afterEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { MemoryMeter } from "./MemoryMeter";
import { DiskMeter } from "./DiskMeter";
import type { MemoryFigures, VolumeFigures } from "./machine-meters";

/**
 * The memory and disk meters and their cards (TASK-157). As with the CPU
 * meter: the figure, the "high"/"low" that is not colour alone, and a card
 * whose numbers a reader can check, opening on focus as well as the pointer.
 */

const T0 = 1_700_000_000_000;
const GiB = 2 ** 30;
const MiB = 2 ** 20;

const figure = (meter: HTMLElement) => meter.querySelector("[data-figure]")!;

function memory(usedGiB: number, overrides: Partial<MemoryFigures> = {}): MemoryFigures {
  return {
    total: 64 * GiB,
    used: usedGiB * GiB,
    pressure: "normal",
    swap: { used: 5.6 * GiB, total: 7 * GiB },
    breakdown: { app: 23.8 * GiB, wired: 4.65 * GiB, compressed: 12.4 * GiB, cached: 19.6 * GiB },
    ...overrides,
  };
}

const memorySamples = (readings: (MemoryFigures | null)[]) =>
  readings.map((m, i) => ({ at: T0 + i * 2_000, memory: m }));

describe("the memory meter", () => {
  const meter = () => screen.getByRole("meter", { name: "Memory" });

  test("shows the used share, captioned so it is not read as CPU", () => {
    render(<MemoryMeter samples={memorySamples([memory(30), memory(40.8)])} intervalMs={2_000} capacity={300} />);

    expect(figure(meter()).textContent).toBe("64%");
    expect(meter().textContent).toContain("MEM");
    // 40.8 of 64 is 63.74…, to one decimal.
    expect(meter().getAttribute("aria-valuenow")).toBe("63.7");
    expect(meter().getAttribute("aria-valuetext")).toBe("Memory 64% used");
    expect(meter().dataset.high).toBeUndefined();
  });

  test("on macOS, pressure decides high: 70% under warning pressure is high", () => {
    render(
      <MemoryMeter
        samples={memorySamples([memory(45, { pressure: "warn" })])}
        intervalMs={2_000}
        capacity={300}
      />,
    );
    expect(meter().dataset.high).toBe("true");
    expect(meter().getAttribute("aria-valuetext")).toBe("Memory 70% used, pressure warning, high");
    expect(figure(meter()).className).toContain("outline");
  });

  test("and 95% under normal pressure is not", () => {
    render(<MemoryMeter samples={memorySamples([memory(61)])} intervalMs={2_000} capacity={300} />);
    expect(meter().dataset.high).toBeUndefined();
  });

  test("with no reading it is a dash claiming no value", () => {
    render(<MemoryMeter samples={memorySamples([null])} intervalMs={2_000} capacity={300} />);
    expect(figure(meter()).textContent).toBe("–");
    expect(meter().hasAttribute("aria-valuenow")).toBe(false);
    expect(meter().getAttribute("aria-valuetext")).toBe("Memory not measured yet");
  });

  test("its card charts the window and states used, the split, cache, swap and pressure", () => {
    render(
      <MemoryMeter open samples={memorySamples([memory(30), memory(48), memory(40.8)])} intervalMs={2_000} capacity={300} />,
    );

    expect(screen.getByRole("img").getAttribute("aria-label")).toBe(
      "Memory used over the last 10 min: low 47%, peak 75%, now 64%",
    );
    screen.getByText("64% used");
    screen.getByText("40.8 of 64 GB");
    screen.getByText(/peak 75%/);
    screen.getByText("23.8 GB");
    screen.getByText("4.7 GB");
    screen.getByText("12.4 GB");
    screen.getByText("19.6 GB");
    screen.getByText("5.6 of 7 GB");
    screen.getByText("Normal");
  });

  test("a platform without a split or a verdict leaves those lines out", () => {
    render(
      <MemoryMeter
        open
        samples={memorySamples([memory(40, { pressure: null, breakdown: null, swap: null })])}
        intervalMs={2_000}
        capacity={300}
      />,
    );
    expect(screen.queryByText("Of which")).toBeNull();
    expect(screen.queryByText("Cached")).toBeNull();
    expect(screen.queryByText("Pressure")).toBeNull();
    screen.getByText("Swap");
  });
});

const vol = (id: string, holds: string[], freeGiB: number, totalGiB = 926): VolumeFigures => ({
  id,
  holds,
  total: totalGiB * GiB,
  free: freeGiB * GiB,
});

describe("the disk meter", () => {
  const meter = () => screen.getByRole("meter", { name: "Disk space" });

  test("shows the fullest volume's free space in the rail's four characters", () => {
    render(
      <DiskMeter
        samples={[{ at: T0, disk: [vol("1", ["CodeToaster data"], 40), vol("2", ["ext"], 16.66, 1863)] }]}
        intervalMs={2_000}
        capacity={300}
      />,
    );
    expect(figure(meter()).textContent).toBe("17G");
    expect(meter().textContent).toContain("DISK");
    expect(meter().getAttribute("aria-valuetext")).toBe("16.7 GB free of 1.8 TB");
    expect(meter().dataset.high).toBeUndefined();
  });

  test("under ten gigabytes free is low, in words and a box", () => {
    render(
      <DiskMeter
        samples={[{ at: T0, disk: [vol("1", ["CodeToaster data"], 432 / 1024)] }]}
        intervalMs={2_000}
        capacity={300}
      />,
    );
    expect(figure(meter()).textContent).toBe("432M");
    expect(meter().getAttribute("aria-valuetext")).toBe("432 MB free of 926 GB, low");
    expect(meter().dataset.high).toBe("true");
    expect(figure(meter()).className).toContain("font-semibold");
  });

  test("no volume read is a dash", () => {
    render(<DiskMeter samples={[{ at: T0, disk: [] }]} intervalMs={2_000} capacity={300} />);
    expect(figure(meter()).textContent).toBe("–");
    expect(meter().getAttribute("aria-valuetext")).toBe("Disk space not measured yet");
  });

  test("its card lists each volume with what lives there, free of total, and the change", () => {
    const at = (i: number, dataFree: number) => ({
      at: T0 + i * 2_000,
      disk: [
        vol("1", ["CodeToaster data", "codetoaster", "pagetoaster", "atlas", "notes"], dataFree),
        vol("2", ["ext"], 500, 1863),
      ],
    });
    render(<DiskMeter open samples={[at(0, 18), at(1, 17.5), at(2, 16.8)]} intervalMs={2_000} capacity={300} />);

    const list = screen.getByRole("list", { name: "Volumes" });
    const [data, ext] = within(list).getAllByRole("listitem");
    within(data!).getByText("CodeToaster data, codetoaster, pagetoaster +2");
    within(data!).getByText("16.8 GB free");
    within(data!).getByText(/of 926 GB/);
    // Over the four seconds the readings span, not the window they sit in.
    within(data!).getByText("1.2 GB less over 4 s");
    within(ext!).getByText("500 GB free");
    within(ext!).getByText("Steady over 4 s");
  });

  test("a low volume says so in its row, not only in the bar's colour", () => {
    render(
      <DiskMeter
        open
        samples={[{ at: T0, disk: [vol("1", ["CodeToaster data"], 3)] }]}
        intervalMs={2_000}
        capacity={300}
      />,
    );
    const row = within(screen.getByRole("list", { name: "Volumes" })).getByRole("listitem");
    expect(row.dataset.low).toBe("true");
    within(row).getByText("· low");
    screen.getByText("3 GB free · low");
  });

  test("a change under 100 MB is steady, and one reading has no change yet", () => {
    const one = [{ at: T0, disk: [vol("1", ["d"], 50)] }];
    const { unmount } = render(<DiskMeter open samples={one} intervalMs={2_000} capacity={300} />);
    screen.getByText("No change measured yet");
    unmount();

    const small = [
      { at: T0, disk: [{ ...vol("1", ["d"], 50), free: 50 * GiB }] },
      { at: T0 + 2_000, disk: [{ ...vol("1", ["d"], 50), free: 50 * GiB - 40 * MiB }] },
    ];
    render(<DiskMeter open samples={small} intervalMs={2_000} capacity={300} />);
    screen.getByText("Steady over 2 s");
  });
});

describe("what opens them", () => {
  afterEach(() => vi.useRealTimers());

  test("keyboard focus opens either card", () => {
    vi.useFakeTimers();
    render(
      <>
        <MemoryMeter samples={memorySamples([memory(40.8)])} intervalMs={2_000} capacity={300} />
        <DiskMeter samples={[{ at: T0, disk: [vol("1", ["CodeToaster data"], 17)] }]} intervalMs={2_000} capacity={300} />
      </>,
    );
    act(() => screen.getByRole("meter", { name: "Memory" }).focus());
    act(() => void vi.advanceTimersByTime(500));
    screen.getByText("64% used");

    act(() => screen.getByRole("meter", { name: "Disk space" }).focus());
    act(() => void vi.advanceTimersByTime(500));
    // The heading and the volume's own row.
    expect(screen.getAllByText("17 GB free")).toHaveLength(2);
  });
});
