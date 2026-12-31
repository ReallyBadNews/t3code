// oxlint-disable t3code/no-untranslated-copy -- This fork is English only, which keeps the catalogs free of rebase conflicts.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { EnvironmentProject } from "./models.ts";
import { buildProjectGroups } from "./projectGrouping.ts";
import { isScratchProject } from "./projects.ts";

/** The choice to work without a folder. */
export const NO_FOLDER_KEY = "none";

export interface FolderMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly scratchWorkspaceRoot: string | null;
  /** Why it can't run a new project now, or null when it can. */
  readonly unavailable: string | null;
}

export interface FolderLocation {
  readonly key: string;
  readonly machine: FolderMachine;
  /** The machine's scratch project, once it has one, for "No folder". */
  readonly project: EnvironmentProject | null;
}

/** One folder to work in, with every machine that has it. */
export interface ProjectFolder {
  readonly key: string;
  readonly title: string;
  readonly locations: readonly FolderLocation[];
}

const words = (text: string) => text.normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean);
const isAvailable = ({ machine }: FolderLocation) => machine.unavailable === null;

/**
 * Every folder once, however many machines have it: "No folder", then pinned folders, then the
 * rest by name. Folders that no machine can run now come last.
 */
export function projectFolders(input: {
  readonly projects: readonly EnvironmentProject[];
  readonly machines: readonly FolderMachine[];
  /** Its copy comes first where several machines have the folder. */
  readonly preferredEnvironmentId: EnvironmentId | null;
}): readonly ProjectFolder[] {
  const { preferredEnvironmentId } = input;
  const preferred = ({ machine }: FolderLocation) =>
    Number(machine.environmentId === preferredEnvironmentId);
  const byMachine = (locations: readonly FolderLocation[]) =>
    [...locations].sort(
      (a, b) =>
        preferred(b) - preferred(a) ||
        a.machine.label.localeCompare(b.machine.label) ||
        a.key.localeCompare(b.key),
    );
  const machineById = new Map(input.machines.map((machine) => [machine.environmentId, machine]));
  const scratchByMachine = new Map<EnvironmentId, EnvironmentProject>();
  const projects = input.projects.filter((project) => {
    const machine = machineById.get(project.environmentId);
    if (!machine) return false;
    if (isScratchProject(project, machine.scratchWorkspaceRoot)) {
      scratchByMachine.set(project.environmentId, project);
      return false;
    }
    return project.archivedAt == null;
  });
  const scratch = byMachine(
    input.machines.flatMap((machine) => {
      const project = scratchByMachine.get(machine.environmentId) ?? null;
      return machine.scratchWorkspaceRoot === null && project === null
        ? []
        : [{ key: `${machine.environmentId}:`, machine, project }];
    }),
  );
  const folders = buildProjectGroups({
    projects,
    // Folders inside one repository stay apart: each is a different place to work.
    settings: {
      sidebarProjectGroupingMode: "repository_path",
      sidebarProjectGroupingOverrides: {},
    },
    preferredEnvironmentId,
  }).map((group) => ({
    key: group.key,
    // A grouped label is "owner/name", which would not sort or read like the folders beside it.
    title: group.members.every(({ project }) => project.title === group.representative.title)
      ? group.representative.title
      : group.label,
    pinned: group.pinned,
    locations: byMachine(
      group.members.map(({ project }) => ({
        key: `${project.environmentId}:${project.id}`,
        machine: machineById.get(project.environmentId)!,
        project,
      })),
    ),
  }));
  folders.sort(
    (a, b) =>
      Number(b.locations.some(isAvailable)) - Number(a.locations.some(isAvailable)) ||
      Number(b.pinned) - Number(a.pinned) ||
      a.title.localeCompare(b.title),
  );
  return scratch.length === 0
    ? folders
    : [{ key: NO_FOLDER_KEY, title: "No folder", locations: scratch }, ...folders];
}

/** A copy the user picked, and the folder they picked it for. */
export interface ChosenLocation {
  readonly folderKey: string;
  readonly key: string;
  readonly environmentId: EnvironmentId;
}

/**
 * The machine to use for a folder: the copy chosen for it, else the copy on the chosen machine,
 * else the first that can run it. A chosen copy that goes offline or away gives null, so work never
 * moves by itself.
 */
export function resolveFolderLocation(
  folder: ProjectFolder,
  chosen: ChosenLocation | null,
): FolderLocation | null {
  const exact = folder.locations.find(({ key }) => key === chosen?.key);
  if (exact) return isAvailable(exact) ? exact : null;
  if (chosen?.folderKey === folder.key) return null;
  const available = folder.locations.filter(isAvailable);
  return (
    available.find(({ machine }) => machine.environmentId === chosen?.environmentId) ??
    available[0] ??
    null
  );
}

export interface FolderMatch {
  readonly folder: ProjectFolder;
  /** The copy on the machine the search named, as in "builder mini". */
  readonly location: FolderLocation | null;
}

/** Folders with every searched word in their name, then those that also need a machine's name. */
export function searchProjectFolders(
  folders: readonly ProjectFolder[],
  query: string,
): readonly FolderMatch[] {
  const wanted = words(query);
  const named: FolderMatch[] = [];
  const onMachine: FolderMatch[] = [];
  for (const folder of folders) {
    const name = [folder.title, ...folder.locations.map(({ project }) => project?.title ?? "")]
      .join("\n")
      .normalize("NFC")
      .toLowerCase();
    const rest = wanted.filter((word) => !name.includes(word));
    if (rest.length === 0) {
      named.push({ folder, location: null });
      continue;
    }
    const matches = folder.locations.filter(({ machine }) => {
      const label = machine.label.normalize("NFC").toLowerCase();
      return rest.every((word) => label.includes(word));
    });
    const location = matches.find(isAvailable) ?? matches[0];
    if (location) onMachine.push({ folder, location });
  }
  return [...named, ...onMachine];
}
