import { DiskMeter } from "@/frontend/components/v2/DiskMeter";
import { MemoryMeter } from "@/frontend/components/v2/MemoryMeter";
import { SystemLoadIndicator } from "@/frontend/components/v2/SystemLoad";
import { useSystemLoad } from "@/frontend/system-load-store";

/**
 * The rail's machine meters, fed from the socket: CPU (TASK-149), then memory
 * and disk space (TASK-157), all from the one sample the daemon sends a tick.
 *
 * Its own component so the store is read here and nowhere above: a sample
 * every two seconds re-renders this, not `TaskShell` and the shell under it.
 */
export function SystemLoad() {
  const { samples, intervalMs, capacity } = useSystemLoad();
  return (
    <>
      <SystemLoadIndicator samples={samples} intervalMs={intervalMs} capacity={capacity} />
      <MemoryMeter samples={samples} intervalMs={intervalMs} capacity={capacity} />
      <DiskMeter samples={samples} intervalMs={intervalMs} capacity={capacity} />
    </>
  );
}
