import type { ReactNode } from "react";
import { cn } from "@/frontend/lib/utils";
import { HoverCardShell } from "./HoverCardParts";
import { percentPaths, windowLabel } from "./load-chart";

/**
 * What the rail's meters share (TASK-149, TASK-157): the meter itself with its
 * caption, figure and hover card, the sparkline, the usage bar and the card's
 * percentage chart. CPU, memory and disk each say what to draw; this is how.
 */

/** The sparkline's width in ticks: under a minute at the daemon's two
 * seconds, which is "what just happened" rather than the card's trend. */
const SPARK_TICKS = 24;
const SPARK = { width: 24, height: 12 };
/** The card's panel is `w-72` with `p-3` and a hairline border: 262px inside. */
const CHART = { width: 260, height: 72, gutter: 30 };

/** Two missed ticks and a half is a gap, not jitter. */
const gapFor = (intervalMs: number) => intervalMs * 2.5;

/** The frame a graphic sits in, so an idle machine is a line along the floor
 * of something rather than a line alone. */
function Frame({ high }: { high: boolean }) {
  return (
    <rect
      x={0.5}
      y={0.5}
      width={SPARK.width - 1}
      height={SPARK.height - 1}
      rx={1.5}
      className={high ? "fill-none stroke-warning" : "fill-none stroke-border"}
    />
  );
}

export function Sparkline<T extends { at: number }>({
  samples,
  intervalMs,
  high,
  value,
}: {
  samples: readonly T[];
  intervalMs: number;
  high: boolean;
  value: (sample: T) => number | null;
}) {
  const end = samples.at(-1)?.at ?? 0;
  const { lines, areas } = percentPaths(
    samples.slice(-SPARK_TICKS - 1),
    { ...SPARK, start: end - SPARK_TICKS * intervalMs, end, maxGapMs: gapFor(intervalMs) },
    value,
  );
  return (
    <svg
      width={SPARK.width}
      height={SPARK.height}
      viewBox={`0 0 ${SPARK.width} ${SPARK.height}`}
      aria-hidden="true"
      className="block flex-none overflow-visible"
    >
      <Frame high={high} />
      {areas.map((d) => (
        <path
          key={d}
          d={d}
          fillOpacity={0.18}
          className={high ? "fill-warning" : "fill-state-busy"}
        />
      ))}
      {lines.map((d) => (
        <path
          key={d}
          d={d}
          fill="none"
          strokeWidth={1.25}
          strokeLinejoin="round"
          strokeLinecap="round"
          className={high ? "stroke-warning" : "stroke-state-busy"}
        />
      ))}
    </svg>
  );
}

/** A fill across the sparkline's frame for a share that barely moves in ten
 * minutes — a disk — where a line would be a flat stroke near the top. */
export function UsageBar({ fraction, high }: { fraction: number | null; high: boolean }) {
  const inner = SPARK.width - 3;
  const width = fraction === null ? 0 : Math.round(Math.min(1, Math.max(0, fraction)) * inner * 10) / 10;
  return (
    <svg
      width={SPARK.width}
      height={SPARK.height}
      viewBox={`0 0 ${SPARK.width} ${SPARK.height}`}
      aria-hidden="true"
      className="block flex-none overflow-visible"
    >
      <Frame high={high} />
      {width > 0 ? (
        <rect
          x={1.5}
          y={1.5}
          width={width}
          height={SPARK.height - 3}
          rx={0.75}
          fillOpacity={high ? 0.9 : 0.55}
          className={high ? "fill-warning" : "fill-state-busy"}
        />
      ) : null}
    </svg>
  );
}

/** `samples` are already cut to the window, so whatever the caller summarises
 * describes what is drawn. */
export function PercentChart<T extends { at: number }>({
  samples,
  intervalMs,
  windowMs,
  value,
  summary,
}: {
  samples: readonly T[];
  intervalMs: number;
  windowMs: number;
  value: (sample: T) => number | null;
  /** The chart's accessible name: what it shows, in words. */
  summary: string;
}) {
  const plotWidth = CHART.width - CHART.gutter;
  const end = samples.at(-1)?.at ?? 0;
  const { lines, areas, last } = percentPaths(
    samples,
    { width: plotWidth, height: CHART.height, start: end - windowMs, end, maxGapMs: gapFor(intervalMs) },
    value,
  );
  // Gridlines at 0, 50 and 100 on a fixed scale; labelled in the gutter so
  // the line never runs under its own axis text.
  const grid = [100, 50, 0].map((pct) => ({
    pct,
    y: Math.round((CHART.height - (pct / 100) * CHART.height) * 10) / 10,
  }));

  return (
    <div className="flex flex-col gap-1">
      <svg
        role="img"
        aria-label={summary}
        width={CHART.width}
        height={CHART.height}
        viewBox={`0 0 ${CHART.width} ${CHART.height}`}
        className="block overflow-visible"
      >
        {grid.map(({ pct, y }) => (
          <g key={pct}>
            <line
              x1={CHART.gutter}
              x2={CHART.width}
              y1={y}
              y2={y}
              strokeWidth={1}
              className="stroke-border"
              shapeRendering="crispEdges"
            />
            <text
              x={CHART.gutter - 6}
              y={y}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-subtle-foreground font-mono text-micro tracking-mono"
            >
              {pct}%
            </text>
          </g>
        ))}
        <g transform={`translate(${CHART.gutter} 0)`}>
          {areas.map((d) => (
            <path key={d} d={d} fillOpacity={0.12} className="fill-state-busy" />
          ))}
          {lines.map((d) => (
            <path
              key={d}
              d={d}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              className="stroke-state-busy"
            />
          ))}
          {last ? (
            <circle
              cx={last.x}
              cy={last.y}
              r={4}
              strokeWidth={2}
              className="fill-state-busy stroke-pane"
            />
          ) : null}
        </g>
      </svg>
      <div
        className="flex justify-between font-mono text-micro tracking-mono text-subtle-foreground"
        style={{ paddingLeft: CHART.gutter }}
      >
        <span>{windowLabel(windowMs)} ago</span>
        <span>now</span>
      </div>
    </div>
  );
}

/** The card's first line: what it is, on which machine once there are peers
 * (TASK-162), and the figure now. */
export function CardHeading({
  title,
  machine,
  high,
  children,
}: {
  title: string;
  machine?: string;
  high: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="min-w-0 flex-1 truncate font-medium">
        {title}
        {machine ? (
          <span data-machine="" className="font-normal text-muted-foreground">
            {" · "}
            {machine}
          </span>
        ) : null}
      </span>
      <span className={cn("font-mono tracking-mono", high && "font-semibold")}>{children}</span>
    </div>
  );
}

export interface RailMeterProps {
  /** Three or four letters over the graphic, so the meters are told apart at
   * a glance. Hidden from assistive tech: `label` names the meter. */
  caption: string;
  label: string;
  /** For `aria-valuenow`, on the 0–100 scale; undefined claims no value. */
  valueNow: number | undefined;
  valueText: string;
  /** The non-colour half of "high": the figure is boxed and set bold. */
  high: boolean;
  graphic: ReactNode;
  figure: string;
  card: ReactNode;
  /** Whose figures these are, once there are peers (TASK-162): added to the
   * meter's name, as the card's heading adds it to the title. */
  machine?: string;
  /** Controlled open state for the card. Only tests pass this. */
  open?: boolean;
  className?: string;
}

/**
 * One meter in the rail. A `meter`, focusable so its card is reachable from
 * the keyboard, and not a button: there is nothing to press.
 */
export function RailMeter({
  caption,
  label,
  machine,
  valueNow,
  valueText,
  high,
  graphic,
  figure,
  card,
  open,
  className,
}: RailMeterProps) {
  return (
    <HoverCardShell open={open} side="left" align="end" openOnFocus card={card}>
      <div
        role="meter"
        tabIndex={0}
        aria-label={machine ? `${label} on ${machine}` : label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={valueNow}
        aria-valuetext={valueText}
        data-high={high || undefined}
        className={cn(
          "flex w-full flex-none cursor-default flex-col items-center gap-1 py-1.5",
          "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="font-mono text-micro leading-none tracking-mono text-subtle-foreground uppercase"
        >
          {caption}
        </span>
        {graphic}
        <span
          data-figure=""
          className={cn(
            "rounded-sm px-0.5 font-mono text-micro leading-none tracking-mono tabular-nums",
            high
              ? "font-semibold text-foreground outline outline-1 outline-warning"
              : "text-muted-foreground",
          )}
        >
          {figure}
        </span>
      </div>
    </HoverCardShell>
  );
}
