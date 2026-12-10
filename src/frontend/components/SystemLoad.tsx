import { DiskMeter } from "@/frontend/components/v2/DiskMeter";
import { MemoryMeter } from "@/frontend/components/v2/MemoryMeter";
import { SystemLoadIndicator } from "@/frontend/components/v2/SystemLoad";
import { systemLoadOf, useSystemLoad } from "@/frontend/system-load-store";

export interface SystemLoadProps {
  /** Whose load to show (TASK-162): the machine the task on screen runs on,
   * undefined for this one. */
  machine?: string;
  /** What to call it in the cards, once there are peers; absent with none,
   * and then nothing names a machine. */
  label?: string;
}

/**
 * The rail's machine meters, fed from the socket: CPU (TASK-149), then memory
 * and disk space (TASK-157), all from the one sample the daemon sends a tick.
 *
 * Its own component so the store is read here and nowhere above: a sample
 * every two seconds re-renders this, not `TaskShell` and the shell under it.
 */
export function SystemLoad({ machine, label }: SystemLoadProps) {
  const { samples, intervalMs, capacity } = useSystemLoad(systemLoadOf(machine));
  const props = { samples, intervalMs, capacity, machine: label };
  return (
    <>
      <SystemLoadIndicator {...props} />
      <MemoryMeter {...props} />
      <DiskMeter {...props} />
    </>
  );
}
