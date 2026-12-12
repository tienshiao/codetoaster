---
type: Gotcha
title: cmdk's fuzzy scorer is super-linear on long text
description: cmdk's defaultFilter (command-score) backtracks, so scoring a row whose keywords hold a task's last message cost seconds per keystroke; the palette fuzzy-scores only words up to 128 characters, matches longer ones by whole query words, and ranks and caps each section itself rather than letting cmdk mount every row.
tags: [gotcha, cmdk, palette, performance]
level: project
status: draft
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-12T18:04:02Z }
sources:
  - id: task-167
    resource: "../../backlog/tasks/task-167 - Command-palette-lags-on-every-keystroke-fuzzy-scoring-over-tasks-last-messages.md"
    title: "TASK-167 — Command palette lags on every keystroke: fuzzy scoring over tasks' last messages"
  - id: task-168
    resource: "../../backlog/tasks/task-168 - Palette-rank-and-cap-each-section-in-the-host-so-short-queries-stay-fast-in-repos-with-many-refs.md"
    title: "TASK-168 — Palette: rank and cap each section in the host so short queries stay fast in repos with many refs"
  - id: palette-filter
    resource: ../../src/frontend/components/v2/palette-filter.ts
    title: src/frontend/components/v2/palette-filter.ts
---

# Symptom

Typing in the ⌘P palette lags behind the keyboard, worse the longer the daemon has been used. It shows in every repository, not only large ones. The server's file search is not the cause: it answers in 1–2 ms warm and at most a few hundred ms cold, behind a 200 ms debounce and a 3 s listing cache.[^task-167]

# Cause

cmdk's `defaultFilter` (command-score) backtracks over the haystack, so its cost grows far faster than the haystack's length. Every task row, live and archived, carried its `lastMessage` as a keyword, and the archived rows join the palette on the first keystroke. One account had 222 task rows with messages of about 1 KB at the median and 7 KB at most. Scoring them took about 1.5 s per keystroke, while 741 refs, 258 changed files and every title together took under 8 ms.[^task-167]

Measured in the browser on the production build, a keystroke took 0.3–2.8 s before the fix and 25–175 ms after it.[^task-167]

# Rule

Never hand cmdk's scorer prose. `filterByKeywords` in `palette-filter.ts` fuzzy-scores only words up to `LONG_KEYWORD` (128) characters, which covers everything a row shows: a label, a path, a sha, a commit subject. A row's label and detail are cut to that length before scoring, so what it shows is always fuzzy-scored. When a row has a longer word, it also matches if every word of the query starts a word somewhere among the row's words, case aside: a prefix, so a word being typed keeps matching, but not a fragment from inside one. A match of that kind ranks below every fuzzy hit.[^palette-filter]

That is also the better answer for prose. As a subsequence, `se` occurs in nearly every kilobyte of English, so fuzzy matching over a message matched almost every row.[^task-167]

# Mounting every row

Scoring was half of it. cmdk mounts every row it is given and re-sorts the DOM on each keystroke. In a repository with 741 branches and tags and 258 changed files, a one-letter query left about 1,100 rows mounted, which cost 90–175 ms per keystroke on the production build. Memoizing the rows did not change it.[^task-167]

So cmdk no longer filters (`shouldFilter={false}`); it draws, navigates and pre-selects the first row. `rankGroups` in `palette-filter.ts` scores every row, ranks each section, and then cuts it to `SECTION_CAP` (10), with a line under the section saying how many more matched. It cuts after ranking, never before, so a branch 600th in the list is still the top hit for a precise query. Force-mounted rows, which a server search already narrowed, are kept as given. Sections are ordered by their best row, ties in the host's order, so the pre-selected first row is the best hit of all. That is a choice, not cmdk's behaviour: cmdk ranked rows within a section but left the sections in the host's order, so an exact match in Refs or Files sat below weak matches in Tasks. At an empty box nothing is ranked or cut. Keystrokes now take 13–21 ms with 30–46 rows mounted.[^task-168]

[^task-167]: TASK-167 — Command palette lags on every keystroke: fuzzy scoring over tasks' last messages
[^task-168]: TASK-168 — Palette: rank and cap each section in the host so short queries stay fast in repos with many refs
[^palette-filter]: src/frontend/components/v2/palette-filter.ts
