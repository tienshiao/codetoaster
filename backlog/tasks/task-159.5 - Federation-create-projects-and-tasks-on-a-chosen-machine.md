---
id: TASK-159.5
title: 'Federation: create projects and tasks on a chosen machine'
status: To Do
assignee: []
created_date: '2026-12-06T23:36:00Z'
labels:
  - federation
  - frontend
dependencies: []
parent_task_id: TASK-159
ordinal: 167000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Creating work involves machine-local things: the directory picker, attachment uploads, agent profiles, and the project itself. They must target the machine the work will run on, and actions that act on the peer's desktop (reveal in Finder) must not pretend to act locally.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Creating a project lets the user pick the machine; new tasks run on their project's machine
- [ ] #2 Directory browsing, profiles and uploads in the composer and project dialog use the target machine
- [ ] #3 Reveal-in-Finder for a peer task is hidden or labelled as acting on the peer
- [ ] #4 Archived task listing covers every machine
<!-- AC:END -->
