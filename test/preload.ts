// Loaded before every `bun test` file (bunfig.toml, `[test] preload`).
//
// Only this, and deliberately: Bun's preload is global with no per-file
// environment, which is the whole reason the rendering tests live under Vitest
// instead (CLAUDE.md, "Testing"). Anything heavier here would be paid by every
// suite, including the ones with no idea what an agent is.
import { afterAll, beforeEach } from "bun:test";
import { useFakeAgentBin } from "./agent-bin";
import { useTestShell } from "./shell";
import { removeTestUploadsDir, useTestUploadsDir } from "./uploads";

// Once, for anything that reads the variables at module scope.
useFakeAgentBin();
useTestShell();
useTestUploadsDir();

// And again before every test, because setting it once is not enough. Files
// move this variable around: one `delete`s it in an `afterEach` so its
// stand-in does not leak, another sets its own and never puts it back. Either
// way the *next* file inherits something that is not the default — unset, in
// the first case, which is how a suite that looks protected starts spawning
// real agents halfway through a run.
//
// Bun runs this outer hook before a file's own, so a file that needs a
// different agent still sets it in its `beforeEach` or its test body and wins.
beforeEach(useFakeAgentBin);

// And `SHELL`, for the same reason and with the same shape: the shell-tab and
// harvester tests reach a shell through `openShell`, which reads the variable
// itself, so nothing they pass could pin it. See `test/shell.ts`.
beforeEach(useTestShell);

// And the attachment staging root, which is the one of the three that would
// *destroy* something: the harvester's uploads tier deletes any staging
// directory no prompt in its database names, and a test's database names none
// of the developer's. See `test/uploads.ts`.
beforeEach(useTestUploadsDir);

// In a preload this runs once, after the last file, not once per file.
afterAll(removeTestUploadsDir);
