import { cn } from "@/frontend/lib/utils";
import { inWindow, windowLabel } from "./load-chart";
import {
  bytesLabel,
  changeLabel,
  compactBytes,
  freeChange,
  fullestVolume,
  holdsLabel,
  isLowDisk,
  type DiskPoint,
  type VolumeFigures,
} from "./machine-meters";
import { CardHeading, RailMeter, UsageBar } from "./meter-parts";

/**
 * Free space where the daemon and its projects write (TASK-157), under the
 * memory meter: the fullest volume's free space as a figure over a usage bar,
 * and on hover or focus a card listing every volume with what lives on it and
 * how its free space moved over the window.
 *
 * Free space rather than a used percentage on the rail, because what runs out
 * is room for the next write: 98% used is plenty on one disk and nothing on
 * another, and "17G" says which.
 */

export interface DiskMeterProps {
  samples: readonly DiskPoint[];
  intervalMs: number;
  capacity: number;
  /** The machine these readings are from, once there are peers (TASK-162). */
  machine?: string;
  open?: boolean;
  className?: string;
}

const usedFraction = (v: VolumeFigures) => (v.total > 0 ? 1 - v.free / v.total : null);

/** "1.2 GB less over 10 min", "Steady over 40 s": over the span the readings
 * cover, which is short of the window until the daemon has been up that long. */
function changeText(change: { delta: number; spanMs: number } | null): string {
  if (!change) return "No change measured yet";
  const words = changeLabel(change.delta);
  return `${words === "steady" ? "Steady" : words} over ${windowLabel(change.spanMs)}`;
}

function Volume({
  volume,
  change,
}: {
  volume: VolumeFigures;
  change: { delta: number; spanMs: number } | null;
}) {
  const low = isLowDisk(volume.free);
  const used = usedFraction(volume) ?? 0;
  return (
    <li className="flex flex-col gap-1" data-low={low || undefined}>
      <span className="truncate" title={volume.holds.join(", ")}>
        {holdsLabel(volume.holds)}
      </span>
      {/* The bar is decoration: the figures under it say the same in words. */}
      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-sm bg-border">
        <div
          className={cn("h-full rounded-sm", low ? "bg-warning" : "bg-state-busy")}
          style={{ width: `${Math.round(used * 1000) / 10}%` }}
        />
      </div>
      <span className="text-micro">
        <span className={cn("font-mono tracking-mono", low && "font-semibold")}>
          {bytesLabel(volume.free)} free
        </span>
        <span className="text-subtle-foreground"> of {bytesLabel(volume.total)}</span>
        {low ? <span className="font-semibold"> · low</span> : null}
      </span>
      <span className="text-micro text-subtle-foreground">{changeText(change)}</span>
    </li>
  );
}

function Card({ samples, intervalMs, capacity, machine }: Omit<DiskMeterProps, "open" | "className">) {
  const windowMs = capacity * intervalMs;
  const shown = inWindow(samples, windowMs);
  const volumes = shown.at(-1)?.disk ?? [];
  const fullest = fullestVolume(volumes);
  const low = isLowDisk(fullest?.free);

  return (
    <>
      <CardHeading title="Disk space" machine={machine} high={low}>
        {fullest ? `${bytesLabel(fullest.free)} free` : "–"}
        {low ? " · low" : ""}
      </CardHeading>
      {volumes.length ? (
        <ul className="flex flex-col gap-3" aria-label="Volumes">
          {volumes.map((v) => (
            <Volume key={v.id} volume={v} change={freeChange(shown, v.id)} />
          ))}
        </ul>
      ) : (
        <p className="text-micro text-subtle-foreground">No volume read yet.</p>
      )}
    </>
  );
}

/**
 * Low (under `LOW_DISK_BYTES` free on the fullest volume) is said in the
 * warning tone, a boxed bold figure, and "low" in the value text.
 */
export function DiskMeter({
  samples,
  intervalMs,
  capacity,
  machine,
  open,
  className,
}: DiskMeterProps) {
  const fullest = fullestVolume(samples.at(-1)?.disk ?? []);
  const low = isLowDisk(fullest?.free);
  const used = fullest ? usedFraction(fullest) : null;
  const valueText = fullest
    ? `${bytesLabel(fullest.free)} free of ${bytesLabel(fullest.total)}${low ? ", low" : ""}`
    : "Disk space not measured yet";
  return (
    <RailMeter
      caption="DISK"
      label="Disk space"
      machine={machine}
      valueNow={used === null ? undefined : Math.round(used * 1000) / 10}
      valueText={valueText}
      high={low}
      graphic={<UsageBar fraction={used} high={low} />}
      figure={compactBytes(fullest?.free)}
      card={<Card samples={samples} intervalMs={intervalMs} capacity={capacity} machine={machine} />}
      open={open}
      className={className}
    />
  );
}
