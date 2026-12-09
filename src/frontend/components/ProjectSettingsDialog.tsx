import type { ProjectInfo, ProjectSettings } from "../../lib/xtmux/types";
import { projectKey, type MachineStamp } from "@/frontend/machines";
import {
  ProjectDialog,
  type MachineChoices,
  type ProjectFormValues,
} from "@/frontend/components/ProjectDialog";

export interface ProjectSettingsDialogProps {
  /** Stamped with its machine when it is a peer's: the dialog browses that
   * machine's disk and offers its agents (TASK-159.5). */
  project: ProjectInfo & MachineStamp;
  /** The page's machines, when it has peers: the dialog then says which one
   * the project is on. */
  machines?: MachineChoices;
  open: boolean;
  onClose: () => void;
  /** One call for the whole dialog. `updateProject` takes the name, the path
   * and the settings together, so saving them as one message is what keeps a
   * half-applied edit from leaving the row disagreeing with itself. */
  onSave: (name: string, initialPath: string, settings: Partial<ProjectSettings>) => void;
}

/** A project's columns as the form carries them: strings, because a text input
 * has no way to say `null` and blank already means unset everywhere below. */
function valuesOf(project: ProjectInfo): ProjectFormValues {
  return {
    name: project.name,
    path: project.initialPath ?? "",
    defaultModel: project.defaultModel ?? "",
    defaultProfile: project.defaultProfile ?? "",
    defaultBaseRef: project.defaultBaseRef ?? "",
    worktreeDefault: project.worktreeDefault,
    setupCommand: project.setupCommand ?? "",
    worktreeCopy: project.worktreeCopy ?? "",
  };
}

/**
 * Editing a project: `ProjectDialog` seeded from one that exists.
 *
 * The form itself lives there and is shared with creating a project, which
 * used to ask for two of these eight fields (TASK-81). What is left here is
 * the half that differs - where the values come from, what the title says, and
 * where Save sends them.
 */
export function ProjectSettingsDialog({
  project,
  machines,
  open,
  onClose,
  onSave,
}: ProjectSettingsDialogProps) {
  return (
    <ProjectDialog
      open={open}
      title={`${project.name} settings`}
      description="What this project is, and what its tasks default to. The composer can override each default."
      confirmLabel="Save"
      initial={valuesOf(project)}
      // Keyed by project, so a dialog reopened on a different row re-reads
      // rather than showing the last one's values. With its machine, since a
      // peer's `general` is another row with the same id.
      seedKey={projectKey(project.id, project.machine)}
      onSubmit={onSave}
      onClose={onClose}
      machine={project.machine}
      machines={machines}
      machineFixed
    />
  );
}
