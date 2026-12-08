import { describe, expect, test } from "bun:test";
import type { ProfileSummary } from "@/frontend/hooks/use-profiles";
import { defaultModelLabel, defaultProfileLabel, profileLabel } from "./agent-options";

const profiles: ProfileSummary[] = [
  { name: "claude", label: "Claude Code", capabilities: { model: true } },
  { name: "pi", label: "Pi", capabilities: { model: true } },
] as ProfileSummary[];

describe("profileLabel", () => {
  test("is the profile's label when the list holds it", () => {
    expect(profileLabel(profiles, "pi")).toBe("Pi");
  });

  test("falls back to the bare name before the list lands or for a name it lacks", () => {
    expect(profileLabel(undefined, "pi")).toBe("pi");
    expect(profileLabel(profiles, "gone")).toBe("gone");
  });
});

describe("defaultProfileLabel", () => {
  test("names the project's own choice", () => {
    expect(defaultProfileLabel(profiles, "pi")).toBe("Project default (Pi)");
  });

  test("names Claude Code when the project set nothing, without calling it the project's", () => {
    expect(defaultProfileLabel(profiles, null)).toBe("Default (Claude Code)");
  });

  test("shows the raw name while the list is loading", () => {
    expect(defaultProfileLabel(undefined, "pi")).toBe("Project default (pi)");
    expect(defaultProfileLabel(undefined, null)).toBe("Default (claude)");
  });
});

describe("defaultModelLabel", () => {
  test("names the project's model by its display label", () => {
    expect(defaultModelLabel("opus", "Claude Code")).toBe("Project default (Opus)");
  });

  test("shows a model this build has no option for as stored", () => {
    // The server passes it through all the same, so the raw string is the truth.
    expect(defaultModelLabel("claude-opus-9", "Claude Code")).toBe(
      "Project default (claude-opus-9)",
    );
  });

  test("hands the choice to the agent when the project set none", () => {
    expect(defaultModelLabel(null, "Claude Code")).toBe("Claude Code default");
    expect(defaultModelLabel(null, "Pi")).toBe("Pi default");
  });
});
