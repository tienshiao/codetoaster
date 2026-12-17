import { test, expect } from "bun:test";
import { isWebLink } from "./osc8-links";

test("only http and https links open", () => {
  expect(isWebLink("https://example.com/a")).toBe(true);
  expect(isWebLink("http://localhost:4000/")).toBe(true);
  expect(isWebLink("file:///Users/someone/.claude/projects/x/images/1.png")).toBe(false);
  expect(isWebLink("javascript:alert(1)")).toBe(false);
  expect(isWebLink("not a url")).toBe(false);
});
