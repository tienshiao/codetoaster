import { useCallback, useState, type ReactNode } from "react";
import type { ProjectSettings } from "../../lib/xtmux/types";
import { Checkbox } from "@/frontend/components/v2/Checkbox";
import { Dialog } from "@/frontend/components/v2/Dialog";
import { Select, type SelectOption } from "@/frontend/components/v2/Select";
import { TextInput } from "@/frontend/components/v2/TextInput";
import { DirectoryBrowser, PathField } from "@/frontend/components/PathField";
import { Textarea } from "@/frontend/components/v2/Textarea";
import { useProfiles } from "@/frontend/hooks/use-profiles";
import { knownValue, modelOptions, profileOptions } from "@/frontend/lib/agent-options";

// "Claude Code default", not "None": the empty choice does not turn the flag
// off, it declines to pass one, and what happens then is the agent's own
// business rather than ours.
const MODELS = modelOptions("Claude Code default");

/** A stacked label over a control, which is how `TextInput` and `Textarea`
 * already draw themselves.
 *
 * `Select` cannot use theirs: the chip's own `label` sits *inline* before the
 * value, which is right on the composer's row and wrong in a column of stacked
 * fields. So the text goes in a sibling span and the control carries an
 * `aria-label` of its own. Worth the duplication, because a form that stacks
 * its labels and inlines one reads as two forms that happen to share a dialog. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** What the form holds, which is every field flattened to what a control can
 * carry: strings rather than `string | null`, because a text input has no way
 * to express the difference and blank already means unset everywhere below. */
export interface ProjectFormValues {
  name: string;
  path: string;
  defaultModel: string;
  /** A profile name, or `""` for unset. Unset here means `claude` rather than
   * "the agent decides", which is why the empty choice reads as Claude Code
   * and not as a fall-through — there is no such thing as a task running on
   * no agent at all. */
  defaultProfile: string;
  defaultBaseRef: string;
  worktreeDefault: boolean;
  setupCommand: string;
  worktreeCopy: string;
}

/** A project that does not exist yet. */
export const BLANK_PROJECT: ProjectFormValues = {
  name: "",
  path: "",
  defaultModel: "",
  defaultProfile: "",
  defaultBaseRef: "",
  worktreeDefault: false,
  setupCommand: "",
  worktreeCopy: "",
};

export interface ProjectDialogProps {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  /** What the fields are seeded from on the render that opens the dialog. */
  initial: ProjectFormValues;
  /** Changes when `initial` should be read again. A project's id for an edit;
   * a constant is enough for a create, since the dialog closes in between and
   * the key passes through null on the way. */
  seedKey: string;
  onClose: () => void;
  /** One call for the whole form. The name and the path travel with the
   * settings because the server writes them together, and a split write is a
   * way for half a form to land. `machine` is the one it is on, absent for
   * this one. */
  onSubmit: (
    name: string,
    initialPath: string,
    settings: Partial<ProjectSettings>,
    machine: string | undefined,
  ) => void;
  /** The machine the project is on, or starts on for a new one (TASK-159.5).
   * Its disk is the one browsed and its agents the ones offered. Absent is
   * this machine. */
  machine?: string;
  /** The machines there are, when the page has peers: the picker is drawn
   * only then, so a page with none shows the form it always did. */
  machines?: MachineChoices;
  /** An existing project stays where it is: the picker says which machine,
   * and cannot move it. */
  machineFixed?: boolean;
}

/** What the picker offers: this machine by its name, and each peer. */
export interface MachineChoices {
  self: string;
  peers: readonly { name: string; online: boolean }[];
}

/** The picker's options. This machine is the empty value, which is what
 * `machine` is for it everywhere else. A peer that is not answering is listed
 * but cannot be chosen: a project sent to its socket would go nowhere. */
function machineOptions({ self, peers }: MachineChoices): SelectOption[] {
  return [
    { value: "", label: self || "This machine" },
    ...peers.map((p) => ({
      value: p.name,
      label: p.online ? p.name : `${p.name} · offline`,
      disabled: !p.online,
    })),
  ];
}

/**
 * What a project is, and what it decides on behalf of the tasks started in it
 * (§5.6, §7.5).
 *
 * One form for both creating and editing (TASK-81). It was two, and the two
 * had drifted into asking different questions: creating a project collected a
 * name and a path, editing one collected those plus five defaults — so every
 * project was made half-configured and had to be reopened to finish. Nothing
 * about a project is knowable only after it exists, so there was never a
 * reason for the shorter form.
 *
 * Everything below the path is a *default*, and the composer can override it
 * per task — which is why the empty choice reads as "someone else decides"
 * rather than "off". The one field that is not a default is `setup_command`,
 * which always runs for a worktree this daemon creates.
 *
 * Not part of `SettingsDialog`. That one is per-device preference in
 * `localStorage` — theme, terminal font, sounds — and none of this is: it is
 * project state on the server, shared by every browser attached to the daemon.
 * Putting them in one dialog would put two different scopes of "setting" under
 * one title.
 *
 * The form is local until the footer is pressed, so an abandoned edit changes
 * nothing. Fields are seeded when the dialog opens rather than held in sync
 * with the project: a broadcast landing mid-edit would otherwise overwrite
 * what is being typed.
 */
export function ProjectDialog({
  open,
  title,
  description,
  confirmLabel,
  initial,
  seedKey,
  onClose,
  onSubmit,
  machine: initialMachine,
  machines,
  machineFixed = false,
}: ProjectDialogProps) {
  /** Which machine the form is about. Seeded on open with the rest; an
   * existing project's never moves. */
  const [machine, setMachine] = useState<string | undefined>(initialMachine);
  const showMachines = machines !== undefined && machines.peers.length > 0;

  // The daemon's own list, not a constant: `profiles.json` can add one
  // (TASK-89.2), so a dialog offering a compiled-in set would refuse to show
  // what a user configured. The chosen machine's daemon, since its tasks are
  // the ones that will run on it.
  const { data: profiles } = useProfiles(machine);
  // "Default (Claude Code)", and not "Claude Code" flat, because the registry
  // holds a profile *labelled* "Claude Code" — two rows reading identically is
  // a list the user has to guess at, however identical the two choices are in
  // effect. The parenthesis is what says which one is the empty one.
  //
  // And unlike the model's empty choice, this one names an agent rather than
  // declining to pass a flag: there is no such thing as a task running on no
  // agent at all, so unset here resolves to claude rather than to whatever
  // someone below would have picked.
  const PROFILES = profileOptions(profiles, "Default (Claude Code)");

  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [model, setModel] = useState("");
  /** `null` is "the user has not touched this", which is not the same as the
   * empty choice — that is a deliberate "run claude". Held apart because the
   * options are *fetched*: the seed cannot be computed when the dialog opens,
   * so the shown value is derived below instead, and a list that lands while
   * the dialog is already open corrects the control by being read again rather
   * than by a second seeding pass. */
  const [profile, setProfile] = useState<string | null>(null);
  const [baseRef, setBaseRef] = useState("");
  const [worktreeDefault, setWorktreeDefault] = useState(false);
  const [setupCommand, setSetupCommand] = useState("");
  const [worktreeCopy, setWorktreeCopy] = useState("");

  // Browsing swaps this dialog's body rather than opening a second one:
  // `Dialog` binds Escape to the document and renders `fixed z-50`, so two of
  // them would dismiss together and leave their stacking to declaration order.
  const [browsing, setBrowsing] = useState(false);
  /** Whether the browser has been open once — only then should coming back to
   * the form pull focus, since the first open belongs to the Name field. */
  const [browsed, setBrowsed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  const usePicked = useCallback((chosen: string) => {
    setPath(chosen);
    setPicked(null);
    setBrowsing(false);
  }, []);

  // Re-seeded on the render that opens the dialog, the same pattern the
  // composer uses for its project selection: an effect would paint one frame
  // of the previous values, and a fast Save in that frame would store them.
  const [seededFor, setSeededFor] = useState<string | null>(null);
  const openFor = open ? seedKey : null;
  if (seededFor !== openFor) {
    setSeededFor(openFor);
    if (open) {
      setMachine(initialMachine);
      setName(initial.name);
      setPath(initial.path);
      setBrowsing(false);
      setBrowsed(false);
      setPicked(null);
      setModel(knownValue(MODELS, initial.defaultModel));
      // Back to untouched, not to a value: what it shows is derived from this
      // project and the fetched list on every render below.
      setProfile(null);
      setBaseRef(initial.defaultBaseRef);
      setWorktreeDefault(initial.worktreeDefault);
      setSetupCommand(initial.setupCommand);
      setWorktreeCopy(initial.worktreeCopy);
    }
  }

  // Derived rather than seeded, unlike every field above it, because its
  // options arrive over the network: `knownValue` against a list that has not
  // landed answers "unset" for every project, so a value stored at open time
  // would show the fall-through over a project set to something else — and
  // would never correct itself, since opening is not what changed when the
  // answer came back. Read every render, it simply becomes right.
  const shownProfile = profile ?? knownValue(PROFILES, initial.defaultProfile);

  // Read off the field rather than off what was seeded: point a project at a
  // repository and the worktree settings become usable in the same breath,
  // without a save and a reopen to make the form agree with itself.
  const hasRepo = Boolean(path.trim());

  if (browsing) {
    return (
      <Dialog
        open={open}
        title="Choose a folder"
        confirmLabel="Use this folder"
        confirmDisabled={!picked}
        onConfirm={() => usePicked(picked!)}
        // Cancel and Escape mean "back to the form" here, not "abandon the
        // edit" — and that is also what makes confirming work without `Dialog`
        // growing a stay-open option, since it calls `onConfirm` and then
        // `onClose`, and the second is the same leave-browse-mode as the first.
        onClose={() => setBrowsing(false)}
        className="max-w-md"
      >
        <DirectoryBrowser
          initialPath={path}
          onSelectionChange={setPicked}
          onCommit={usePicked}
          machine={machine}
        />
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      // A project with no name is not one: it would leave the sidebar with an
      // empty header and the composer with a blank option.
      confirmDisabled={!name.trim()}
      onConfirm={() =>
        // Every field, every time: this is the whole form, so anything the
        // user cleared is meant to be cleared. Blank reaches the server as
        // "unset" rather than as an empty string.
        onSubmit(
          name.trim(),
          path.trim(),
          {
            defaultModel: model,
            defaultProfile: shownProfile,
            defaultBaseRef: baseRef,
            worktreeDefault: hasRepo && worktreeDefault,
            setupCommand,
            worktreeCopy,
          },
          machine,
        )
      }
      onClose={onClose}
    >
      <TextInput
        id="project-name"
        label="Name"
        value={name}
        placeholder="Website"
        onChange={(e) => setName(e.target.value)}
        data-1p-ignore
      />
      {/* Above the path, because it decides whose disk the path is on — and
          so what Browse and the completions show. */}
      {showMachines ? (
        <Field label="Machine">
          <Select
            aria-label="Machine"
            options={machineOptions(machines)}
            value={machine ?? ""}
            className="w-full"
            disabled={machineFixed}
            title={machineFixed ? "A project stays on the machine it was made on" : undefined}
            onValueChange={(value) => {
              setMachine(value === "" ? undefined : value);
              // An agent picked from the last machine's list may be one this
              // machine has never heard of; back to untouched, so the choice
              // shown is read against this machine's list.
              setProfile(null);
            }}
          />
        </Field>
      ) : null}
      <PathField
        id="project-path"
        label="Repository path"
        value={path}
        placeholder="~/projects/website"
        autoFocus={browsed}
        machine={machine}
        onChange={setPath}
        onBrowse={() => {
          setPicked(null);
          setBrowsed(true);
          setBrowsing(true);
        }}
      />
      <Field label="Default agent">
        <Select
          aria-label="Default agent"
          options={PROFILES}
          value={shownProfile}
          className="w-full"
          onValueChange={setProfile}
        />
      </Field>
      <Field label="Default model">
        <Select
          aria-label="Default model"
          options={MODELS}
          value={model}
          className="w-full"
          onValueChange={setModel}
        />
      </Field>
      <Checkbox
        label="Give new tasks a worktree of their own"
        checked={hasRepo && worktreeDefault}
        disabled={!hasRepo}
        onChange={(e) => setWorktreeDefault(e.target.checked)}
      />
      <TextInput
        id="project-base-ref"
        label="Base ref for new worktrees"
        value={baseRef}
        disabled={!hasRepo}
        placeholder="HEAD"
        onChange={(e) => setBaseRef(e.target.value)}
      />
      <Textarea
        id="project-setup-command"
        label="Setup command"
        mono
        rows={2}
        value={setupCommand}
        disabled={!hasRepo}
        placeholder="bun install"
        onChange={(e) => setSetupCommand(e.target.value)}
      />
      <Textarea
        id="project-worktree-copy"
        label="Files to copy into a new worktree"
        mono
        rows={3}
        value={worktreeCopy}
        disabled={!hasRepo}
        placeholder={".env\n.env.local"}
        onChange={(e) => setWorktreeCopy(e.target.value)}
      />
      {!hasRepo ? (
        <p className="text-xs text-muted-foreground">
          This project has no directory, so its tasks run wherever the daemon does and there
          is no repository to make a worktree in.
        </p>
      ) : null}
    </Dialog>
  );
}
