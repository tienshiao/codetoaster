import { defaultFilter } from "cmdk";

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
