import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { taskKeys } from "@/frontend/query-keys";
import { rootApi, type RepoRoot } from "@/frontend/repo-root";
import type {
  SubagentEntry,
  SubagentsResponse,
  SubagentTranscriptResponse,
} from "@/types/subagents";

/**
 * A task's subagents and their conversations (TASK-173).
 *
 * Neither query polls. A `subagents` frame names the agents that wrote and
 * `TaskContext` invalidates what it names (`subagentInvalidations`), so a
 * mounted list refetches and a mounted transcript reads on from where it got
 * to. Only a task has subagents: any other root leaves both queries off.
 */

async function fetchSubagents(root: RepoRoot): Promise<SubagentsResponse> {
  const res = await fetch(`${rootApi(root)}/subagents`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to read the task's subagents");
  }
  return res.json();
}

export function useSubagents(root: RepoRoot | null) {
  const enabled = root?.kind === "task";
  return useQuery({
    queryKey: taskKeys.subagents(enabled ? root.id : null),
    queryFn: () => fetchSubagents(root!),
    enabled,
    refetchOnWindowFocus: false,
  });
}

/** What the transcript query holds: every entry read so far, and the byte
 * offset to read on from. */
export interface SubagentTranscript {
  entries: SubagentEntry[];
  offset: number;
  /** The read stopped at `MAX_PAGES` short of the end: the hook asks again
   * straight away rather than wait for a frame a finished agent never sends. */
  more?: boolean;
}

/** A transcript the server no longer has: the file was removed, or the task's
 * conversation moved on. Kept apart so the pane can say so over whatever it
 * already holds, rather than show a generic failure. */
export class SubagentGoneError extends Error {}

/** The most pages one read takes before handing back what it has. A read
 * resumes from its offset, so stopping early costs nothing but a refetch. */
const MAX_PAGES = 20;

/**
 * Read on from `previous`: the pages from its offset to the end, appended.
 * A `reset` page means the file was replaced, so what was held is dropped.
 * Exported for its test; the hook is the only other caller.
 */
export async function readOn(
  url: string,
  previous: SubagentTranscript | undefined,
  fetcher: typeof fetch = fetch,
): Promise<SubagentTranscript> {
  let entries = previous?.entries ?? [];
  let offset = previous?.offset ?? 0;
  let more = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetcher(`${url}?from=${offset}`);
    if (res.status === 404) throw new SubagentGoneError("This subagent's transcript is no longer on disk.");
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Failed to read the subagent's transcript");
    }
    const body: SubagentTranscriptResponse = await res.json();
    if (body.reset) entries = [];
    if (body.entries.length > 0) entries = entries.concat(body.entries);
    offset = body.offset;
    more = body.more;
    if (!more) break;
  }
  return more ? { entries, offset, more } : { entries, offset };
}

function transcriptUrl(root: RepoRoot, agentId: string): string {
  return `${rootApi(root)}/subagents/${encodeURIComponent(agentId)}/transcript`;
}

export function useSubagentTranscript(root: RepoRoot | null, agentId: string) {
  const client: QueryClient = useQueryClient();
  const enabled = root?.kind === "task";
  const queryKey = taskKeys.subagentTranscript(enabled ? root.id : null, agentId);
  return useQuery({
    queryKey,
    queryFn: () => readOn(transcriptUrl(root!, agentId), client.getQueryData<SubagentTranscript>(queryKey)),
    enabled,
    refetchOnWindowFocus: false,
    // A read cut at `MAX_PAGES` carries on at once, page by page.
    refetchInterval: (query) => (query.state.data?.more ? 1 : false),
    // A gone transcript stays gone; asking three more times only delays
    // saying so.
    retry: (count, error) => !(error instanceof SubagentGoneError) && count < 2,
  });
}
