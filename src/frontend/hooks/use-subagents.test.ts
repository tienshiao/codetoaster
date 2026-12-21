import { expect, test } from "bun:test";
import { readOn } from "./use-subagents";
import type { SubagentTranscriptResponse } from "@/types/subagents";

function server(pages: (from: number) => SubagentTranscriptResponse) {
  const asked: number[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const from = Number(new URL(String(input), "http://x").searchParams.get("from"));
    asked.push(from);
    return Response.json(pages(from));
  }) as typeof fetch;
  return { fetcher, asked };
}

const text = (n: number) => ({ kind: "text" as const, key: `k${n}`, at: null, text: `m${n}` });

test("a read that runs out of pages says there is more, and carries on from where it stopped", async () => {
  // One entry per page, and always more: the read stops at its page cap.
  const { fetcher, asked } = server((from) => ({ entries: [text(from)], offset: from + 1, more: true, reset: false }));
  const first = await readOn("/t", undefined, fetcher);
  expect(first.more).toBe(true);
  expect(first.entries).toHaveLength(asked.length);

  const second = await readOn("/t", first, fetcher);
  expect(second.entries.length).toBeGreaterThan(first.entries.length);
  expect(asked[first.entries.length]).toBe(first.offset);
});

test("a read that reaches the end carries no `more`", async () => {
  const { fetcher } = server(() => ({ entries: [text(0)], offset: 5, more: false, reset: false }));
  expect(await readOn("/t", undefined, fetcher)).toEqual({ entries: [text(0)], offset: 5 });
});
