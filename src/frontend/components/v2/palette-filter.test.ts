import { describe, expect, test } from "bun:test";
import { LONG_KEYWORD, filterByKeywords } from "./palette-filter";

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
