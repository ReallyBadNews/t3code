import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "./models.ts";
import {
  type FolderMachine,
  NO_FOLDER_KEY,
  projectFolders,
  resolveFolderLocation,
  searchProjectFolders,
} from "./projectFolders.ts";

const machine = (id: string, over: Partial<FolderMachine> = {}): FolderMachine => ({
  environmentId: id as EnvironmentId,
  label: `host-${id}`,
  scratchWorkspaceRoot: `/${id}/scratch`,
  unavailable: null,
  ...over,
});
const offline = (id: string) => machine(id, { scratchWorkspaceRoot: null, unavailable: "offline" });

function project(environmentId: string, title: string, over: Record<string, unknown> = {}) {
  const workspaceRoot = `/${environmentId}/${title}`;
  return {
    id: title,
    environmentId,
    title,
    workspaceRoot,
    repositoryIdentity: {
      canonicalKey: `github.com/acme/${title.toLowerCase()}`,
      name: title,
      rootPath: workspaceRoot,
    },
    archivedAt: null,
    pinnedAt: null,
    createdAt: "2026-12-30T10:00:00.000Z",
    updatedAt: "2026-12-30T10:00:00.000Z",
    ...over,
  } as unknown as EnvironmentProject;
}

const folders = (projects: readonly EnvironmentProject[], machines: readonly FolderMachine[]) =>
  projectFolders({ projects, machines, preferredEnvironmentId: "mini" as EnvironmentId });
const outline = (list: ReturnType<typeof folders>) =>
  list.map(({ title, locations }) => [title, locations.map((entry) => entry.machine.label)]);

const repoOnTwo = [project("m1", "Site-Builder"), project("mini", "Site-Builder")];

describe("projectFolders", () => {
  it("lists a repository once, with the preferred machine first", () => {
    expect(outline(folders(repoOnTwo, [machine("m1"), machine("mini")]))).toEqual([
      ["No folder", ["host-mini", "host-m1"]],
      ["Site-Builder", ["host-mini", "host-m1"]],
    ]);
  });

  it("keeps an offline machine's scratch project out of the folders", () => {
    const scratch = project("m2", "No project", { isScratch: true, repositoryIdentity: null });
    const list = folders(
      [scratch, project("m2", "a-scheduler"), ...repoOnTwo],
      [offline("m2"), machine("m1"), machine("mini")],
    );
    expect(outline(list)).toEqual([
      ["No folder", ["host-mini", "host-m1", "host-m2"]],
      ["Site-Builder", ["host-mini", "host-m1"]],
      ["a-scheduler", ["host-m2"]],
    ]);
  });
});

describe("resolveFolderLocation", () => {
  it("stays on the chosen machine, and never leaves a chosen copy that went offline", () => {
    const list = folders(repoOnTwo, [machine("m1"), machine("mini")]);
    const [none, repo] = [list[0]!, list[1]!];
    expect(resolveFolderLocation(repo, null)?.machine.label).toBe("host-mini");
    const chosen = resolveFolderLocation(none, {
      folderKey: "another",
      key: "gone",
      environmentId: "m1" as EnvironmentId,
    })!;
    expect(chosen.machine.label).toBe("host-m1");
    const onM1 = {
      folderKey: none.key,
      key: chosen.key,
      environmentId: chosen.machine.environmentId,
    };
    expect(resolveFolderLocation(repo, onM1)?.machine.label).toBe("host-m1");
    const later = folders(repoOnTwo, [offline("m1"), machine("mini")])[1]!;
    const copy = {
      folderKey: repo.key,
      key: "m1:Site-Builder",
      environmentId: "m1" as EnvironmentId,
    };
    expect(resolveFolderLocation(later, copy)).toBeNull();
    const removed = folders([repoOnTwo[1]!], [machine("m1"), machine("mini")])[1]!;
    expect(removed.key).toBe(repo.key);
    expect(resolveFolderLocation(removed, copy)).toBeNull();
  });
});

describe("searchProjectFolders", () => {
  const list = folders(
    [...repoOnTwo, project("m1", "mini-golf")],
    [machine("m1"), machine("mini")],
  );
  const search = (query: string) =>
    searchProjectFolders(list, query).map(({ folder, location }) => [
      folder.key === NO_FOLDER_KEY ? "none" : folder.title,
      location?.machine.label ?? null,
    ]);

  it("matches words in any order, and picks the machine the search names", () => {
    expect(search("Builder site")).toEqual([["Site-Builder", null]]);
    expect(search("builder m1")).toEqual([["Site-Builder", "host-m1"]]);
    expect(search("mini")).toEqual([
      ["mini-golf", null],
      ["none", "host-mini"],
      ["Site-Builder", "host-mini"],
    ]);
  });
});
