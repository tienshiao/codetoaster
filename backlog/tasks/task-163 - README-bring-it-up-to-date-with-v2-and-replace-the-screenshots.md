---
id: TASK-163
title: 'README: bring it up to date with v2 and replace the screenshots'
status: Done
assignee: []
created_date: '2026-12-10T02:01:00Z'
updated_date: '2026-12-10T02:06:00Z'
labels:
  - docs
dependencies: []
ordinal: 170000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The README predates most of v2's later work: agent profiles, federation, the rail meters, the Processes section, attachments, the installer, and newer CLI flags. Some claims are now wrong (five Explorer sections, every task runs claude, permission mode set in project settings, the v1 upgrade note about bare sessions). Both screenshots show the v1 UI (/sessions/ URLs, a Terminal|Diff toggle) and were window captures with personal browser chrome and other projects' tasks.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Every README claim checked against the code; wrong or stale ones fixed (CLI help block, Explorer sections, agent/profile wording, composer fields, harvest guards, v1 upgrade note, tech stack)
- [x] #2 New sections cover agent profiles, multiple machines (peers.json, Tailscale discovery, --host, the no-auth warning), the rail meters, and installing the binary
- [x] #3 Screenshots replaced with v2 captures from an isolated demo instance, showing nothing from real projects
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
README rewritten against the v2 code from a file-by-file audit: intro and task wording no longer assume claude; composer fields gain agent, @ paths, attachments, empty prompt and the resolved-default label; live states add background/compacting and inferred state; resume covers agents that cannot; Explorer has six sections (Processes) plus the worktree picker and the CPU/memory/disk meters; terminal adds inline images, links, OSC 52 and the 10,000 lines as server-side; files add CSV tables, markdown frontmatter/anchors/links, diff/full toggle, Show in Finder; commits diff against any ref. New sections: Agents (built-in profiles, profiles.json, placeholders), Multiple machines (peers.json, Tailscale discovery, --host/--allowed-host, no-auth warning), install:server and checks. CLI help block matches the real help (--peers, --uploads-after, --symbols-after, status); ls columns; harvest adds the 4h background hold and drops the unreachable 'pinned' exemption; v1 upgrade note corrected (permission mode, shell profile); tech stack updated. Screenshots: images/terminal.png and diff.png (v1 UI, window captures with personal chrome) replaced by workspace.png, review.png and composer.png, 3200x2000 page-only captures from headless Chrome over CDP against an isolated server (scratch db, no peers) on a throwaway clone of this repo, with one real Claude Code task doing a small rename; the clone was deleted afterwards. Docs-only change: no code review or /verify.
<!-- SECTION:FINAL_SUMMARY:END -->
