// oxlint-disable t3code/no-untranslated-copy -- This fork is English only, which keeps the catalogs free of rebase conflicts.
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  isMentionUnread,
  type Mention,
  MENTION_MARKER,
  mentionKey,
} from "@t3tools/client-runtime/state/mentions";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type ListedProject,
  projectParentTag,
  projectParentTagOf,
} from "@t3tools/client-runtime/state/thread-projects";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  CheckCheckIcon,
  CheckIcon,
  FolderPlusIcon,
  FolderTreeIcon,
  HistoryIcon,
  PlusIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { ProjectFavicon } from "../components/ProjectFavicon";
import type { SidebarListItem } from "../components/Sidebar.logic";
import type { Outline } from "../components/sidebar/SidebarThreadGroup";
import { RelativeTimeLabel } from "../components/sidebar/SidebarThreadRow";
import { Button } from "../components/ui/button";
import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { MenuItem, MenuSub, MenuSubPopup, MenuSubTrigger } from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useSidebarMobile } from "../components/ui/sidebar";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { openAssistantCitation } from "../lib/assistantCitationNavigation";
import { cn } from "../lib/utils";
import { useProject } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { textDirection } from "../textDirection";
import { useMentionStore } from "./mentionStore";
import { openNewProjectDialog } from "./NewProjectDialog";

type Thread = EnvironmentThreadShell;

const HISTORY_LIMIT = 50;
const PROJECTS_ROW = "shelf:projects";

const keyOf = (thread: Thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * The rows of Projects, in the shape of the sidebar's other rows. They stay out of the sidebar's
 * own list, so nothing can be dragged onto them.
 */
export function projectListItems(input: {
  readonly projects: readonly ListedProject[];
  /** By thread key. Holds no project while Projects is closed. */
  readonly outlines: ReadonlyMap<string, Outline>;
  /** The keys of the threads the sidebar shows. */
  readonly threadKeys: readonly string[];
}): SidebarListItem[] {
  const shown = new Set(input.threadKeys);
  const collapsed = new Set<string>();
  return input.projects.flatMap(({ project, threads, parentId }): SidebarListItem[] => {
    const group = project.group.id;
    const outline = input.outlines.get(keyOf(threads[0]!));
    const inCollapsed = parentId !== null && collapsed.has(parentId);
    if (inCollapsed || outline?.collapsed) collapsed.add(group);
    return [
      ...(outline && !inCollapsed
        ? [{ kind: "group" as const, key: outline.id, section: "active" as const, group }]
        : []),
      ...threads.flatMap((thread) => {
        const key = keyOf(thread);
        return shown.has(key)
          ? [{ kind: "thread" as const, key, section: "active" as const, group }]
          : [];
      }),
    ];
  });
}

function projectsInside(projects: readonly ListedProject[], { project, depth }: ListedProject) {
  const start = projects.findIndex((entry) => entry.project.group.id === project.group.id) + 1;
  const end = projects.findIndex((entry, index) => index >= start && entry.depth <= depth);
  return projects.slice(start, end === -1 ? undefined : end);
}

/** A closed project also stands for the projects inside it, so its status and count cover them. */
export function projectHeading(
  outline: Outline,
  listed: ListedProject,
  projects: readonly ListedProject[],
  routeThreadKey: string | null,
): Outline {
  if (!outline.collapsed) return outline;
  const inside = projectsInside(projects, listed).flatMap(({ threads }) => threads);
  return {
    ...outline,
    members: [...outline.members, ...inside],
    active: outline.active || inside.some((thread) => keyOf(thread) === routeThreadKey),
  };
}

/** The heading row a project's heading moves focus to with the left arrow key. */
export const projectNavigationParent = ({ parentId }: ListedProject) =>
  parentId === null ? PROJECTS_ROW : `group:active:${parentId}`;

function SectionHeader(props: {
  label: string;
  row: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="mx-0.5 flex h-8 items-center">
      <div className="min-w-0 flex-1">
        <CollapsibleSectionHeader
          data-sidebar-row={props.row}
          expanded={props.expanded}
          onClick={props.onToggle}
          accessory={
            props.count > 0 ? (
              <span className="font-normal tabular-nums">{props.count}</span>
            ) : undefined
          }
        >
          {props.label}
        </CollapsibleSectionHeader>
      </div>
      {props.children}
    </div>
  );
}

export function ProjectsHeader(props: { count: number; expanded: boolean; onToggle: () => void }) {
  return (
    <li className="list-none">
      <SectionHeader label="Projects" row={PROJECTS_ROW} {...props}>
        <SharedTooltipTrigger
          label="New project"
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="New project"
              onClick={() => openNewProjectDialog()}
            />
          }
        >
          <PlusIcon />
        </SharedTooltipTrigger>
      </SectionHeader>
      {props.expanded && props.count === 0 ? (
        <p className="px-2.5 pb-2 text-xs text-sidebar-muted-foreground">
          Start one to have a main thread run the work for you.
        </p>
      ) : null}
    </li>
  );
}

/** What a project's menu has besides the items of every thread group. */
export function ProjectMenuItems(props: {
  listed: ListedProject;
  projects: readonly ListedProject[];
}) {
  const { project, parentId } = props.listed;
  const { lead } = project;
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, "Move project");
  const within = new Set(
    [props.listed, ...projectsInside(props.projects, props.listed)].map(
      (entry) => entry.project.group.id,
    ),
  );
  const destinations = props.projects
    .map((entry) => entry.project.group)
    .filter((group) => !within.has(group.id) && group.id !== parentId);
  const moveTo = async (parentId: string | null) => {
    const tagLead = async (tag: string, tagged: boolean) => {
      const result = await setTag({
        environmentId: lead.environmentId,
        input: { threadId: lead.id, tag, tagged },
      });
      return result._tag === "Success";
    };
    const previous = projectParentTagOf(lead);
    const next = parentId === null ? undefined : projectParentTag(parentId);
    // Two steps, so a failed one leaves the project where it was.
    if (next !== undefined && !(await tagLead(next, true))) return;
    if (previous === undefined || (await tagLead(previous, false))) return;
    if (next !== undefined) await tagLead(next, false);
  };
  return (
    <>
      <MenuItem onClick={() => openNewProjectDialog(project)}>
        <FolderPlusIcon />
        New project inside
      </MenuItem>
      {destinations.length > 0 || parentId !== null ? (
        <MenuSub>
          <MenuSubTrigger>
            <FolderTreeIcon />
            Move to
          </MenuSubTrigger>
          <MenuSubPopup>
            {parentId !== null ? (
              <MenuItem onClick={() => void moveTo(null)}>Top level</MenuItem>
            ) : null}
            {destinations.map((group) => (
              <MenuItem key={group.id} onClick={() => void moveTo(group.id)}>
                <bdi>{group.name}</bdi>
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
      ) : null}
    </>
  );
}

/** Held by the sidebar, so its list knows when the section changes height. */
export function useSidebarNotifications(threads: readonly Thread[]) {
  const [open, setOpen] = useLocalStorage("t3code:fork:notifications-open", true, Schema.Boolean);
  const [showHistory, setShowHistory] = useLocalStorage(
    "t3code:fork:notifications-history",
    false,
    Schema.Boolean,
  );
  const storedMentions = useMentionStore((state) => state.mentions);
  const dismissed = useMentionStore((state) => state.dismissed);
  const threadByKey = new Map(threads.map((thread) => [keyOf(thread), thread]));
  const dismissedKeys = new Set(dismissed);
  // A mention leaves with its thread, and returns if the thread leaves the archive.
  const mentions = storedMentions.flatMap((mention) => {
    const thread = threadByKey.get(scopedThreadKey(mention));
    if (!thread || thread.archivedAt !== null) return [];
    const unread =
      !dismissedKeys.has(mentionKey(mention)) && isMentionUnread(mention, thread.lastVisitedAt);
    return [{ mention, thread, unread }];
  });
  const unread = mentions.filter((entry) => entry.unread);
  const shown = !open ? [] : showHistory ? mentions.slice(0, HISTORY_LIMIT) : unread;
  return {
    open,
    toggleOpen: () => setOpen((value) => !value),
    showHistory,
    toggleHistory: () => {
      setShowHistory((value) => !value);
      setOpen(true);
    },
    unread,
    shown,
    layoutKey: `${open}:${shown.map(({ mention }) => mentionKey(mention)).join(",")}`,
  };
}

export function NotificationsSection(props: ReturnType<typeof useSidebarNotifications>) {
  const { open, showHistory, unread, shown } = props;
  const dismiss = useMentionStore((state) => state.dismiss);
  return (
    <li className="list-none pb-2">
      <SectionHeader
        label="Notifications"
        row="shelf:notifications"
        count={unread.length}
        expanded={open}
        onToggle={props.toggleOpen}
      >
        {unread.length > 1 ? (
          <SharedTooltipTrigger
            label="Mark all as read"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Mark all notifications as read"
                onClick={() => dismiss(unread.map(({ mention }) => mentionKey(mention)))}
              />
            }
          >
            <CheckCheckIcon />
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={showHistory ? "Show unread only" : "Show read notifications"}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Show read notifications"
              aria-pressed={showHistory}
              data-pressed={showHistory ? "" : undefined}
              onClick={props.toggleHistory}
            />
          }
        >
          <HistoryIcon />
        </SharedTooltipTrigger>
      </SectionHeader>
      {!open ? null : shown.length === 0 ? (
        <p className="px-2.5 text-xs text-sidebar-muted-foreground">
          {showHistory ? "No notifications yet" : "You're all caught up"}
        </p>
      ) : (
        <ul className="flex flex-col gap-px">
          {shown.map((entry) => (
            <NotificationRow
              key={mentionKey(entry.mention)}
              mention={entry.mention}
              thread={entry.thread}
              unread={entry.unread}
              onDismiss={() => dismiss([mentionKey(entry.mention)])}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function NotificationRow(props: {
  mention: Mention;
  thread: Thread;
  unread: boolean;
  onDismiss: () => void;
}) {
  const { mention, unread } = props;
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const open = () => {
    props.onDismiss();
    if (isMobile) setOpenMobile(false);
    openAssistantCitation(
      navigate,
      {
        version: 1,
        environmentId: mention.environmentId,
        threadId: mention.threadId,
        messageId: mention.messageId,
        text: mention.headline,
        start: 0,
        end: mention.headline.length,
        // Tells the headline from the same words later in the reply.
        prefix: `${MENTION_MARKER} `,
        suffix: "",
      },
      null,
    );
  };
  const project = useProject(scopeProjectRef(props.thread.environmentId, props.thread.projectId));
  const id = `notification:${mentionKey(mention)}`;
  return (
    <li className="group/sidebar-row relative list-none">
      {/* Drawn like a search result: the thread's icon, then two lines. */}
      <button
        type="button"
        data-sidebar-row={id}
        data-sidebar-parent="shelf:notifications"
        className={cn(
          "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          unread
            ? "text-sidebar-foreground any-pointer-coarse:pe-9"
            : "text-sidebar-muted-foreground/75",
        )}
        onClick={open}
      >
        {project ? <ProjectFavicon project={project} className="size-4 shrink-0" /> : null}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="line-clamp-2" dir={textDirection(mention.headline)}>
            {mention.headline}
          </span>
          <span className="flex min-w-0 text-xs text-secondary-label">
            <bdi className="truncate">{props.thread.group?.name ?? props.thread.title}</bdi>
            <span className="shrink-0 whitespace-pre">
              {" · "}
              <RelativeTimeLabel timestamp={mention.createdAt} />
            </span>
          </span>
        </span>
      </button>
      {unread ? (
        <span className="absolute inset-y-0 right-1 flex items-center rounded-md bg-sidebar opacity-0 group-any-hover/sidebar-row:bg-sidebar-row-hover group-any-hover/sidebar-row:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            label="Mark as read"
            render={
              <Button
                data-sidebar-action-for={id}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`Mark as read: ${mention.headline}`}
                onClick={props.onDismiss}
              />
            }
          >
            <CheckIcon />
          </SharedTooltipTrigger>
        </span>
      ) : null}
    </li>
  );
}
