import { describe, expect, test } from "bun:test";
import { LONG_KEYWORD, filterByKeywords, rankGroups } from "./palette-filter";
import type { PaletteGroup, PaletteItem } from "./CommandPalette";

/** A last message long enough to be matched as prose rather than fuzzily. */
const message =
  "I moved the retry logic into the Billing Service and added a backoff test. " +
  "The webhook handler now acknowledges before it processes, so a slow downstream " +
  "no longer makes the provider resend the event.";

describe("filterByKeywords", () => {
  test("the fixture is long enough to take the substring path", () => {
    expect(message.length).toBeGreaterThan(LONG_KEYWORD);
  });

  test("short words are fuzzy-matched, as cmdk would", () => {
    expect(filterByKeywords("task:1", "prsr", ["Fix the parser"])).toBeGreaterThan(0);
    expect(filterByKeywords("task:1", "zzz", ["Fix the parser"])).toBe(0);
  });

  test("a long keyword matches a phrase from it, case aside", () => {
    expect(filterByKeywords("task:1", "billing service", ["Fix the parser", message])).toBeGreaterThan(0);
    expect(filterByKeywords("task:1", "WEBHOOK", ["Fix the parser", message])).toBeGreaterThan(0);
  });

  test("every word of the query has to occur in the long keyword, in any order", () => {
    expect(filterByKeywords("task:1", "backoff webhook", ["Title", message])).toBeGreaterThan(0);
    expect(filterByKeywords("task:1", "backoff kafka", ["Title", message])).toBe(0);
  });

  test("the query's words can be split between the title and the message", () => {
    expect(filterByKeywords("task:1", "parser webhook", ["Fix the parser", message])).toBeGreaterThan(0);
    expect(filterByKeywords("task:1", "lexer webhook", ["Fix the parser", message])).toBe(0);
  });

  test("a row without a long keyword is left to the fuzzy scorer alone", () => {
    // Both words are in the row, but not in an order the fuzzy scorer accepts.
    expect(filterByKeywords("task:1", "parser fix", ["Fix the parser"])).toBe(0);
  });

  test("a long keyword is not matched as a subsequence", () => {
    // Every letter of "srvc" is in "Service", in order — a fuzzy hit — but no
    // word of the message contains it.
    expect(filterByKeywords("task:1", "srvc", ["Title", message])).toBe(0);
  });

  test("a match on what the row shows outranks a match only in its message", () => {
    const onLabel = filterByKeywords("task:1", "service", ["Billing service retries"]);
    const onMessage = filterByKeywords("task:2", "service", ["Fix the parser", message]);
    expect(onMessage).toBeGreaterThan(0);
    expect(onLabel).toBeGreaterThan(onMessage);
  });

  test("even a weak fuzzy hit outranks a message-only hit", () => {
    // Scattered letters: about the lowest score the fuzzy scorer gives.
    const weak = filterByKeywords("task:1", "srvc", ["something reviewed very carefully"]);
    const onMessage = filterByKeywords("task:2", "service", ["Fix the parser", message]);
    expect(weak).toBeGreaterThan(0);
    expect(weak).toBeGreaterThan(onMessage);
  });

  test("a row with no keywords scores its value", () => {
    expect(filterByKeywords("Open settings", "settings")).toBeGreaterThan(0);
  });

  test("a query word matches the start of a word, not a fragment inside one", () => {
    // "bill" begins "Billing"; "illing" and "ook" are only inside words.
    expect(filterByKeywords("task:1", "bill", ["Title", message])).toBeGreaterThan(0);
    expect(filterByKeywords("task:1", "illing", ["Title", message])).toBe(0);
    expect(filterByKeywords("task:1", "ook", ["Title", message])).toBe(0);
  });

  test("a camelCase hump, a punctuation-led word and an unspaced script all start a word", () => {
    const code = `${message} The fix is in filterByKeywords inside palette-filter.ts now.`;
    expect(filterByKeywords("task:1", "keywords", ["Title", code])).toBeGreaterThan(0);
    expect(filterByKeywords("task:1", ".ts", ["Title", code])).toBeGreaterThan(0);
    const cjk = `${message} 我们把重试逻辑移到了计费服务里`;
    expect(filterByKeywords("task:1", "计费服务", ["Title", cjk])).toBeGreaterThan(0);
  });

  test("regex metacharacters in the query are matched literally", () => {
    expect(filterByKeywords("task:1", "(webhook", ["Title", message])).toBe(0);
    expect(filterByKeywords("task:1", "web.ook", ["Title", message])).toBe(0);
  });

  test("a blank query matches nothing on the long path", () => {
    expect(filterByKeywords("task:1", "  ", ["Title", message])).toBe(0);
  });
});

describe("rankGroups", () => {
  const row = (id: string, label: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({
    id,
    label,
    ...extra,
  });
  const labels = (groups: { items: PaletteItem[] }[]) => groups.map((g) => g.items.map((i) => i.label));

  test("a blank query returns the sections as given, uncapped, without the empty ones", () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`c:${i}`, `file-${i}`));
    const groups: PaletteGroup[] = [
      { id: "tabs", label: "Open tabs", items: [] },
      { id: "changes", label: "Changes", items: many },
    ];
    const ranked = rankGroups(groups, "   ");
    expect(ranked.map((g) => g.id)).toEqual(["changes"]);
    expect(ranked[0]!.items).toHaveLength(30);
    expect(ranked[0]!.more).toBe(0);
  });

  test("rows that do not match are dropped, and the rest are ranked best first", () => {
    const groups: PaletteGroup[] = [
      {
        id: "refs",
        label: "Refs",
        items: [row("r:1", "main-parser-tweaks"), row("r:2", "sidebar"), row("r:3", "parser")],
      },
    ];
    expect(labels(rankGroups(groups, "parser"))).toEqual([["parser", "main-parser-tweaks"]]);
  });

  test("ties keep the host's order", () => {
    const groups: PaletteGroup[] = [
      { id: "tasks", label: "Tasks", items: [row("t:b", "beta fix"), row("t:a", "alpha fix")] },
    ];
    // Same word, same position: equal scores, so sidebar order stands.
    expect(labels(rankGroups(groups, "fix"))).toEqual([["beta fix", "alpha fix"]]);
  });

  test("a section is cut after ranking, so a row deep in the list is still the top hit", () => {
    const branches = Array.from({ length: 700 }, (_, i) => row(`r:${i}`, `feature/branch-${i}`));
    branches.splice(600, 0, row("r:wanted", "release/wallpaper"));
    const [refs] = rankGroups([{ id: "refs", label: "Refs", items: branches }], "wallpaper", 10);
    expect(refs!.items[0]!.label).toBe("release/wallpaper");
  });

  test("a capped section counts what it left out", () => {
    const items = Array.from({ length: 25 }, (_, i) => row(`r:${i}`, `feature-${i}`));
    const [refs] = rankGroups([{ id: "refs", label: "Refs", items }], "feature", 10);
    expect(refs!.items).toHaveLength(10);
    expect(refs!.more).toBe(15);
  });

  test("force-mounted rows are kept whatever the query, in the order given", () => {
    const files = [
      row("f:2", "src/zzz.ts", { forceMount: true }),
      row("f:1", "src/aaa.ts", { forceMount: true }),
    ];
    const ranked = rankGroups([{ id: "files", label: "Files", items: files }], "qqqq");
    expect(labels(ranked)).toEqual([["src/zzz.ts", "src/aaa.ts"]]);
  });

  test("sections are ordered by their best row", () => {
    const groups: PaletteGroup[] = [
      { id: "tasks", label: "Tasks", items: [row("t:1", "a parsed string")] },
      { id: "refs", label: "Refs", items: [row("r:1", "parser")] },
    ];
    expect(rankGroups(groups, "parser").map((g) => g.id)).toEqual(["refs", "tasks"]);
  });

  test("sections whose best rows tie keep the host's order", () => {
    const groups: PaletteGroup[] = [
      { id: "tasks", label: "Tasks", items: [row("t:1", "parser")] },
      { id: "refs", label: "Refs", items: [row("r:1", "parser")] },
    ];
    expect(rankGroups(groups, "parser").map((g) => g.id)).toEqual(["tasks", "refs"]);
  });
});
