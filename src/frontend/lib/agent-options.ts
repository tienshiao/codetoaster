import type { SelectOption } from "@/frontend/components/v2/Select";
import type { ProfileSummary } from "@/frontend/hooks/use-profiles";
// From `profile.ts`, which imports nothing, and not from the registry beside
// it, which reads the daemon's configuration off disk.
import { DEFAULT_PROFILE } from "@/lib/agent/profile";

// What a task can be told to run as, in one place because two surfaces choose
// from it: the composer picks per task, and project settings pick the default
// the composer falls back to. Two copies would drift, and the drift would show
// up as a project default the composer cannot display.

/** The models, most capable first.
 *
 * Value and label are not the same string and cannot be derived from each
 * other: the value is what goes on `claude --model` and is lowercase, the
 * label is the model's name and is not. Listing both is what stopped the
 * chips reading "opus". */
export const MODEL_OPTIONS: readonly SelectOption[] = [
  { value: "fable", label: "Fable" },
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" },
];

/** `""` is not a value — it is the absence of one, which is how both surfaces
 * say "someone below me decides this". For the composer that someone is the
 * project, and past it the agent's own default; for the project it is the
 * agent's own default directly. Same empty string
 * either way, because both end up as a field left off the wire. */
export const UNSET = "";

/** The models, with the empty choice first under whatever that surface calls it. */
export function modelOptions(fallbackLabel: string): SelectOption[] {
  return [{ value: UNSET, label: fallbackLabel }, ...MODEL_OPTIONS];
}

/** The agents this daemon knows, with the empty choice first.
 *
 * A function of what `GET /api/profiles` answered rather than a constant like
 * `MODEL_OPTIONS`, because the list is the daemon's configuration: a
 * `profiles.json` can add one, and a build that hard-coded the built-ins would
 * both hide those and go on offering one a later release dropped.
 *
 * `undefined` — the fetch has not landed — is the unset choice alone. Which is
 * the truth of that moment and costs nothing: the unset choice is the value
 * the control already holds, and an absent field is what it sends. */
export function profileOptions(
  profiles: ProfileSummary[] | undefined,
  fallbackLabel: string,
): SelectOption[] {
  return [
    { value: UNSET, label: fallbackLabel },
    ...(profiles ?? []).map((p) => ({ value: p.name, label: p.label })),
  ];
}

/** A profile's display label, or its bare name when the list has not landed
 * or does not hold it — the name is still what the server will run. */
export function profileLabel(profiles: ProfileSummary[] | undefined, name: string): string {
  return profiles?.find((p) => p.name === name)?.label ?? name;
}

/** What the composer's empty agent choice resolves to, said on the choice
 * itself (TASK-161). A bare "Project default" left the user to remember every
 * project's settings, so they picked explicitly every time.
 *
 * The chain is the server's: the project's column, else `claude`. Only a
 * project that set one gets to call it the project's; the fallback is
 * nobody's choice and says so. */
export function defaultProfileLabel(
  profiles: ProfileSummary[] | undefined,
  projectProfile: string | null,
): string {
  if (projectProfile) return `Project default (${profileLabel(profiles, projectProfile)})`;
  return `Default (${profileLabel(profiles, DEFAULT_PROFILE)})`;
}

/** What the composer's empty model choice resolves to. A project that set
 * none puts no `--model` on the argv, so the agent picks — which agent is
 * whatever the agent select currently resolves to, hence `agentLabel`. A
 * column this build has no option for is shown raw, since it is still what
 * the server will pass. */
export function defaultModelLabel(projectModel: string | null, agentLabel: string): string {
  if (projectModel) {
    const label = MODEL_OPTIONS.find((o) => o.value === projectModel)?.label ?? projectModel;
    return `Project default (${label})`;
  }
  return `${agentLabel} default`;
}

/** A stored value the select can actually display. A column holding something
 * this build has no option for would otherwise leave the control blank; the
 * empty choice is both honest and identical in effect, since an absent field
 * resolves to exactly that. */
export function knownValue(options: readonly SelectOption[], value: string | null): string {
  if (value && options.some((o) => o.value === value)) return value;
  return UNSET;
}
