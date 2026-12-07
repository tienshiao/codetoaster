---
id: TASK-159.1
title: 'Federation: peers config file and machine name'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-06T23:35:00Z'
updated_date: '2026-12-07T01:23:00Z'
labels:
  - federation
dependencies: []
parent_task_id: TASK-159
ordinal: 163000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The hub needs to know its peers and its own display name. A file beside profiles.json keeps it optional, avoids flags in ps and in the install script, and is validated at boot like profiles.json so a typo fails the start loudly.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 ~/.codetoaster/peers.json, when present, lists peers by name and URL; absent means federation off
- [x] #2 Malformed file or duplicate/invalid names fail daemon start naming the problem
- [x] #3 The daemon has a machine name (configurable, defaulting to the host name) exposed to the UI
- [x] #4 Unit tests cover parsing and validation
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
New src/lib/federation module parses ~/.codetoaster/peers.json ({name?, peers:[{name,url}]}), validated like profiles.json and loaded in startServer so a bad file fails the start; machine name defaults to os.hostname() without .local; GET /api/machines returns {self, peers:[{name}]} without URLs.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added src/lib/federation/peers.ts: ~/.codetoaster/peers.json ({name?, peers:[{name,url}]}) or --peers <path>, read at boot beside profiles.json. Absent default file means federation off; a missing --peers path, bad JSON, unknown keys, invalid, duplicate, dot-only or self-colliding peer names, or non-origin URLs fail the start naming the file. Machine name defaults to the host name without .local. GET /api/machines returns {self, peers:[{name}]} without URLs. Verified: peers.test.ts, federation.e2e.test.ts (bad file fails the real start), and an isolated hub answering /api/machines. Code review (high) found the dot-name and missing --peers path cases; both fixed.
<!-- SECTION:FINAL_SUMMARY:END -->
