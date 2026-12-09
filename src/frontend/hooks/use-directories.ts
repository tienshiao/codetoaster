import { useQuery } from "@tanstack/react-query";
import { apiBase } from "@/frontend/machines";
import type { DirectoryEntry } from "@/types/files";

// Re-exported so a component completing paths imports the row shape from the
// hook that hands it the rows, rather than reaching past it to the wire types.
export type { DirectoryEntry };

interface DirResult {
  parent: string;
  directories: string[];
  /** The server's homedir, so a caller can translate between `~` and absolute. */
  home: string;
  /** Files as well as directories, and only for a caller that asked with
   * `files: true` — the path field completes repository paths and would have to
   * filter them straight back out. */
  entries?: DirectoryEntry[];
}

async function fetchDirectories(
  path: string,
  files: boolean,
  all: boolean,
  machine: string | undefined,
): Promise<DirResult> {
  const res = await fetch(
    `${apiBase(machine)}/directories?path=${encodeURIComponent(path)}${files ? "&files=1" : ""}${all ? "&all=1" : ""}`,
  );
  if (!res.ok) throw new Error("Failed to fetch directories");
  return res.json();
}

export function useDirectories(
  path: string,
  options?: {
    enabled?: boolean;
    files?: boolean;
    /** Every child rather than the first fifty — for a caller that browses a
     * directory instead of completing a prefix typed into it. */
    all?: boolean;
    /** Whose disk (TASK-159.5): a project being made on a peer, or a prompt
     * about to be sent to one, names paths on that machine. Absent is this
     * one. Its `home` comes back with the listing, so `~` is that machine's
     * home too. */
    machine?: string;
  },
) {
  const files = options?.files ?? false;
  const all = options?.all ?? false;
  const machine = options?.machine;
  return useQuery({
    // `files` is in the key because it changes the body: two callers listing the
    // same directory want different answers, and the one that asked for files
    // must not be handed the cached listing without them. `all` likewise: a
    // capped listing cached by the completer would truncate the browser. And
    // the machine, since `~/src` on a peer is another directory altogether.
    queryKey: ["directories", machine ?? null, path, files, all],
    queryFn: () => fetchDirectories(path, files, all, machine),
    staleTime: 60_000,
    enabled: options?.enabled ?? true,
  });
}
