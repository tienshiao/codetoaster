---
id: TASK-161
title: 'Composer: say what "Project default" resolves to'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-08T00:22:00Z'
updated_date: '2026-12-08T00:35:00Z'
labels: []
dependencies: []
ordinal: 162000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The new-task composer offers "Project default" in its agent and model selects without saying what that default is. With many projects nobody remembers each one, so users pick an explicit agent and model every time. The chip already shows the project value when a project sets one; the bare label shows when the project sets nothing, which is exactly when it is least informative (it really means Claude Code, or the agent own model).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The empty agent choice names the agent it resolves to (the project default, else Claude Code)
- [x] #2 The empty model choice names the model the project sets, or says the agent picks its own when the project sets none
- [x] #3 A stored value the list has no option for, or a profile list not yet loaded, still shows the raw value rather than a blank
- [x] #4 What an untouched composer sends is unchanged
- [x] #5 Unit tests for the label helper and render tests for the composer labels
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Pure label helpers in agent-options.ts (profileLabel, defaultProfileLabel, defaultModelLabel). 2. Composer builds the agent and model options per render with the empty choice labelled by what it resolves to; seeding and wire payload unchanged. 3. Unit tests for the helpers, render tests for the composer labels.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Re-verified after the review fix on an isolated server: General with agent Shell shows a disabled model chip reading No model; switching to pi shows pi default. Narrow (phone) width not checked in a browser because the window would not resize; the chip row is flex-wrap. A shell-default project that also sets a model still shows that model seeded and disabled, as before this change.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The composer's empty agent and model choices now name what they resolve to: Project default (Opus) or Project default (pi) when the project sets one; Default (Claude Code) for an agent nobody set; <agent> default for a model nobody set, following the agent select; No model beside an agent that takes none. Unknown stored values and a profile list still loading show the raw name. Chips still seed from the project and an untouched submit sends the same request. Review (/code-review high --fix): fixed the disabled model chip naming a model for the shell profile and stale comments; left ProjectDialog's hard-coded fallback labels (pre-existing, outside this change) and the brief raw claude default on cold load (intended by AC 3). Verify: isolated server on 4599 with a scratch db, Chrome showed Default (Claude Code) and Claude Code default on General, Project default (Sonnet) in the api project's model popup, and Shell plus disabled Opus on a shell-default project. bun run test (2385 + 659) and typecheck clean.
<!-- SECTION:FINAL_SUMMARY:END -->
