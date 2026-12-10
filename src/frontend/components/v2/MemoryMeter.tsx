import { Fact } from "./HoverCardParts";
import { cpuLabel, inWindow, windowLabel } from "./load-chart";
import {
  bytesLabel,
  isHighMemory,
  memoryPercent,
  pressureLabel,
  type MemoryPoint,
} from "./machine-meters";
import { CardHeading, PercentChart, RailMeter, Sparkline } from "./meter-parts";

/**
 * How much of the daemon's machine's memory is in use (TASK-157), under the
 * CPU meter: a sparkline of the used share and its figure, and on hover or
 * focus a card charting the window with what the memory is used by.
 */

export interface MemoryMeterProps {
  /** Oldest first, as the load sampler sends them. */
  samples: readonly MemoryPoint[];
  intervalMs: number;
  capacity: number;
  /** The machine these readings are from, once there are peers (TASK-162). */
  machine?: string;
  open?: boolean;
  className?: string;
}

const pctOf = (s: MemoryPoint) => memoryPercent(s.memory);
/** "40.8 of 64 GB": the unit once, at the end, when both share it. */
function ofLabel(part: number, whole: number): string {
  const p = bytesLabel(part);
  const w = bytesLabel(whole);
  const [pv, pu] = p.split(" ");
  const [, wu] = w.split(" ");
  return pu === wu ? `${pv} of ${w}` : `${p} of ${w}`;
}

function Card({ samples, intervalMs, capacity, machine }: Omit<MemoryMeterProps, "open" | "className">) {
  const windowMs = capacity * intervalMs;
  const shown = inWindow(samples, windowMs);
  const memory = shown.at(-1)?.memory ?? null;
  const pct = memoryPercent(memory);
  const high = isHighMemory(memory);
  const measured = shown.map(pctOf).filter((c): c is number => c !== null);
  const peak = measured.length ? Math.max(...measured) : null;
  const summary = measured.length
    ? `Memory used over the last ${windowLabel(windowMs)}: low ${cpuLabel(Math.min(...measured))}, ` +
      `peak ${cpuLabel(peak)}, now ${cpuLabel(pct)}`
    : `Memory used over the last ${windowLabel(windowMs)}: no readings yet`;
  const parts = memory?.breakdown;

  return (
    <>
      <CardHeading title="Memory" machine={machine} high={high}>
        {cpuLabel(pct)} used{high ? " · high" : ""}
      </CardHeading>
      <PercentChart
        samples={shown}
        intervalMs={intervalMs}
        windowMs={windowMs}
        value={pctOf}
        summary={summary}
      />
      <dl className="flex flex-col gap-1 text-micro">
        <Fact label="Used">
          {memory ? <span className="font-mono tracking-mono">{ofLabel(memory.used, memory.total)}</span> : "–"}
          {peak !== null ? <span className="text-subtle-foreground"> · peak {cpuLabel(peak)}</span> : null}
        </Fact>
        {parts ? (
          <Fact label="Of which">
            {/* One to a line: three figures with their names do not fit the
                card's width on one. */}
            <span className="flex flex-col">
              {(
                [
                  ["app", parts.app],
                  ["wired", parts.wired],
                  ["compressed", parts.compressed],
                ] as const
              ).map(([name, bytes]) => (
                <span key={name}>
                  <span className="font-mono tracking-mono">{bytesLabel(bytes)}</span>
                  <span className="text-subtle-foreground"> {name}</span>
                </span>
              ))}
            </span>
          </Fact>
        ) : null}
        {parts ? (
          <Fact label="Cached">
            <span className="font-mono tracking-mono">{bytesLabel(parts.cached)}</span>
            <span className="text-subtle-foreground"> · reclaimable, not counted</span>
          </Fact>
        ) : null}
        <Fact label="Swap">
          {memory?.swap ? (
            <span className="font-mono tracking-mono">{ofLabel(memory.swap.used, memory.swap.total)}</span>
          ) : (
            "–"
          )}
        </Fact>
        {memory?.pressure ? (
          <Fact label="Pressure">
            <span className={high ? "font-semibold" : undefined}>{pressureLabel(memory.pressure)}</span>
          </Fact>
        ) : null}
      </dl>
    </>
  );
}

/**
 * High is the kernel's pressure verdict where there is one (macOS) and 90%
 * used elsewhere — see `isHighMemory` — and it is said in the warning tone,
 * a boxed bold figure, and "high" in the value text.
 */
export function MemoryMeter({
  samples,
  intervalMs,
  capacity,
  machine,
  open,
  className,
}: MemoryMeterProps) {
  const memory = samples.at(-1)?.memory ?? null;
  const pct = memoryPercent(memory);
  const high = isHighMemory(memory);
  const valueText =
    pct === null
      ? "Memory not measured yet"
      : `Memory ${cpuLabel(pct)} used${memory?.pressure && memory.pressure !== "normal" ? `, pressure ${pressureLabel(memory.pressure).toLowerCase()}` : ""}${high ? ", high" : ""}`;
  return (
    <RailMeter
      caption="MEM"
      label="Memory"
      machine={machine}
      valueNow={pct === null ? undefined : Math.round(pct * 10) / 10}
      valueText={valueText}
      high={high}
      graphic={<Sparkline samples={samples} intervalMs={intervalMs} high={high} value={pctOf} />}
      figure={cpuLabel(pct)}
      card={<Card samples={samples} intervalMs={intervalMs} capacity={capacity} machine={machine} />}
      open={open}
      className={className}
    />
  );
}
