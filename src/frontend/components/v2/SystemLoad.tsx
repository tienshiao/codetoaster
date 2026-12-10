import { Fact } from "./HoverCardParts";
import { cpuLabel, inWindow, isHighLoad, windowLabel, type LoadPoint } from "./load-chart";
import { CardHeading, PercentChart, RailMeter, Sparkline } from "./meter-parts";

/**
 * How hard the daemon's machine is working, at the foot of the right rail
 * (TASK-149): a sparkline and a percentage always on screen, and on hover or
 * focus a card charting the last few minutes beside the load averages. The
 * memory and disk meters below it (TASK-157) are drawn from the same parts.
 *
 * Plain data in, like every v2 component: the shell does not know there is a
 * socket.
 */

export interface SystemLoadReading extends LoadPoint {
  /** 1, 5 and 15-minute load averages. */
  load: readonly [number, number, number];
  cores: number;
}

export interface SystemLoadIndicatorProps {
  /** Oldest first. Empty until the daemon has said anything. */
  samples: readonly SystemLoadReading[];
  /** The daemon's tick, which is what tells a gap from a sample on its way. */
  intervalMs: number;
  /** How many ticks the daemon keeps: the chart's window. */
  capacity: number;
  /** The machine these readings are from, once there are peers (TASK-162).
   * Named in the card's heading and the meter's name; absent, neither says. */
  machine?: string;
  /** Controlled open state for the card. Only tests pass this. */
  open?: boolean;
  className?: string;
}

const cpuOf = (s: LoadPoint) => s.cpu;

function Card({
  samples,
  intervalMs,
  capacity,
  machine,
}: Pick<SystemLoadIndicatorProps, "samples" | "intervalMs" | "capacity" | "machine">) {
  const windowMs = capacity * intervalMs;
  // After a sleep the ring reaches back past the window; a peak from before
  // it would describe something the chart does not show.
  const shown = inWindow(samples, windowMs);
  const latest = shown.at(-1);
  const measured = shown.map(cpuOf).filter((c): c is number => c !== null);
  const peak = measured.length ? Math.max(...measured) : null;
  const high = isHighLoad(latest?.cpu);
  const summary = measured.length
    ? `CPU over the last ${windowLabel(windowMs)}: low ${cpuLabel(Math.min(...measured))}, ` +
      `peak ${cpuLabel(peak)}, now ${cpuLabel(latest?.cpu)}`
    : `CPU over the last ${windowLabel(windowMs)}: no readings yet`;

  return (
    <>
      <CardHeading title="System load" machine={machine} high={high}>
        {cpuLabel(latest?.cpu)} CPU{high ? " · high" : ""}
      </CardHeading>
      <PercentChart
        samples={shown}
        intervalMs={intervalMs}
        windowMs={windowMs}
        value={cpuOf}
        summary={summary}
      />
      <dl className="flex flex-col gap-1 text-micro">
        <Fact label="Peak">{cpuLabel(peak)}</Fact>
        <Fact label="Load">
          {latest ? (
            <>
              <span className="font-mono tracking-mono">
                {latest.load.map((n) => n.toFixed(2)).join(" / ")}
              </span>
              <span className="text-subtle-foreground"> · 1, 5, 15 min</span>
            </>
          ) : (
            "–"
          )}
        </Fact>
        <Fact label="Cores">{latest ? latest.cores : "–"}</Fact>
      </dl>
    </>
  );
}

/**
 * High load is said three ways, so colour is never the only one: the
 * sparkline and frame turn to the warning tone, the figure is boxed and set
 * bold, and the meter's value text reads "high".
 */
export function SystemLoadIndicator({
  samples,
  intervalMs,
  capacity,
  machine,
  open,
  className,
}: SystemLoadIndicatorProps) {
  const cpu = samples.at(-1)?.cpu ?? null;
  const high = isHighLoad(cpu);
  return (
    <RailMeter
      caption="CPU"
      label="System load"
      machine={machine}
      valueNow={cpu ?? undefined}
      valueText={cpu === null ? "CPU not measured yet" : `CPU ${cpuLabel(cpu)}${high ? ", high" : ""}`}
      high={high}
      graphic={<Sparkline samples={samples} intervalMs={intervalMs} high={high} value={cpuOf} />}
      figure={cpuLabel(cpu)}
      card={<Card samples={samples} intervalMs={intervalMs} capacity={capacity} machine={machine} />}
      open={open}
      className={className}
    />
  );
}
