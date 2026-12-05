import { test, expect, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { DiskFullReporter, diskFullResponse, isDiskFull, routeError } from "./disk-full";

/** A genuine "database or disk is full", by capping the database's pages so
 * the next insert cannot grow it. */
function realFullError(): unknown {
  const db = new Database(":memory:");
  db.run("CREATE TABLE t (v TEXT)");
  db.run("PRAGMA max_page_count = 3");
  try {
    for (let i = 0; i < 100; i++) db.run("INSERT INTO t VALUES (?)", ["x".repeat(1000)]);
  } catch (err) {
    return err;
  } finally {
    db.close();
  }
  throw new Error("the database never filled");
}

describe("isDiskFull", () => {
  test("SQLite's own full-database error is one", () => {
    const err = realFullError();
    expect((err as Error).message).toBe("database or disk is full");
    expect(isDiskFull(err)).toBe(true);
  });

  test("a write refused under the database, and the filesystem's own codes, are too", () => {
    for (const code of ["SQLITE_IOERR_WRITE", "SQLITE_IOERR_FSYNC", "SQLITE_IOERR_TRUNCATE", "ENOSPC", "EDQUOT"]) {
      expect(isDiskFull(Object.assign(new Error(code), { code }))).toBe(true);
    }
  });

  test("an I/O error freeing space would not fix is not", () => {
    for (const code of ["SQLITE_IOERR", "SQLITE_IOERR_READ", "SQLITE_IOERR_SHORT_READ", "SQLITE_IOERR_LOCK", "SQLITE_IOERR_CORRUPTFS"]) {
      expect(isDiskFull(Object.assign(new Error(code), { code }))).toBe(false);
    }
  });

  test("anything else is not", () => {
    expect(isDiskFull(new TypeError("x"))).toBe(false);
    expect(isDiskFull(Object.assign(new Error("busy"), { code: "SQLITE_BUSY" }))).toBe(false);
    expect(isDiskFull(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(false);
    expect(isDiskFull({ code: 13 })).toBe(false);
    expect(isDiskFull("SQLITE_FULL")).toBe(false);
    expect(isDiskFull(null)).toBe(false);
  });
});

describe("DiskFullReporter", () => {
  function reporter() {
    let t = 0;
    const lines: string[] = [];
    const r = new DiskFullReporter({ now: () => t, log: (l) => lines.push(l), intervalMs: 60_000 });
    return { r, lines, at: (ms: number) => { t = ms; } };
  }

  test("absorbs a full disk and says so; leaves anything else to the caller", () => {
    const { r, lines } = reporter();
    expect(r.absorb(realFullError(), "activity for task t1")).toBe(true);
    expect(lines).toEqual([
      "Disk full: could not save activity for task t1: database or disk is full. Carrying on without it; free some space.",
    ]);
    expect(r.absorb(new TypeError("a bug"), "x")).toBe(false);
    expect(lines).toHaveLength(1);
  });

  test("one line a minute, counting what it held back into the next", () => {
    const { r, lines, at } = reporter();
    const full = Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    r.absorb(full, "a");
    at(1_000);
    expect(r.absorb(full, "b")).toBe(true);
    at(59_999);
    r.absorb(full, "c");
    expect(lines).toHaveLength(1);
    at(60_000);
    r.absorb(full, "d");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toStartWith("Disk full: could not save d (and 2 more since the last report)");
    at(120_000);
    r.absorb(full, "e");
    expect(lines[2]).not.toContain("more since");
  });
});

test("routeError answers a full disk and leaves anything else to Bun", () => {
  expect(routeError(realFullError())?.status).toBe(507);
  expect(routeError(new TypeError("a bug"))).toBeUndefined();
});

test("diskFullResponse is a 507 whose error names the disk", async () => {
  const res = diskFullResponse(realFullError());
  expect(res.status).toBe(507);
  const body = (await res.json()) as { error: string; kind: string };
  expect(body.kind).toBe("disk-full");
  expect(body.error).toContain("disk is full");
  expect(body.error).toContain("database or disk is full");
});
