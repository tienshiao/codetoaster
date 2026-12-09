import { test, expect, describe, vi, afterEach, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chooseOption, openSelect, selectValue } from "../../../test/v2-select";
import type { ProfileSummary } from "../hooks/use-profiles";
import {
  getComposerDraft,
  requestComposerProject,
  resetComposerDraft,
} from "../composer-draft-store";
import { clearLayout, createLayout, loadLayout, openTab, saveLayout } from "../layout-store";
import type { CreateTaskOptions, TaskResult } from "../TaskContext";
import type { ProjectInfo, TaskInfo } from "../../lib/xtmux/types";

/**
 * The composer's submit path: what ⌘⏎ does, what it refuses to do, and what
 * happens to the user's text when the create fails. All of it needs a mounted
 * tree, so this is Vitest's, not `bun test`'s — see CLAUDE.md, "Testing".
 *
 * The store and the navigation are both stubbed, because neither is the
 * subject: what matters is the payload the composer builds and the state it
 * keeps when the answer comes back.
 */

const stubs = vi.hoisted(() => ({
  createTask: vi.fn<(options?: unknown, reporting?: unknown) => Promise<TaskResult<TaskInfo>>>(),
  openTask: vi.fn(),
  projects: [] as (ProjectInfo & { machine?: string })[],
  peers: [] as { name: string; online: boolean; settled: boolean }[],
  machinesKnown: true,
}));

vi.mock("@/frontend/TaskContext", () => ({
  useTasks: () => ({
    projects: stubs.projects,
    createTask: stubs.createTask,
    peers: stubs.peers,
    machinesKnown: stubs.machinesKnown,
    self: "laptop",
  }),
}));
vi.mock("@/frontend/hooks/use-task-nav", async (importOriginal) => ({
  // The real module, with only the navigation replaced. `COMPOSER_PROMPT_ID`
  // in particular has to be the real one: the composer puts it on the textarea
  // and `useOpenComposer` focuses by it, so a copy of the literal here would
  // keep passing after the constant moved — which is the drift worth catching.
  ...(await importOriginal<typeof import("@/frontend/hooks/use-task-nav")>()),
  useOpenTask: () => stubs.openTask,
}));

const { Composer } = await import("./Composer");
// The real constant, through the mock above, which spreads the real module.
const { COMPOSER_PROMPT_ID } = await import("@/frontend/hooks/use-task-nav");

function project(
  id: string,
  overrides: Partial<ProjectInfo & { machine: string }> = {},
): ProjectInfo & { machine?: string } {
  return {
    id,
    name: id,
    initialPath: "",
    taskIds: [],
    defaultModel: null,
    defaultProfile: null,
    defaultPermissionMode: null,
    defaultBaseRef: null,
    setupCommand: null,
    worktreeCopy: null,
    worktreeDefault: false,
    ...overrides,
  };
}

const created = { id: "task-1" } as TaskInfo;

/** A profile row as `GET /api/profiles` answers it. Only `model` varies here —
 * it is the one capability the composer renders anything from — so the rest is
 * spelled once rather than at three call sites. */
function profile(name: string, label: string, model: boolean): ProfileSummary {
  return {
    name,
    label,
    capabilities: {
      sessionId: model, resume: model, continue: model,
      hooks: false, model, permissionMode: false, prompt: model,
    },
  };
}

/** The daemon's real built-ins, which is what the composer offers. `shell` is
 * the one that takes no model — the profile that runs a plain shell and is
 * passed nothing at all — so it is what the disabled-control tests use. */
let profiles: ProfileSummary[];

beforeEach(() => {
  // Module state, so a draft typed into by one test is one the next would
  // open on — prompt, attachments, project and all.
  resetComposerDraft();
  stubs.projects = [project("general"), project("web")];
  stubs.peers = [];
  stubs.machinesKnown = true;
  stubs.createTask.mockReset();
  stubs.createTask.mockResolvedValue({ ok: true, value: created });
  stubs.openTask.mockReset();
  profiles = [
    profile("claude", "Claude Code", true),
    profile("shell", "Shell (no agent)", false),
    profile("pi", "pi", true),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(profiles), {
          headers: { "content-type": "application/json" },
        }),
    ),
  );
});

afterEach(() => vi.unstubAllGlobals());

/** The composer under a query client, because the agent list is fetched.
 *
 * As a `wrapper` rather than a wrapping element, so `rerender` keeps the
 * provider — the `?project=` tests re-render the composer in place and would
 * otherwise remount it without one.
 */
function mount(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(node, { wrapper: Wrapper });
}

function type(text: string) {
  const box = screen.getByLabelText("Prompt");
  fireEvent.change(box, { target: { value: text } });
  return box;
}

/** The value a text field is showing. Read off the element rather than through
 * jest-dom's matchers, which this project extends `expect` with but has no
 * types for. The two `Select`s are read with `selectValue`, which returns the
 * label Radix shows rather than a value the DOM no longer carries. */
function valueOf(name: string): string {
  return (screen.getByLabelText(name) as HTMLInputElement).value;
}

function startButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: /start task/i }) as HTMLButtonElement;
}

/** ⌘⏎ as the browser reports it. Ctrl is the other half of the same binding. */
function submitKey(target: Element, key: Record<string, boolean> = { metaKey: true }) {
  fireEvent.keyDown(target, { key: "Enter", ...key });
}

test("⌘⏎ starts the task and opens its agent tab", async () => {
  mount(<Composer />);
  submitKey(type("ship it"));

  await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
  expect(stubs.createTask.mock.calls[0]![0]).toEqual({
    prompt: "ship it",
    projectId: "general",
    // The model select was not touched and the project's column is unset, so
    // nothing about the model goes on the wire and the server resolves it from
    // the project. The agent select says the same thing the same way.
    model: undefined,
    profile: undefined,
    // The grid the agent is spawned at, so its first paint is not laid out for
    // the 80×24 fallback and reflowed on the first attach.
    cols: 120,
    rows: 30,
  });
  // The composer renders its own failures under the textarea, so it asks
  // `request` not to toast them a second time (TASK-57).
  expect(stubs.createTask.mock.calls[0]![1]).toEqual({ inline: true });
  await waitFor(() => expect(stubs.openTask).toHaveBeenCalledWith("task-1", { tab: "agent" }));
});

test("the tabs opened from the project while writing become the new task's (TASK-106)", async () => {
  saveLayout("project:general", openTab(createLayout(), { kind: "file", path: "a.ts" }));
  clearLayout("task-1");
  mount(<Composer />);
  submitKey(type("ship it"));

  await waitFor(() => expect(stubs.openTask).toHaveBeenCalledWith("task-1", { tab: "agent" }));
  const keys = (id: string) => loadLayout(id).groups.flatMap((g) => g.tabs.map((t) => t.key));
  expect(keys("task-1")).toEqual(["agent", "file:a.ts"]);
  // The project's composer starts fresh for the next task.
  expect(keys("project:general")).toEqual(["agent"]);
  clearLayout("task-1");
});

describe("the worktree options", () => {
  /** A project with somewhere to branch from. The two default fixtures have no
   * `initialPath`, which is the General case: nowhere to add a worktree to. */
  function withRepo(overrides: Partial<ProjectInfo> = {}) {
    stubs.projects = [project("web", { initialPath: "~/projects/web", ...overrides })];
  }

  function worktreeBox(): HTMLInputElement {
    return screen.getByLabelText("worktree") as HTMLInputElement;
  }

  /** The options the composer actually built, typed — the mock records them as
   * `unknown`, and every assertion below is about one field of them. */
  function sent(): CreateTaskOptions {
    return stubs.createTask.mock.calls[0]![0] as CreateTaskOptions;
  }

  test("is off, and unusable, for a project with no directory", () => {
    mount(<Composer />);

    // Disabled rather than absent, so the options row does not reflow as the
    // project selection moves between one kind of project and the other.
    expect(worktreeBox().disabled).toBe(true);
    expect(worktreeBox().checked).toBe(false);
    expect(screen.queryByLabelText("Base ref")).toBeNull();
    // And the reason is on the *label*, not the input. `Checkbox` renders its
    // input `sr-only`, and a 1px clipped element that is also disabled takes no
    // pointer events at all — so a tooltip left to land there is one nobody can
    // ever hover, which is worst for the message that most needs reading.
    expect(screen.getByTitle(/no directory to branch from/).tagName).toBe("LABEL");
  });

  test("starts where the project's default puts it", () => {
    withRepo({ worktreeDefault: true, defaultBaseRef: "release" });
    mount(<Composer />);

    expect(worktreeBox().checked).toBe(true);
    // Seeded during the render that moves the selection, not in an effect —
    // otherwise ⌘⏎ in the first frame would send the previous project's answer.
    expect(valueOf("Base ref")).toBe("release");
  });

  test("sends nothing when it agrees with the project", async () => {
    withRepo({ worktreeDefault: true, defaultBaseRef: "release" });
    mount(<Composer />);
    submitKey(type("inherit it"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    // "I did not touch this" and "I chose the same thing" are the same
    // request, so a project whose default later changes moves the tasks that
    // never overrode it.
    expect(sent().worktree).toBeUndefined();
    expect(sent().baseRef).toBe("release");
  });

  test("sends the override when it disagrees", async () => {
    withRepo({ worktreeDefault: false });
    mount(<Composer />);
    fireEvent.click(worktreeBox());
    submitKey(type("branch it"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect(sent().worktree).toBe(true);
  });

  test("the base ref appears with the worktree and not without it", async () => {
    withRepo({ worktreeDefault: false });
    mount(<Composer />);

    // It decides nothing on its own: a task in the project's own checkout is
    // on whatever branch the user left it on.
    expect(screen.queryByLabelText("Base ref")).toBeNull();
    fireEvent.click(worktreeBox());
    fireEvent.change(screen.getByLabelText("Base ref"), { target: { value: " main " } });
    submitKey(type("from main"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect(sent().baseRef).toBe("main");
  });

  test("a blank base ref is no override, not a ref called nothing", async () => {
    withRepo({ worktreeDefault: true });
    mount(<Composer />);
    fireEvent.change(screen.getByLabelText("Base ref"), { target: { value: "   " } });
    submitKey(type("default base"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    // The server refuses a blank ref outright, so sending one would turn
    // "leave it to the project" into a 400.
    expect(sent().baseRef).toBeUndefined();
  });
});

test("Ctrl+⏎ is the same binding", async () => {
  mount(<Composer />);
  submitKey(type("ship it"), { ctrlKey: true });
  await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
});

describe("starting with no prompt", () => {
  test("the button starts one on the chosen options", async () => {
    stubs.projects = [project("general"), project("web", { defaultModel: "fable" })];
    mount(<Composer projectId="web" />);

    expect(startButton().disabled).toBe(false);
    fireEvent.click(startButton());

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    const sent = stubs.createTask.mock.calls[0]![0] as CreateTaskOptions;
    expect(sent).toMatchObject({ projectId: "web", model: "fable" });
    // Absent rather than blank: the server refuses `""`, and reads a missing
    // prompt as a task started without one.
    expect(sent.prompt).toBeUndefined();
    await waitFor(() => expect(stubs.openTask).toHaveBeenCalledWith("task-1", { tab: "agent" }));
  });

  test("⌘⏎ in an empty box does the same", async () => {
    mount(<Composer />);
    submitKey(screen.getByLabelText("Prompt"));
    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect((stubs.createTask.mock.calls[0]![0] as CreateTaskOptions).prompt).toBeUndefined();
  });

  test("a whitespace-only prompt is no prompt", async () => {
    mount(<Composer />);
    submitKey(type("   \n  "));
    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect((stubs.createTask.mock.calls[0]![0] as CreateTaskOptions).prompt).toBeUndefined();
  });

  test("nothing starts before there is a project", async () => {
    stubs.projects = [];
    mount(<Composer />);

    // Both halves: the button says so, and the keystroke that bypasses the
    // button has to agree with it.
    expect(startButton().disabled).toBe(true);
    submitKey(type("ship it"));
    await Promise.resolve();
    expect(stubs.createTask).not.toHaveBeenCalled();
  });

  test("a second ⌘⏎ while the first is in flight starts nothing", async () => {
    let finish!: (result: TaskResult<TaskInfo>) => void;
    stubs.createTask.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    mount(<Composer />);
    const box = screen.getByLabelText("Prompt");

    submitKey(box);
    await waitFor(() => expect(startButton().disabled).toBe(true));
    submitKey(box);
    await Promise.resolve();
    expect(stubs.createTask).toHaveBeenCalledTimes(1);
    finish({ ok: true, value: created });
    await waitFor(() => expect(stubs.openTask).toHaveBeenCalledTimes(1));
  });
});

test("a failed create keeps the prompt and says why", async () => {
  stubs.createTask.mockResolvedValue({
    ok: false,
    error: { status: 500, message: "spawn ENOENT" },
  });
  mount(<Composer />);
  submitKey(type("ship it"));

  expect((await screen.findByRole("alert")).textContent).toBe("spawn ENOENT");
  // The only copy of what the user wrote.
  expect(valueOf("Prompt")).toBe("ship it");
  expect(stubs.openTask).not.toHaveBeenCalled();
  // And it can be tried again.
  expect(startButton().disabled).toBe(false);
});

test("what the select shows is what gets sent", async () => {
  // The project's own column is seeded into the select rather than left as
  // "Project default", so the user can see what they are about to run.
  stubs.projects = [project("general", { defaultModel: "opus" })];
  mount(<Composer />);

  expect(selectValue("model")).toBe("Opus");
  chooseOption("model", "Fable");
  submitKey(type("ship it"));

  await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
  // The label is capitalised; what goes on `claude --model` is not.
  expect(stubs.createTask.mock.calls[0]![0]).toMatchObject({ model: "fable" });
});

/**
 * Choosing the agent (TASK-89.3).
 *
 * The list is fetched, so every assertion here is about a control that renders
 * once before the answer exists and again after — which is the whole reason
 * the agent has a seeding key of its own.
 */
describe("the agent select", () => {
  test("seeds from the project's default once the list arrives", async () => {
    stubs.projects = [project("general", { defaultProfile: "pi" })];
    mount(<Composer />);

    // The frame before the fetch lands: "pi" is not an option yet, so the
    // control shows the only thing it honestly can.
    expect(selectValue("agent")).toBe("Project default (pi)");
    // And it corrects itself rather than staying wrong, which a seed keyed
    // only on the project selection would not have done — nothing about the
    // selection changed when the answer came back.
    await waitFor(() => expect(selectValue("agent")).toBe("pi"));
  });

  test("changing project re-seeds it from the project it moved to", async () => {
    stubs.projects = [
      project("general", { defaultProfile: "pi" }),
      project("web", { defaultProfile: "shell" }),
    ];
    mount(<Composer />);
    await waitFor(() => expect(selectValue("agent")).toBe("pi"));

    chooseOption("project", "web");

    // Not carried across: the choice belonged to the project it was read from.
    expect(selectValue("agent")).toBe("Shell (no agent)");
  });

  test("an untouched select on a project that decided nothing sends nothing", async () => {
    // The default fixtures have no `default_profile`, so the control is on the
    // unset choice and stays there — and an absent field is what lets the
    // server resolve it, which is what gives the API and the CLI the same
    // answer for free.
    mount(<Composer />);
    submitKey(type("ship it"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect(stubs.createTask.mock.calls[0]![0]).toMatchObject({ profile: undefined });
  });

  test("a chosen agent is sent by name", async () => {
    // Seeded from a project that names one, which is also the only
    // deterministic signal that the fetched list has landed: the control
    // cannot show a label the list does not hold.
    stubs.projects = [project("general", { defaultProfile: "claude" })];
    mount(<Composer />);
    await waitFor(() => expect(selectValue("agent")).toBe("Claude Code"));

    chooseOption("agent", "pi");
    submitKey(type("ship it"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    // A name, never a command: the templates stay in the daemon's
    // configuration and only the name goes over the wire (TASK-42).
    expect(stubs.createTask.mock.calls[0]![0]).toMatchObject({ profile: "pi" });
  });

  test("an agent that takes no model disables the model select", async () => {
    stubs.projects = [project("general", { defaultProfile: "claude" })];
    mount(<Composer />);
    await waitFor(() => expect(selectValue("agent")).toBe("Claude Code"));

    // Nothing is disabled for claude, which takes one.
    const model = () => screen.getByRole("combobox", { name: "model" }) as HTMLButtonElement;
    expect(model().disabled).toBe(false);

    // The shell profile is passed nothing at all — no prompt, no model — so a
    // model chosen beside it would be silently dropped at the spawn. Disabled
    // rather than hidden, so the row does not reflow.
    chooseOption("agent", "Shell (no agent)");
    expect(model().disabled).toBe(true);
    expect(model().title).toBe("This agent takes no model");
    // And its empty choice names no model and no agent's default (TASK-161).
    expect(selectValue("model")).toBe("No model");

    chooseOption("agent", "pi");
    expect(model().disabled).toBe(false);
  });

  test("the project's default decides it too, not just an explicit choice", async () => {
    // The effective profile is what the *server* will resolve to, so a project
    // defaulting to the shell disables the model with the select still on the
    // empty choice.
    stubs.projects = [project("general", { defaultProfile: "shell" })];
    mount(<Composer />);

    await waitFor(() =>
      expect((screen.getByRole("combobox", { name: "model" }) as HTMLButtonElement).disabled)
        .toBe(true),
    );
  });

  test("nothing is disabled while the list has not arrived", () => {
    stubs.projects = [project("general", { defaultProfile: "shell" })];
    mount(<Composer />);

    // "We have not been told yet" is not "this agent takes no model": a
    // control greyed out on a guess is worse than one that lets the server
    // give the real answer.
    expect((screen.getByRole("combobox", { name: "model" }) as HTMLButtonElement).disabled)
      .toBe(false);
    expect(selectValue("agent")).toBe("Project default (shell)");
  });
});

test("the composer never sends a permission mode", async () => {
  // TASK-80: the mode chip is gone, and with it any `--permission-mode` this
  // surface could put on the agent's argv. The field, the column and the
  // server's resolution of them all stay — the API and the CLI still set one.
  stubs.projects = [project("general", { defaultPermissionMode: "plan" })];
  mount(<Composer />);

  expect(screen.queryByRole("combobox", { name: "mode" })).toBeNull();
  submitKey(type("ship it"));

  await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
  expect(stubs.createTask.mock.calls[0]![0]).not.toHaveProperty("permissionMode");
});

test("changing project re-seeds the model from the project it moved to", async () => {
  stubs.projects = [project("general", { defaultModel: "opus" }), project("web")];
  mount(<Composer />);
  expect(selectValue("model")).toBe("Opus");

  chooseOption("project", "web");
  // Not carried across: the choice belonged to the project it was read from.
  // "web" sets no model, so the agent picks its own, and the chip says whose.
  await waitFor(() => expect(selectValue("model")).toBe("Claude Code default"));
});

/**
 * Saying what the empty choice resolves to (TASK-161).
 *
 * A bare "Project default" made the user remember every project's settings,
 * so they chose explicitly every time. The chips seed from a project that set
 * something; these are the cases where the empty choice is what shows.
 */
describe("the empty choice names its default", () => {
  test("a project that set nothing shows Claude Code and the agent's own model", async () => {
    mount(<Composer />);

    await waitFor(() => expect(selectValue("agent")).toBe("Default (Claude Code)"));
    expect(selectValue("model")).toBe("Claude Code default");
  });

  test("the model's default follows the agent the task will run on", async () => {
    mount(<Composer />);
    await waitFor(() => expect(selectValue("model")).toBe("Claude Code default"));

    chooseOption("agent", "pi");
    expect(selectValue("model")).toBe("pi default");
  });

  test("choosing it on a project with a default names that default", async () => {
    stubs.projects = [project("general", { defaultModel: "opus", defaultProfile: "pi" })];
    mount(<Composer />);
    await waitFor(() => expect(selectValue("agent")).toBe("pi"));

    chooseOption("model", "Project default (Opus)");
    chooseOption("agent", "Project default (pi)");
    expect(selectValue("model")).toBe("Project default (Opus)");
    expect(selectValue("agent")).toBe("Project default (pi)");

    // And it is still the empty choice: nothing goes on the wire, and the
    // server resolves both against the project.
    submitKey(type("ship it"));
    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect(stubs.createTask.mock.calls[0]![0]).toMatchObject({
      model: undefined,
      profile: undefined,
    });
  });
});

describe("the project a group's + asked for", () => {
  test("opens on that project, seeded from its columns", () => {
    // TASK-77: `/?project=web`. Not just the select — the project's own
    // defaults come with it, since the seeding is keyed off the selection and
    // this moved the selection.
    stubs.projects = [project("general"), project("web", { defaultModel: "sonnet" })];
    mount(<Composer projectId="web" />);

    expect(selectValue("project")).toBe("web");
    expect(selectValue("model")).toBe("Sonnet");
  });

  test("a changed ?project= moves the selection and nothing else", () => {
    // Back and Forward. Every `+` pushes a history entry, so navigating across
    // them changes this prop on a composer that is already mounted — and that
    // is all that happens: no remount, and no press writing the store. The
    // composer hands the new address to the draft store, which moves the
    // selection because it differs from the one last applied.
    const view = mount(<Composer />);
    type("ship it");
    expect(selectValue("project")).toBe("general");

    view.rerender(<Composer projectId="web" />);

    expect(selectValue("project")).toBe("web");
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("ship it");
  });

  test("arriving while the user is typing moves the selection and nothing else", () => {
    // The real shape of it: `/` is already showing, so pressing a group's `+`
    // is a write to the draft under a live composer rather than a new mount.
    // The prompt is the user's, and the press moves only the project.
    mount(<Composer />);
    type("ship it");
    expect(selectValue("project")).toBe("general");

    act(() => requestComposerProject("web"));

    expect(selectValue("project")).toBe("web");
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("ship it");
  });

  test("a press lands even when the URL already names that project", () => {
    // TASK-82, the whole of it: opened at `/?project=web`, chip moved to
    // general by hand, then web's `+` pressed again. The navigation behind that
    // press goes to the address already showing and so changes nothing, which
    // is why the press writes the draft's project directly rather than leaving
    // it to the address.
    mount(<Composer projectId="web" />);
    chooseOption("project", "general");
    type("ship it");
    expect(selectValue("project")).toBe("general");

    act(() => requestComposerProject("web"));

    expect(selectValue("project")).toBe("web");
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("ship it");
  });

  test("an id that names no project is not honoured", () => {
    // A preference, not an address: a stale link or a project deleted on
    // another client leaves the composer on the first project rather than on
    // nothing at all.
    mount(<Composer projectId="nope" />);

    expect(selectValue("project")).toBe("general");
  });
});

/**
 * Where the caret goes on mount (TASK-79).
 *
 * The viewport is stubbed per test rather than left to happy-dom's default,
 * because the whole question is what `useIsMobile` answers *on the first
 * render*: an `autoFocus` decided a frame late has already popped the phone's
 * soft keyboard.
 */
describe("the caret on a phone", () => {
  /** A `matchMedia` that answers one way for every query. Written out in full
   * because `useIsMobile` subscribes to the list it gets back, and a stub
   * missing `addEventListener` throws on mount rather than reporting a width. */
  function stubViewport(matches: boolean) {
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches,
      media,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      onchange: null,
      dispatchEvent: () => false,
    }));
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function promptBox(): HTMLTextAreaElement {
    return screen.getByLabelText("Prompt") as HTMLTextAreaElement;
  }

  test("on a desktop the caret is in the prompt as soon as it mounts", () => {
    stubViewport(false);
    mount(<Composer />);

    // Arriving at `/` on a desktop means the user is about to type.
    expect(document.activeElement).toBe(promptBox());
  });

  test("on a phone nothing is focused, so the soft keyboard stays down", () => {
    stubViewport(true);
    mount(<Composer />);

    // `autoFocus` fires on every mount of `/` — the initial load, a redirect
    // from a dead task URL — and each one would cover a third of the viewport
    // with a keyboard the user never asked for.
    expect(document.activeElement).not.toBe(promptBox());
    expect(document.activeElement).toBe(document.body);
  });

  test("the deliberate press still lands on a phone", () => {
    stubViewport(true);
    mount(<Composer />);

    // Exactly what `useOpenComposer` does once its navigation settles: the box
    // is addressed by id precisely so the New task button can reach it whether
    // or not `/` remounted.
    document.getElementById(COMPOSER_PROMPT_ID)?.focus();

    expect(document.activeElement).toBe(promptBox());
  });
});

/**
 * Attachments (TASK-93).
 *
 * The upload is stubbed at `fetch`, not at a module boundary, because what is
 * under test is the *order*: the files go up first and the paths they came
 * back on are what the prompt is built from, so a create that ran before the
 * upload answered would still pass a mock of `uploadStaged`.
 */
describe("attachments", () => {
  /** Every path the stub has answered with, in order — the composer appends
   * these to the prompt, and the assertions below name them. */
  let uploaded: File[][];

  beforeEach(() => {
    uploaded = [];
    // Routed by URL: the outer `beforeEach` answers everything with the
    // profile list, and `uploadStaged` reading that would get `paths:
    // undefined` rather than a failure anyone could read.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/uploads") {
          const files = ((init?.body as FormData).getAll("files") as File[]);
          uploaded.push(files);
          return Response.json({
            paths: files.map((f) => `/home/me/.codetoaster/uploads/abc/${f.name}`),
          });
        }
        return Response.json(profiles);
      }),
    );
  });

  function png(name: string, bytes = 2048): File {
    return new File([new Uint8Array(bytes)], name, { type: "image/png" });
  }

  function attach(...files: File[]) {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files } });
  }

  function chips(): string[] {
    const list = screen.queryByRole("list", { name: "Attachments" });
    return list ? Array.from(list.children).map((li) => li.textContent ?? "") : [];
  }

  function attachButton(): HTMLButtonElement {
    return screen.getByRole("button", { name: "Attach files" }) as HTMLButtonElement;
  }

  test("a file attached by the button becomes a chip, and its path joins the prompt", async () => {
    mount(<Composer />);
    type("what is wrong here");
    attach(png("shot.png"));

    // Name and size, so a chip says which screenshot it is.
    expect(chips()).toEqual(["shot.png2.0 KB"]);
    // Nothing is written until submit: a composer the user walks away from
    // leaves no files behind.
    expect(uploaded).toEqual([]);

    submitKey(screen.getByLabelText("Prompt"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.map((f) => f.name)).toEqual(["shot.png"]);
    // Under the ask, never over it: `titleFromPrompt` takes the first non-empty
    // line, and a prompt led by a path titles the task with one.
    expect((stubs.createTask.mock.calls[0]![0] as CreateTaskOptions).prompt).toBe(
      "what is wrong here\n\n/home/me/.codetoaster/uploads/abc/shot.png",
    );
  });

  test("a chip can be taken back off", () => {
    mount(<Composer />);
    attach(png("a.png"), png("b.png"));
    expect(chips()).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Remove a.png" }));

    expect(chips()).toEqual(["b.png2.0 KB"]);
  });

  test("a pasted screenshot attaches, and a pasted paragraph still types", () => {
    mount(<Composer />);
    const box = screen.getByLabelText("Prompt");

    fireEvent.paste(box, { clipboardData: { files: [png("Screenshot.png")] } });
    expect(chips()).toEqual(["Screenshot.png2.0 KB"]);

    // The other half of the same handler: a paste carrying no files is the
    // browser's to handle, so the default is left alone.
    const textPaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(textPaste, "clipboardData", { value: { files: [] } });
    box.dispatchEvent(textPaste);
    expect(textPaste.defaultPrevented).toBe(false);
  });

  test("files dropped on the composer attach", () => {
    const { container } = mount(<Composer />);
    const zone = container.firstElementChild!;
    const dataTransfer = { types: ["Files"], files: [png("dropped.png")] };

    fireEvent.dragEnter(zone, { dataTransfer });
    expect(screen.getByText("Drop files to attach")).toBeTruthy();

    fireEvent.drop(zone, { dataTransfer });

    expect(chips()).toEqual(["dropped.png2.0 KB"]);
    // The overlay goes with the drag that raised it.
    expect(screen.queryByText("Drop files to attach")).toBeNull();
  });

  test("an attachment on its own is the whole prompt", async () => {
    mount(<Composer />);
    attach(png("shot.png"));

    // "Look at this" is a complete ask, and the path is what the agent needs.
    fireEvent.click(startButton());

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect((stubs.createTask.mock.calls[0]![0] as CreateTaskOptions).prompt).toBe(
      "/home/me/.codetoaster/uploads/abc/shot.png",
    );
  });

  test("a failed upload starts nothing, and leaves the prompt and the chips alone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/uploads"
          ? Response.json({ error: "Disk is full" }, { status: 500 })
          : Response.json(profiles),
      ),
    );
    mount(<Composer />);
    type("what is wrong here");
    attach(png("shot.png"));
    submitKey(screen.getByLabelText("Prompt"));

    // The server's own words, inline under the form — the same place a failed
    // create reports, and for the same reason.
    expect((await screen.findByRole("alert")).textContent).toBe("Disk is full");
    // A task whose prompt names files that were never written is worse than no
    // task at all, so the create never runs.
    expect(stubs.createTask).not.toHaveBeenCalled();
    // Everything the user assembled is still there, so the same ⌘⏎ retries it.
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
      "what is wrong here",
    );
    expect(chips()).toEqual(["shot.png2.0 KB"]);
    expect(startButton().disabled).toBe(false);
  });

  test("a file offered while the upload is in flight is refused, not lost", async () => {
    // The submit snapshots the list before awaiting the upload, so anything
    // that joined it after would be uploaded by nobody and named in no prompt.
    // Held open by hand, because the whole question is what the composer does
    // in the window between the request going out and the answer coming back.
    let release!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== "/api/uploads") return Response.json(profiles);
        const files = (init?.body as FormData).getAll("files") as File[];
        uploaded.push(files);
        await inFlight;
        return Response.json({
          paths: files.map((f) => `/home/me/.codetoaster/uploads/abc/${f.name}`),
        });
      }),
    );

    mount(<Composer />);
    type("what is wrong here");
    attach(png("a.png"));
    submitKey(screen.getByLabelText("Prompt"));
    await waitFor(() => expect(uploaded).toHaveLength(1));

    attach(png("b.png"));

    // Refused rather than added, and the button says so before anyone tries.
    expect(chips()).toEqual(["a.png2.0 KB"]);
    expect(attachButton().disabled).toBe(true);

    await act(async () => {
      release();
      await inFlight;
    });

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect(uploaded).toHaveLength(1);
    expect((stubs.createTask.mock.calls[0]![0] as CreateTaskOptions).prompt).toBe(
      "what is wrong here\n\n/home/me/.codetoaster/uploads/abc/a.png",
    );
  });
});

/**
 * The draft outlives the composer (TASK-112).
 *
 * `/` unmounts the composer the moment the user opens a task, so everything
 * here is a mount, an unmount and a second mount: what the user assembled has
 * to be on the second one, and what the address and a `+` press ask for has
 * to land on it the way it would on a live one.
 */
describe("the draft outlives the composer", () => {
  function png(name: string): File {
    return new File([new Uint8Array(2048)], name, { type: "image/png" });
  }

  function attach(...files: File[]) {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files } });
  }

  function chips(): string[] {
    const list = screen.queryByRole("list", { name: "Attachments" });
    return list ? Array.from(list.children).map((li) => li.textContent ?? "") : [];
  }

  function promptValue(): string {
    return (screen.getByLabelText("Prompt") as HTMLTextAreaElement).value;
  }

  test("leaving and coming back finds the prompt, the attachment and the chips", async () => {
    const view = mount(<Composer />);
    type("what is wrong here");
    attach(png("shot.png"));
    await waitFor(() => expect(chips()).toEqual(["shot.png2.0 KB"]));
    chooseOption("model", "Sonnet");

    // Opening a task: the route leaves `/` and the composer goes with it.
    view.unmount();
    mount(<Composer />);

    expect(promptValue()).toBe("what is wrong here");
    expect(chips()).toEqual(["shot.png2.0 KB"]);
    expect(selectValue("model")).toBe("Sonnet");
  });

  test("a project's + pressed while the composer is not mounted still lands", () => {
    const view = mount(<Composer />);
    type("ship it");
    view.unmount();

    // Pressed from a task, where there is no composer to tell.
    requestComposerProject("web");
    mount(<Composer />);

    expect(selectValue("project")).toBe("web");
    expect(promptValue()).toBe("ship it");
  });

  test("the header's + keeps the draft's project", () => {
    const view = mount(<Composer projectId="web" />);
    type("ship it");
    view.unmount();

    // What the header's `+` navigates to: `/` with no preference, which is
    // not an instruction to go back to the first project.
    mount(<Composer />);

    expect(selectValue("project")).toBe("web");
    expect(promptValue()).toBe("ship it");
  });

  test("a remount at the same address re-applies nothing", () => {
    const view = mount(<Composer projectId="web" />);
    chooseOption("project", "general");
    view.unmount();

    // Back to `/?project=web` after a detour through a task. The address did
    // not change, so it is not a new ask, and the hand-moved chip stands.
    mount(<Composer projectId="web" />);

    expect(selectValue("project")).toBe("general");
  });

  test("a successful submit clears the draft and keeps the project", async () => {
    const view = mount(<Composer projectId="web" />);
    submitKey(type("ship it"));
    await waitFor(() => expect(stubs.openTask).toHaveBeenCalledTimes(1));
    view.unmount();

    mount(<Composer />);

    expect(promptValue()).toBe("");
    expect(selectValue("project")).toBe("web");
  });

  test("a submit in flight locks the draft on the next mount too", async () => {
    let finish!: (result: TaskResult<TaskInfo>) => void;
    stubs.createTask.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = mount(<Composer />);
    submitKey(type("ship it"));
    await waitFor(() => expect(startButton().disabled).toBe(true));

    // Away and back while the create is still out.
    view.unmount();
    mount(<Composer />);

    // The same prompt is there, but it is already being sent: neither the
    // button nor a file may act on it a second time.
    expect(promptValue()).toBe("ship it");
    expect(startButton().disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Attach files" }) as HTMLButtonElement).disabled).toBe(true);
    attach(png("late.png"));
    expect(chips()).toEqual([]);
    expect(getComposerDraft().attachments).toEqual([]);

    await act(async () => finish({ ok: true, value: created }));
    await waitFor(() => expect(stubs.openTask).toHaveBeenCalledTimes(1));

    expect(promptValue()).toBe("");
    expect(startButton().disabled).toBe(false);
    expect(stubs.createTask).toHaveBeenCalledTimes(1);
  });

  test("Back to the address of the project already selected keeps the chips", () => {
    const view = mount(<Composer projectId="web" />);
    view.unmount();

    // The header's `+`: `/` with no preference, the draft still on web.
    const plain = mount(<Composer />);
    chooseOption("model", "Sonnet");
    type("ship it");
    plain.unmount();

    // Back to `/?project=web`. The address differs from the last one applied,
    // so it is applied — but it names the project already selected, which is
    // no move, and the chip the user set stands.
    mount(<Composer projectId="web" />);

    expect(selectValue("project")).toBe("web");
    expect(selectValue("model")).toBe("Sonnet");
    expect(promptValue()).toBe("ship it");
  });

  test("a deleted project's overrides are not sent for the one that stands in", () => {
    stubs.projects = [project("general"), project("web", { initialPath: "/tmp/web" })];
    const view = mount(<Composer projectId="web" />);
    fireEvent.click(screen.getByLabelText("worktree"));
    fireEvent.change(screen.getByLabelText("Base ref"), { target: { value: "release/2.0" } });
    expect(getComposerDraft().baseRef).toBe("release/2.0");

    // Deleted on another client: the list the socket delivers no longer has
    // it. The stub reads `stubs.projects` at render time, so a re-render is
    // the list arriving.
    stubs.projects = [project("general")];
    view.rerender(<Composer projectId="web" />);

    expect(selectValue("project")).toBe("general");
    // General has no directory, so its worktree is off and there is no base
    // ref to show — and none left in the draft to send.
    expect(screen.queryByLabelText("Base ref")).toBeNull();
    expect(getComposerDraft().projectId).toBe("general");
    expect(getComposerDraft().worktree).toBeNull();
    expect(getComposerDraft().baseRef).toBeNull();
  });

  test("an unmount releases no object URL; leaving the draft does", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    try {
      const view = mount(<Composer />);
      attach(png("shot.png"));
      await waitFor(() => expect(chips()).toHaveLength(1));
      const url = getComposerDraft().attachments[0]!.previewUrl;
      expect(url).toBeTruthy();

      // The thumbnail must still draw when the user comes back.
      view.unmount();
      expect(revoke).not.toHaveBeenCalled();

      resetComposerDraft();
      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith(url);
    } finally {
      revoke.mockRestore();
    }
  });
});

/**
 * `@` completion over the prompt (TASK-100).
 *
 * `fetch` is routed by URL here, because the whole question is *which* endpoint
 * a query reaches: one starting with `/` or `~` is the filesystem lister and
 * anything else is the project's own files. Every assertion about the caret
 * passes `selectionStart` explicitly — happy-dom does not place one for you,
 * and where the caret is, is what decides whether there is a mention at all.
 */
describe("path completion", () => {
  /** Every URL `fetch` was called with, so a test can assert what was asked as
   * well as what came back. */
  let asked: string[];

  const HITS = [
    { path: "src/parser.ts", name: "parser.ts", indices: [] },
    { path: "src/palette.tsx", name: "palette.tsx", indices: [] },
  ];

  const LISTING = {
    parent: "",
    directories: ["Users"],
    home: "/home/me",
    entries: [
      { name: "Users", isDirectory: true },
      { name: "usr.txt", isDirectory: false },
    ],
  };

  beforeEach(() => {
    asked = [];
    // The composer only offers relative completion for a project that has
    // somewhere to look, so `web` gets a directory and `general` keeps none.
    stubs.projects = [project("general"), project("web", { initialPath: "~/projects/web" })];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (url.startsWith("/api/projects/")) return Response.json({ results: HITS });
        if (url.startsWith("/api/directories")) return Response.json(LISTING);
        return Response.json(profiles);
      }),
    );
  });

  /** Typing, with the caret where it would be — at the end of what was typed,
   * unless the test says otherwise. The file-level `type` carries no caret, and
   * every key the completion owns checks one, so these tests use this. */
  function typeAt(text: string, caret = text.length) {
    const box = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    fireEvent.change(box, {
      target: { value: text, selectionStart: caret, selectionEnd: caret },
    });
    return box;
  }

  function options(): string[] {
    return screen.queryAllByRole("option").map((el) => el.textContent ?? "");
  }

  /** Out-wait the 150ms debounce, so a test asserting that *nothing* was asked
   * has given the query every chance to go out. */
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
  }

  /** Mount on the project that has a directory, and get past the 150ms debounce
   * and the request it starts. */
  async function open(text: string, caret?: number) {
    mount(<Composer projectId="web" />);
    typeAt(text, caret);
    await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
  }

  test("a query after @ opens the list", async () => {
    await open("look at @src");

    expect(options()).toEqual(["src/parser.ts", "src/palette.tsx"]);
    const box = screen.getByLabelText("Prompt");
    expect(box.getAttribute("aria-expanded")).toBe("true");
    expect(box.getAttribute("aria-activedescendant")).toBe(
      screen.queryAllByRole("option")[0]!.id,
    );
  });

  test("an @ inside a word is an address, not a completion", async () => {
    mount(<Composer projectId="web" />);
    typeAt("mail tma@example.com");

    // Long enough for the debounce it never set to have fired.
    await settle();
    expect(options()).toEqual([]);
    expect(asked.some((url) => url.startsWith("/api/projects/"))).toBe(false);
  });

  test("arrow keys move the highlight and Enter takes the row", async () => {
    await open("look at @src");
    const box = screen.getByLabelText("Prompt") as HTMLTextAreaElement;

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(screen.queryAllByRole("option")[1]!.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(box, { key: "Enter" });

    // The `@` stays, so the caret can come back into the token later; a file
    // ends it with a space.
    expect(valueOf("Prompt")).toBe("look at @src/palette.tsx ");
    expect(box.selectionStart).toBe(valueOf("Prompt").length);
    // Nothing was started: plain Enter with the list open is "take this one".
    expect(stubs.createTask).not.toHaveBeenCalled();
    await waitFor(() => expect(options()).toEqual([]));
  });

  test("Tab accepts as well", async () => {
    await open("look at @src");
    fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Tab" });

    expect(valueOf("Prompt")).toBe("look at @src/parser.ts ");
  });

  test("a row taken with the mouse accepts without blurring the field", async () => {
    await open("look at @src");
    const row = screen.queryAllByRole("option")[1]!;

    // `mousedown`, not `click`: click lands after the blur that would have
    // closed the list out from under the pointer.
    fireEvent.mouseDown(row);

    expect(valueOf("Prompt")).toBe("look at @src/palette.tsx ");
  });

  test("Escape closes the list and leaves the prompt alone", async () => {
    await open("look at @src");
    fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Escape" });

    await waitFor(() => expect(options()).toEqual([]));
    expect(valueOf("Prompt")).toBe("look at @src");
    expect(stubs.createTask).not.toHaveBeenCalled();
  });

  test("⌘⏎ still submits with the list open", async () => {
    await open("look at @src");
    submitKey(screen.getByLabelText("Prompt"));

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect((stubs.createTask.mock.calls[0]![0] as CreateTaskOptions).prompt).toBe("look at @src");
  });

  test("an absolute query goes to the filesystem lister, and a directory stays open", async () => {
    await open("@/Us");

    expect(asked.some((url) => url.startsWith("/api/directories?path=%2FUs&files=1"))).toBe(true);
    // A directory is drawn with its slash, and a file beside it without one.
    expect(options()).toEqual(["Users/", "usr.txt"]);

    fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Enter" });

    // The token ends in `/`, which is both what lists inside it and what leaves
    // it open for the next Enter one level down.
    expect(valueOf("Prompt")).toBe("@/Users/");
    await waitFor(() => expect(options().length).toBeGreaterThan(0));
    expect(asked.some((url) => url.includes("path=%2FUsers%2F"))).toBe(true);
  });

  test("a relative query in a project with no directory asks nothing", async () => {
    // "General": a task in it runs wherever the daemon does, so there is no
    // repository to fuzzy-match against — and nothing worth an error either.
    mount(<Composer projectId="general" />);
    typeAt("look at @src");

    await settle();
    expect(options()).toEqual([]);
    expect(asked.some((url) => url.startsWith("/api/projects/"))).toBe(false);
  });

  test("an absolute query completes even there — the filesystem is the same", async () => {
    mount(<Composer projectId="general" />);
    typeAt("@/Us");

    await waitFor(() => expect(options()).toEqual(["Users/", "usr.txt"]));
  });

  test("editing an existing token from the middle re-opens on the prefix", async () => {
    mount(<Composer projectId="web" />);
    // The caret inside a token that is already there — which is what a click
    // would leave behind, except that a click alone opens nothing: the mention
    // is read from the change event and from nowhere else.
    typeAt("look at @src/parser.ts", 13);

    await waitFor(() => expect(options().length).toBeGreaterThan(0));
    expect(asked.some((url) => url.endsWith("/files/search?q=src%2F"))).toBe(true);
  });

  test("clicking into a finished token opens nothing", async () => {
    mount(<Composer projectId="web" />);
    // The token is done — it ends in a space — and putting the caret back into
    // it is not a request for suggestions. Only typing is.
    const box = typeAt("look at @src/parser.ts done");
    fireEvent.click(box);
    fireEvent.focus(box);

    await settle();
    expect(options()).toEqual([]);
    expect(asked.some((url) => url.startsWith("/api/projects/"))).toBe(false);
  });

  test("the list closes when the field loses focus", async () => {
    await open("look at @src");
    fireEvent.blur(screen.getByLabelText("Prompt"));

    // On a delay, so a `mousedown` on a row — which blurs the field — still
    // lands on a list that is there to be clicked.
    await waitFor(() => expect(options()).toEqual([]));
  });

  test("Enter with the caret moved out of the token is a newline, not an accept", async () => {
    await open("look at @src");
    const box = screen.getByLabelText("Prompt") as HTMLTextAreaElement;

    // A click or Home moves the caret without a change event, so the list is
    // still on screen while the user is somewhere else entirely. Rewriting the
    // token from here would edit text nowhere near where they are looking.
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: "Enter" });

    expect(valueOf("Prompt")).toBe("look at @src");
    expect(stubs.createTask).not.toHaveBeenCalled();
    // And the list goes, because it is about a token the caret has left.
    await waitFor(() => expect(options()).toEqual([]));
  });

  test("Shift+Tab is not an accept", async () => {
    await open("look at @src");
    // It is the focus moving backwards out of the field, which the list has no
    // business taking.
    fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Tab", shiftKey: true });

    expect(valueOf("Prompt")).toBe("look at @src");
  });

  test("Enter while a directory's listing is in flight is swallowed, not a newline", async () => {
    let release: (() => void) | undefined;
    let listings = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (url.startsWith("/api/projects/")) return Response.json({ results: HITS });
        if (url.startsWith("/api/directories")) {
          listings += 1;
          // The first listing answers at once; the one the accept starts is
          // held open, which is the state the gate exists for.
          if (listings > 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          return Response.json(LISTING);
        }
        return Response.json(profiles);
      }),
    );

    await open("@/Us");
    const box = screen.getByLabelText("Prompt") as HTMLTextAreaElement;

    // Takes `Users/` and asks what is inside it. Nothing has come back yet, so
    // there is no list and nothing to accept.
    fireEvent.keyDown(box, { key: "Enter" });
    expect(valueOf("Prompt")).toBe("@/Users/");
    await waitFor(() => expect(options()).toEqual([]));

    // The second Enter is the user drilling one level further before the
    // answer arrived. It must not become a newline in the middle of the token.
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
    expect(valueOf("Prompt")).toBe("@/Users/");
    expect(stubs.createTask).not.toHaveBeenCalled();

    await act(async () => {
      release!();
    });
    await waitFor(() => expect(options().length).toBeGreaterThan(0));
  });

  test("an absolute prefix through home stays absolute", async () => {
    // The lister answers with a *display* parent — home collapsed to `~` —
    // because that is what the path field shows. A token the user typed
    // absolutely must not come back as `~/…` because it happened to pass
    // through home.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (url.startsWith("/api/directories")) {
          return Response.json({
            parent: "~",
            directories: ["Projects"],
            home: "/home/me",
            entries: [{ name: "Projects", isDirectory: true }],
          });
        }
        return Response.json(profiles);
      }),
    );

    await open("@/home/me/Pro");
    fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Enter" });

    expect(valueOf("Prompt")).toBe("@/home/me/Projects/");
  });

  test("a bare ~ completes to ~/", async () => {
    // `~` is a prefix of home's *siblings*, so the lister's parent is absolute
    // — and the accepted token has to come back as the `~` the user typed
    // rather than as the path it expands to.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (url.startsWith("/api/directories")) {
          return Response.json({
            parent: "/home",
            directories: ["me"],
            home: "/home/me",
            entries: [{ name: "me", isDirectory: true }],
          });
        }
        return Response.json(profiles);
      }),
    );

    await open("@~");
    fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Enter" });

    expect(valueOf("Prompt")).toBe("@~/");
  });

  test("Escape reaches the document when no list is showing", async () => {
    // The list swallows Escape in the capture phase so a shell-level binding
    // does not take one meant for it — but only while it is on screen. An
    // Escape struck with an answer still in flight is the shell's, as it
    // always was.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (url.startsWith("/api/projects/")) return new Promise<Response>(() => {});
        return Response.json(profiles);
      }),
    );

    mount(<Composer projectId="web" />);
    const box = typeAt("look at @src");
    await settle();
    expect(options()).toEqual([]);

    const seen = vi.fn();
    document.addEventListener("keydown", seen);
    try {
      fireEvent.keyDown(box, { key: "Escape" });
      expect(seen).toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", seen);
    }
  });
});

/**
 * Starting a task on a peer (TASK-159.5): every machine's projects are offered,
 * a repeated id is told apart by its machine, and everything machine-local —
 * agents, `@` paths, uploads — is asked of the machine the task will run on.
 */
describe("on a peer", () => {
  let asked: string[];

  beforeEach(() => {
    asked = [];
    // Two Generals: ours, and box's, which has a directory.
    stubs.projects = [
      project("general"),
      project("web", { initialPath: "~/web" }),
      project("general", { machine: "box", initialPath: "/srv/box" }),
      project("api", { machine: "studio" }),
    ];
    stubs.peers = [
      { name: "box", online: true, settled: true },
      { name: "studio", online: false, settled: true },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        asked.push(url);
        if (url.endsWith("/uploads")) {
          const files = (init?.body as FormData).getAll("files") as File[];
          return Response.json({ paths: files.map((f) => `/home/box/up/${f.name}`) });
        }
        if (url.includes("/directories")) {
          return Response.json({ parent: "/", directories: [], home: "/home/box", entries: [] });
        }
        return Response.json(profiles);
      }),
    );
  });

  test("every machine's projects are offered, named by machine, an offline one not choosable", () => {
    mount(<Composer />);
    expect(selectValue("project")).toBe("general · laptop");

    openSelect("project");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "general · laptop",
      "web · laptop",
      "general · box",
      "api · studio · offline",
    ]);
    expect(
      screen.getByRole("option", { name: "api · studio · offline" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  test("a peer's project starts the task there, and asks it for agents, paths and uploads", async () => {
    requestComposerProject("general@box");
    mount(<Composer />);
    expect(selectValue("project")).toBe("general · box");
    await waitFor(() => expect(asked).toContain("/api/m/box/profiles"));
    expect(asked).not.toContain("/api/profiles");

    // An absolute `@` path is a path on box.
    const box = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@/sr", selectionStart: 4, selectionEnd: 4 } });
    await waitFor(() =>
      expect(asked.some((url) => url.startsWith("/api/m/box/directories?path=%2Fsr"))).toBe(true),
    );

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "shot.png")] } });
    fireEvent.change(box, { target: { value: "look" } });
    submitKey(box);

    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect(asked).toContain("/api/m/box/uploads");
    expect(asked).not.toContain("/api/uploads");
    const options = stubs.createTask.mock.calls[0]![0] as CreateTaskOptions;
    // The machine named outright, and the project by the id box knows it by.
    expect(options.machine).toBe("box");
    expect(options.projectId).toBe("general");
    expect(options.prompt).toBe("look\n\n/home/box/up/shot.png");
    expect(asked.every((url) => !url.startsWith("/api/directories"))).toBe(true);
  });

  test("choosing a project moves the task to its machine", async () => {
    mount(<Composer />);
    chooseOption("project", "general · box");
    expect(getComposerDraft().projectId).toBe("general@box");
    submitKey(type("go"));
    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    expect((stubs.createTask.mock.calls[0]![0] as CreateTaskOptions).machine).toBe("box");
  });

  test("this machine's project still starts here, by its bare id", async () => {
    mount(<Composer projectId="general" />);
    submitKey(type("go"));
    await waitFor(() => expect(stubs.createTask).toHaveBeenCalledTimes(1));
    const options = stubs.createTask.mock.calls[0]![0] as CreateTaskOptions;
    expect(options.machine).toBeUndefined();
    expect(options.projectId).toBe("general");
  });

  test("a peer's project named before its machine has answered is waited for", () => {
    // A reload at `/?project=general@box`: this machine's list is in, box's
    // is not yet.
    stubs.projects = [project("general")];
    stubs.peers = [{ name: "box", online: false, settled: false }];
    const view = mount(<Composer projectId="general@box" />);
    expect(getComposerDraft().projectId).toBe("general@box");
    // The chip shows this machine's General meanwhile, so nothing may start.
    expect(startButton().disabled).toBe(true);

    stubs.projects = [project("general"), project("general", { machine: "box" })];
    stubs.peers = [{ name: "box", online: true, settled: true }];
    view.rerender(<Composer projectId="general@box" />);
    expect(selectValue("project")).toBe("general · box");
    expect(startButton().disabled).toBe(false);
  });

  test("a peer's project that is gone once its machine has answered falls back", () => {
    stubs.projects = [project("general"), project("web", { machine: "box" })];
    mount(<Composer projectId="gone@box" />);
    expect(getComposerDraft().projectId).toBe("general");
  });

  test("a key naming a machine the page does not have waits only until the list is in", () => {
    // A stale `/?project=general@gone`: before `/api/machines` answers it may
    // yet be a peer; after, it is not one, and the composer must not stay
    // unable to start anything.
    stubs.machinesKnown = false;
    const view = mount(<Composer projectId="general@gone" />);
    expect(getComposerDraft().projectId).toBe("general@gone");
    expect(startButton().disabled).toBe(true);

    stubs.machinesKnown = true;
    view.rerender(<Composer projectId="general@gone" />);
    expect(getComposerDraft().projectId).toBe("general");
    expect(startButton().disabled).toBe(false);
  });

  test("a project on a peer that is not answering cannot start a task", () => {
    // Chosen while studio was up; its project stays listed now it is down.
    requestComposerProject("api@studio");
    mount(<Composer />);
    expect(getComposerDraft().projectId).toBe("api@studio");
    expect(startButton().disabled).toBe(true);
  });
});
