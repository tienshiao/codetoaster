import { test, expect, beforeAll, afterAll, spyOn } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { initDatabase } from "../lib/db";
import { routeError } from "../lib/disk-full";
import { taskManager } from "../lib/tasks/manager";
import { taskRoutes } from "./tasks";
import { hookRoutes } from "./hooks";

// TASK-158: a route whose write hits a full disk, through a real Bun.serve
// wired with the daemon's own `error` callback, so the status and body are
// the ones a client gets. A rename is the case: its write is not caught by
// the route, so the throw reaches the server.

let server: ReturnType<typeof Bun.serve>;
let base: string;
let dbDir: string;

beforeAll(() => {
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "codetoaster-diskfull-"));
  initDatabase(path.join(dbDir, "codetoaster.db"));
  server = Bun.serve({
    port: 0,
    routes: { ...taskRoutes, ...hookRoutes } as any,
    fetch: () => new Response("", { status: 404 }),
    error: routeError,
  });
  base = `http://localhost:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  fs.rmSync(dbDir, { recursive: true, force: true });
});

/** Every write through the manager's store fails with `error` until the
 * returned function puts it back. */
function failWrites(error: () => Error): () => void {
  const store = taskManager.store;
  const update = store.update;
  store.update = () => {
    throw error();
  };
  return () => {
    store.update = update;
  };
}

function rename(id: string) {
  return fetch(`${base}/api/tasks/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "renamed" }),
  });
}

test("a write that hits a full disk answers 507, with an error saying so", async () => {
  const restore = failWrites(() =>
    Object.assign(new Error("database or disk is full"), { name: "SQLiteError", code: "SQLITE_FULL" }),
  );
  try {
    const res = await rename("any-task");
    expect(res.status).toBe(507);
    const body = (await res.json()) as { error: string; kind: string };
    expect(body.kind).toBe("disk-full");
    expect(body.error).toContain("The disk is full");
  } finally {
    restore();
  }
});

// The hook route answers 2xx whatever happens, so a full disk there is a 204
// and one rate-limited line, not a log line per tool call.
test("a hook whose write hits a full disk is a 204, logged through the reporter", async () => {
  await taskManager.createTask({ id: "t-hook", command: ["cat"] });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const restore = failWrites(() =>
    Object.assign(new Error("database or disk is full"), { name: "SQLiteError", code: "SQLITE_FULL" }),
  );
  try {
    const res = await fetch(`${base}/api/tasks/t-hook/hook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "s1", hook_event_name: "Stop", last_assistant_message: "done" }),
    });
    expect(res.status).toBe(204);
    // Not the route's own "Could not apply" line; the reporter's, if the
    // shared rate limit let one through.
    for (const [line] of logged.mock.calls) expect(String(line)).toStartWith("Disk full: could not save");
  } finally {
    restore();
    logged.mockRestore();
    await taskManager.deleteTask("t-hook");
  }
});

// Any other throw falls through to Bun's own 500: `routeError` answers
// nothing for it (lib/disk-full.test.ts). Not driven here, because bun:test
// counts the error Bun.serve logs for that 500 against the running test.

test("with room on the disk, the route answers as it always did", async () => {
  expect((await rename("no-such-task")).status).toBe(404);
});
