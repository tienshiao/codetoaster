---
id: TASK-174
title: >-
  Subagent transcript tab: render markdown, readable tool calls and the final
  report
status: Done
assignee:
  - '@claude'
created_date: '2026-12-22T05:57:00Z'
updated_date: '2026-12-22T06:22:00Z'
labels: []
dependencies: []
references:
  - TASK-173.2
type: enhancement
ordinal: 185000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The subagent tab (TASK-173.2) draws everything as plain text: prompts and replies show their markdown syntax, a tool call opens to escaped JSON, and an agent's final report, delivered through a SubagentHandback call, is hidden in a collapsed row as one JSON string. Render it to be read, reusing the file view's MarkdownPreview.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Prompts, replies and thinking render as markdown through MarkdownPreview, keeping single line breaks
- [x] #2 A SubagentHandback call's message is shown open as the agent's report, rendered as markdown
- [x] #3 An opened tool call shows its input as readable fields rather than JSON, and an Edit as removed and added lines; input that does not parse still shows as is
- [x] #4 Results from tools that answer in prose (Agent, WebFetch) render as markdown; other results stay verbatim
- [x] #5 A transcript never loads a remote image by itself
- [x] #6 Tests cover the above and it is verified in a real browser
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. MarkdownPreview: className and an untrusted mode (remote images as links, mermaid as source, repository links inert without a handler). 2. utils/subagents: toolFields, reportOf, answersInProse. 3. SubagentPane: Prose through MarkdownPreview, only the prompt clamped, by height rather than by cutting lines; Report row; tool fields and edit lines. 4. Unit and rendering tests, wiki, browser check. Diagrams are left out because a mermaid image node can load a remote URL, which also means nothing grows after it is drawn.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The subagent tab renders prompts, replies, thinking and prose results (Agent, Task, WebFetch) through MarkdownPreview, keeping single line breaks; a SubagentHandback message shows open as the report; an opened call lists its input as fields, an Edit tinted as removed and added; a long path is summarised by its end so the file name shows. MarkdownPreview gains untrusted (remote images are links, mermaid is source, links nobody can open are text), lineBreaks and className. The server shortens a call's long strings instead of cutting its JSON, so large Writes and long reports still parse. Code review (high, --fix) found 9 issues: 8 fixed by it (line breaks in lists and tagged blocks, doubled hard breaks, nested anchors, empty and dead links, DNS prefetch leaking link hosts, hostile markdown crashing or hanging the page, lost indentation), the 9th (long reports cut to unparsable JSON) fixed after it. Verified in Chrome on an isolated server: a real running subagent appended live as markdown while following the end, a real report, an Edit and a WebFetch opened, and a fixture with 4000 nested quotes, a remote image, mermaid and an oversized report, with no request leaving the origin. The DNS prefetch tag was not observed on the wire. Tests: typecheck clean, render 728 pass, unit 2715 pass and 7 fail, all in watcher.test.ts, which imports nothing this branch changes and fails under the machine's fseventsd load. Known limit: indentation is lost in a tagged block that follows a line of text with no blank line between.
<!-- SECTION:FINAL_SUMMARY:END -->
