import { defaultFilter } from "cmdk";
import type { PaletteGroup, PaletteItem } from "./CommandPalette";

/**
 * The longest word the fuzzy scorer is given. cmdk's `defaultFilter`
 * (command-score) backtracks, so its cost grows far faster than the text: a
 * task's last message, a kilobyte as often as not and several at worst, cost
 * about 1.5 s of scoring per keystroke across a couple of hundred task rows
 * (TASK-167). At 128 characters the same rows cost a few milliseconds, and
 * everything a row shows — a label, a path, a sha, a commit subject — fits.
 */
export const LONG_KEYWORD = 128;

/** Where a match only in a long keyword ranks: below every fuzzy hit, which
 * `filterByKeywords` lifts into (0.5, 1]. */
const LONG_KEYWORD_SCORE = 0.25;

/**
 * Ignore the id and score the words. `keywords` is never empty for a row built
 * by `palette-items.ts` — the fallback is for a hand-built one.
 *
 * Short words are fuzzy-scored together, as cmdk would. A long one is prose
 * the user remembers a phrase of, so it is matched by words rather than
 * letters: the row matches when every word of the query starts a word, case
 * aside, somewhere among the row's words — the title holding one and the
 * message another counts. That is linear where the fuzzy scorer is not, and it is the
 * better answer anyway: as a subsequence, "se" is somewhere in nearly every
 * kilobyte of English. A row that matched only this way ranks below any row
 * that matched on what it shows.
 */
export function filterByKeywords(value: string, search: string, keywords?: string[]): number {
  const words = keywords?.length ? keywords : [value];
  const short: string[] = [];
  let hasLong = false;
  for (const word of words) {
    if (word.length > LONG_KEYWORD) hasLong = true;
    else short.push(word);
  }

  const fuzzy = short.length ? defaultFilter(short.join(" "), search) : 0;
  if (fuzzy > 0) return 0.5 + fuzzy / 2;
  // A row of short words only is cmdk's to answer, and it said no.
  if (!hasLong) return 0;

  const needles = search
    .split(/\s+/)
    .filter(Boolean)
    .map((needle) => new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu"));
  if (needles.length === 0) return 0;
  const found = needles.every((needle) => words.some((word) => startsAWord(word, needle)));
  return found ? LONG_KEYWORD_SCORE : 0;
}

/** A letter or digit, in any script: what a word is made of. */
const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Scripts written without spaces between words, where any character can
 * start one. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/**
 * Whether `needle` (a global, case-insensitive pattern) occurs in `text` where
 * a word starts. A prefix, so a word being typed keeps matching ("bill" finds
 * "billing"), but not a fragment from inside one: as a bare substring, "re" is
 * in "are", "more" and "here", and would match nearly every message there is.
 */
function startsAWord(text: string, needle: RegExp): boolean {
  needle.lastIndex = 0;
  for (let match = needle.exec(text); match; match = needle.exec(text)) {
    if (atWordStart(text, match.index)) return true;
    needle.lastIndex = match.index + 1;
  }
  return false;
}

/**
 * A word starts at the beginning, after a character that is not part of a
 * word, at a camelCase hump ("Keywords" in "filterByKeywords"), and anywhere in
 * a script that does not space its words. A needle that itself starts with
 * punctuation (".ts", "#12") is taken wherever it occurs.
 */
function atWordStart(text: string, at: number): boolean {
  if (at === 0) return true;
  const prev = text.charAt(at - 1);
  const first = text.charAt(at);
  if (!WORD_CHAR.test(prev) || !WORD_CHAR.test(first)) return true;
  if (UNSPACED.test(prev) || UNSPACED.test(first)) return true;
  return /\p{Ll}/u.test(prev) && /\p{Lu}/u.test(first);
}

/**
 * How many rows one section draws while searching. cmdk mounts every row it is
 * given and re-sorts the DOM on each keystroke, so a repository with hundreds
 * of branches put a thousand rows on screen for a one-letter query (TASK-168).
 * The list shows about ten rows at a time; a section's eleventh-best hit is
 * reached by typing one more letter, not by scrolling.
 */
export const SECTION_CAP = 10;

/**
 * The scoring haystack for one row.
 *
 * cmdk matches against an item's `value`, and `value` here is an id — a uuid
 * behind a `task:` prefix, which is text no user types and which would make
 * every task row match the query "task". So the id is kept for identity and
 * the filter is pointed at this instead: the words that are actually on the
 * row, plus whatever the builder added.
 *
 * The label and detail are cut to `LONG_KEYWORD`, so they are always
 * fuzzy-scored: what the row shows never falls to the filter's prose path and
 * its lower rank, however long a commit subject or a rename runs. Past that
 * length the row has truncated them on screen anyway.
 */
export function haystack(item: PaletteItem): string[] {
  const shown = [item.label, item.detail].map((word) => word?.slice(0, LONG_KEYWORD));
  return [...shown, ...(item.keywords ?? [])].filter((word): word is string => !!word);
}

/** A section as the palette draws it: its rows ranked and capped, and how
 * many more matched than it shows. */
export interface RankedGroup<T extends PaletteItem> extends PaletteGroup<T> {
  more: number;
}

/**
 * The palette's sections for `query`: what cmdk's own filter did, done here so
 * a section can be cut short *after* it is ranked.
 *
 * - A blank query changes nothing: the sections and their rows come back in
 *   the host's order, uncapped, with the empty ones left out. The host already
 *   keeps the long lists (refs, history, archived tasks) out of an empty box.
 * - Otherwise each row is scored with `filterByKeywords`. Rows that do not
 *   match are dropped, except force-mounted ones, which a server search already
 *   narrowed and which keep their place. The rest are sorted best first, and
 *   ties keep the host's order, so equal tasks stay in sidebar order.
 * - Each section is then cut to `cap`, and `more` says how many it left out.
 *   Cut after ranking, never before: a branch 600th in the list is still the
 *   one a precise query puts first.
 * - Sections are ordered by their best row, so the pre-selected first row is
 *   the best hit of all. Under cmdk they stayed in the host's order, and an
 *   exact match in Refs or Files sat below weak matches in Tasks, which is
 *   the thing the user found the palette never put on top. Ties keep the
 *   host's order.
 */
export function rankGroups<T extends PaletteItem>(
  groups: readonly PaletteGroup<T>[],
  query: string,
  cap = SECTION_CAP,
): RankedGroup<T>[] {
  const search = query.trim();
  if (!search) {
    return groups.filter((g) => g.items.length > 0).map((g) => ({ ...g, more: 0 }));
  }

  const ranked: { group: RankedGroup<T>; best: number }[] = [];
  for (const group of groups) {
    const forced: T[] = [];
    const scored: { item: T; score: number }[] = [];
    let best = 0;
    for (const item of group.items) {
      const score = filterByKeywords(item.id, search, haystack(item));
      best = Math.max(best, score);
      if (item.forceMount) forced.push(item);
      else if (score > 0) scored.push({ item, score });
    }
    // `Array.prototype.sort` is stable, which is what keeps ties in order.
    scored.sort((a, b) => b.score - a.score);
    const matched = [...forced, ...scored.map((s) => s.item)];
    if (matched.length === 0) continue;
    ranked.push({
      group: { ...group, items: matched.slice(0, cap), more: Math.max(0, matched.length - cap) },
      best,
    });
  }
  ranked.sort((a, b) => b.best - a.best);
  return ranked.map((r) => r.group);
}
