// oxlint-disable t3code/no-untranslated-copy -- This fork is English only, which keeps the catalogs free of rebase conflicts.
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

import type { EnvironmentThreadShell } from "./models.ts";
import { threadGroups } from "./threadGroups.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

/**
 * A project is a thread group whose id has this prefix. Threads an agent launches join its
 * group on the server, so a project fills up without help from the client.
 */
const PROJECT_GROUP_PREFIX = "project-";
/** Marks the thread that runs the project. */
export const PROJECT_LEAD_TAG = "project:lead";
const PROJECT_PARENT_TAG_PREFIX = "project:parent:";

export const newProjectGroupId = (uuid: string) => `${PROJECT_GROUP_PREFIX}${uuid}`;
export const projectParentTag = (parentId: string) => `${PROJECT_PARENT_TAG_PREFIX}${parentId}`;

type Thread = EnvironmentThreadShell;

export const isProjectThread = (thread: { readonly group?: ThreadGroup | null | undefined }) =>
  thread.group?.id.startsWith(PROJECT_GROUP_PREFIX) === true;

export interface ThreadProject {
  readonly group: ThreadGroup;
  readonly lead: Thread;
  /** Unsettled, unsnoozed threads besides the lead, newest first. */
  readonly threads: readonly Thread[];
  readonly parentId: string | null;
  readonly children: readonly ThreadProject[];
}

const threadTags = (thread: Thread) => thread.source.tags ?? [];

export function projectParentTagOf(lead: Thread): string | undefined {
  return threadTags(lead).find((tag) => tag.startsWith(PROJECT_PARENT_TAG_PREFIX));
}

type MutableProject = Omit<ThreadProject, "children"> & { readonly children: ThreadProject[] };

/**
 * The projects with open work, as a tree sorted by name. A project whose threads are all settled
 * or snoozed is left to those shelves and returns when one reopens. A parent that is not listed,
 * or a cycle, puts the project at the top level.
 */
export function threadProjects(
  threads: readonly Thread[],
  options: { readonly now: string },
): readonly ThreadProject[] {
  const members = new Map<string, Thread[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null || !thread.group || !isProjectThread(thread)) continue;
    const list = members.get(thread.group.id);
    if (list) list.push(thread);
    else members.set(thread.group.id, [thread]);
  }
  const projects = new Map<string, MutableProject>();
  for (const [id, list] of members) {
    const open = list.filter(
      (thread) => thread.settledOverride !== "settled" && !effectiveSnoozed(thread, options),
    );
    if (open.length === 0) continue;
    const byAge = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // Without its tagged lead, the oldest thread stands in, so the project stays reachable.
    const lead = byAge.find((thread) => threadTags(thread).includes(PROJECT_LEAD_TAG)) ?? byAge[0]!;
    const icon = list.find((thread) => thread.group?.icon)?.group?.icon;
    projects.set(id, {
      group: icon ? { ...lead.group!, icon } : lead.group!,
      lead,
      threads: open
        .filter((thread) => thread !== lead)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      parentId: projectParentTagOf(lead)?.slice(PROJECT_PARENT_TAG_PREFIX.length) ?? null,
      children: [],
    });
  }
  const inCycle = (id: string) => {
    const seen = new Set<string>();
    let current: string | null = id;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      current = projects.get(current)?.parentId ?? null;
    }
    return current !== null;
  };
  const roots: ThreadProject[] = [];
  const sorted = [...projects.values()].sort((a, b) => a.group.name.localeCompare(b.group.name));
  for (const project of sorted) {
    const parent = project.parentId === null ? undefined : projects.get(project.parentId);
    if (parent && !inCycle(project.group.id)) parent.children.push(project);
    else roots.push(project);
  }
  return roots;
}

/** A project as the list draws it. */
export interface ListedProject {
  readonly project: ThreadProject;
  /** The project's listed threads, with the lead first. */
  readonly threads: readonly Thread[];
  /** 0 at the top level. */
  readonly depth: number;
  /** The listed project this one sits in. */
  readonly parentId: string | null;
}

/**
 * The projects with a thread in `listed`, each before the ones inside it. A project with no
 * listed thread is left out, and the ones inside it move up a level.
 */
export function listProjects(
  projects: readonly ThreadProject[],
  listed: readonly Thread[],
): readonly ListedProject[] {
  const threadsByGroup = threadGroups(listed);
  const list = (
    siblings: readonly ThreadProject[],
    depth: number,
    parentId: string | null,
  ): ListedProject[] =>
    siblings.flatMap((project) => {
      const { id } = project.group;
      const threads = threadsByGroup.get(id);
      if (!threads) return list(project.children, depth, parentId);
      const isLead = (thread: Thread) =>
        thread.id === project.lead.id && thread.environmentId === project.lead.environmentId;
      const sorted = [...threads].sort(
        (a, b) => Number(isLead(b)) - Number(isLead(a)) || b.createdAt.localeCompare(a.createdAt),
      );
      return [
        { project, threads: sorted, depth, parentId },
        ...list(project.children, depth + 1, id),
      ];
    });
  return list(projects, 0, null);
}

export function projectLeadBrief(input: {
  readonly name: string;
  readonly goal: string;
  readonly leadThreadId: string;
  readonly mentionMarker: string;
  readonly parent: { readonly name: string; readonly leadThreadId: string } | null;
}): string {
  const { name, goal, leadThreadId, mentionMarker, parent } = input;
  return `You run the project "${name}". This thread is its home for as long as the project lasts.

## Goal and context

${goal.trim() || "Not written yet. Ask me what this project is for."}

## How you work

- Plan, hand out work, and keep track of it. Keep long work out of this thread.
- Start one thread for each piece of work with \`t3_thread_launch\`. This is my standing request for those threads, so you don't need to ask first. Use a worktree when it changes code. They join this project on their own.
- End each thread's prompt with: "When you finish or get stuck, use \`t3_thread_send\` to report to thread ${leadThreadId}: the outcome, links, and open questions."
- When a report comes in, check it, decide what happens next, and settle the thread with \`t3_thread_organize\` once its work is done.
- Ask me before anything that other people will see or that can't be undone, such as sending a message, merging, deploying or paying.${
    parent === null
      ? ""
      : `\n- This project is part of "${parent.name}", run from thread ${parent.leadThreadId}. Introduce yourself there once with \`t3_thread_send\`, giving this thread's id. After that, send only results and decisions that affect it.`
  }

## How you reach me

I don't read every thread. To notify me, start a line of your final reply with \`${mentionMarker}\` and a headline of up to 80 characters that makes sense on its own. Put the details below it. Example:

> ${mentionMarker} OK to reply to the support ticket?

Use it when you need a decision, a result is ready, or something broke. Don't use it for progress updates. Use it at most once per reply.

Reply now with a short plan and your first questions, if you have any.`;
}
