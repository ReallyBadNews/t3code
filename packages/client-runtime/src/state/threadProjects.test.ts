import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  listProjects,
  PROJECT_LEAD_TAG,
  projectParentTag,
  threadProjects,
} from "./threadProjects.ts";

const now = "2026-12-30T12:00:00.000Z";

function thread(id: string, groupId: string | null, over: Record<string, unknown> = {}) {
  const { tags = [], ...rest } = over;
  return {
    id,
    environmentId: "e",
    title: id,
    createdAt: `2026-12-30T10:00:0${id.length % 10}.000Z`,
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    group: groupId === null ? null : { id: groupId, name: groupId },
    source: { tags },
    ...rest,
  } as unknown as EnvironmentThreadShell;
}
const outline = (threads: readonly EnvironmentThreadShell[]) => {
  const walk = (projects: ReturnType<typeof threadProjects>): unknown =>
    projects.map((project) => [
      project.group.id,
      project.lead.id,
      project.threads.map((entry) => entry.id),
      walk(project.children),
    ]);
  return walk(threadProjects(threads, { now }));
};

describe("threadProjects", () => {
  it("ignores ungrouped threads and ordinary groups", () => {
    expect(outline([thread("a", null), thread("b", "some-uuid")])).toEqual([]);
  });

  it("uses the tagged lead, and the oldest thread without one", () => {
    const lead = thread("newest", "project-1", { tags: [PROJECT_LEAD_TAG] });
    const child = thread("old", "project-1");
    expect(outline([child, lead])).toEqual([["project-1", "newest", ["old"], []]]);
    expect(outline([thread("newest", "project-1"), child])).toEqual([
      ["project-1", "old", ["newest"], []],
    ]);
  });

  it("nests under the parent, and falls back to the top level", () => {
    const parent = thread("p", "project-1", { tags: [PROJECT_LEAD_TAG] });
    const child = thread("c", "project-2", {
      tags: [PROJECT_LEAD_TAG, projectParentTag("project-1")],
    });
    expect(outline([child, parent])).toEqual([
      ["project-1", "p", [], [["project-2", "c", [], []]]],
    ]);
    expect(outline([child])).toEqual([["project-2", "c", [], []]]);
  });

  it("lists both projects of a cycle at the top level", () => {
    const a = thread("a", "project-1", { tags: [projectParentTag("project-2")] });
    const b = thread("b", "project-2", { tags: [projectParentTag("project-1")] });
    expect(outline([a, b])).toEqual([
      ["project-1", "a", [], []],
      ["project-2", "b", [], []],
    ]);
  });

  it("drops settled threads, and the project once all of them are", () => {
    const lead = thread("lead", "project-1", {
      tags: [PROJECT_LEAD_TAG],
      settledOverride: "settled",
    });
    const open = thread("open1", "project-1");
    const done = thread("done12", "project-1", { settledOverride: "settled" });
    expect(outline([lead, open, done])).toEqual([["project-1", "lead", ["open1"], []]]);
    expect(outline([lead, done])).toEqual([]);
  });
});

describe("listProjects", () => {
  const parent = thread("p", "project-1", { tags: [PROJECT_LEAD_TAG] });
  const older = thread("p-1", "project-1", { createdAt: "2026-12-30T11:01:00.000Z" });
  const newer = thread("p-2", "project-1", { createdAt: "2026-12-30T11:02:00.000Z" });
  const nested = thread("c", "project-2", {
    tags: [PROJECT_LEAD_TAG, projectParentTag("project-1")],
  });
  const all = [older, nested, newer, parent];
  const rows = (listed: readonly EnvironmentThreadShell[]) =>
    listProjects(threadProjects(all, { now }), listed).map((entry) => [
      entry.project.group.id,
      entry.depth,
      entry.parentId,
      entry.threads.map(({ id }) => id),
    ]);

  it("lists the lead first, then the newest thread, and nested projects after them", () => {
    expect(rows(all)).toEqual([
      ["project-1", 0, null, ["p", "p-2", "p-1"]],
      ["project-2", 1, "project-1", ["c"]],
    ]);
  });

  it("moves a nested project up when a filter hides its parent", () => {
    expect(rows([nested])).toEqual([["project-2", 0, null, ["c"]]]);
  });
});
