---
id: TASK-167
title: >-
  Command palette lags on every keystroke: fuzzy scoring over tasks' last
  messages
status: Done
assignee: []
created_date: '2026-12-12T17:33:00Z'
updated_date: '2026-12-12T17:50:00Z'
labels:
  - frontend
  - performance
dependencies: []
ordinal: 174000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Typing in the Cmd+P palette is sluggish. Measured on the live daemon: cmdk's defaultFilter (command-score) is super-linear in haystack length, and every task row (live and archived) carries its lastMessage as a keyword, p50 about 1 KB and up to 7 KB. With 222 task rows that is about 1.5 s of scoring per keystroke; refs (741), changes (258) and titles together cost under 8 ms. The server file search is 1-2 ms warm and at most 170 ms cold, so ripgrep or more server caching would not help.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Keystrokes in the palette no longer spend scoring time proportional to the length of tasks' last messages
- [x] #2 A task is still found by a phrase from its last message, and a match on the label outranks a match only in the message
- [x] #3 A long keyword matches when every query word starts a word among the row's words (a case-insensitive prefix), not by fuzzy subsequence
- [x] #4 Tests cover the long-keyword filter without wall-clock assertions
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Split filterByKeywords in v2/CommandPalette.tsx: words up to 128 chars are scored together with cmdk defaultFilter; longer ones match when every query word is a case-insensitive substring, at a low constant score below any fuzzy hit. Export it and test it in a .test.ts. Re-run the bench against the new filter. Fix the stale no-debounce comment in api/files.ts. Profile in a browser afterwards before deciding on any rendering work.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Measured on the live daemon. Server file search: 1-2 ms warm, at most 170 ms cold (already debounced 200 ms, listing cached 3 s), so ripgrep or more server caching would not help. Scoring with cmdk defaultFilter over 1,221 real rows (222 tasks with last messages p50 about 1 KB, max 7 KB; 741 refs; 258 changes): 1.2-1.6 s per keystroke, of which task last messages were 1.5 s. After: 1-6 ms. In the browser, live app before (production): 312 ms to 2.8 s per keystroke on a marbi-cloud task. Fixed build (production, isolated server, same rows): 90-175 ms at 1-3 characters, 25-70 ms after that. The remaining cost is cmdk mounting and re-sorting about 1,100 rows. Memoizing Row did not change it, so it was reverted and moved to TASK-168. The long path matches query words across all of a row's words, so a title word plus a message word still finds the task.

Code review (--fix) findings, all applied: the prose path matched bare substrings, so 're' hit nearly every message; it now matches only at word starts (start, after a non-word character, at a camelCase hump, anywhere in Han, Kana or Thai, or wherever a punctuation-led query word occurs). A label or detail over 128 characters fell to the prose path; haystack now cuts them to LONG_KEYWORD. Benchmark after the review: still 1-6 ms. /verify on an isolated production-mode server with 222 seeded archived tasks and a suspended row over marbi-cloud: 42-198 ms per keystroke; 'wallpaper', a word only in one archived task's message, ranks that task first; the fragment 'lpaper' does not match through the message.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Typing in the command palette took 0.3-2.8 s per keystroke because cmdk's fuzzy scorer is super-linear on long text and every task row, archived ones included, carried the agent's last message (up to 7 KB) as a keyword. filterByKeywords (components/v2/palette-filter.ts) now fuzzy-scores only words up to 128 characters; a longer one matches when every query word starts a word among the row's words, ranked below any fuzzy hit. Scoring over 1,221 real rows went from 1.2-1.6 s to 1-6 ms; in the browser (production build) a keystroke now takes 25-200 ms. Review: three findings from /code-review --fix (word-start matching, long labels, camelCase/CJK/punctuation word starts), all fixed and tested. Verification: bun run test and typecheck clean; /verify drove the palette on an isolated server as above. Follow-up: TASK-168 for the remaining 90-200 ms at 1-3 character queries in repositories with hundreds of refs (cmdk mounting about 1,100 rows).
<!-- SECTION:FINAL_SUMMARY:END -->
