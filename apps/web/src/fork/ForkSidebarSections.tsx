// oxlint-disable t3code/no-untranslated-copy -- This fork is English only, which keeps the catalogs free of rebase conflicts.
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { isMentionUnread, type Mention, mentionKey } from "@t3tools/client-runtime/state/mentions";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  flattenProjects,
  projectParentTag,
  projectParentTagOf,
  type ThreadProject,
  threadProjects,
} from "@t3tools/client-runtime/state/thread-projects";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  EllipsisIcon,
  FolderIcon,
  FolderPlusIcon,
  FolderTreeIcon,
  HistoryIcon,
  PencilIcon,
  PlusIcon,
  SquarePenIcon,
  UngroupIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { ThreadGroupIcon } from "../components/ProjectFavicon";
import { openThreadGroupDialog } from "../components/ThreadGroupDialog";
import { RelativeTimeLabel, TopStatusIcon } from "../components/sidebar/SidebarThreadRow";
import { Button } from "../components/ui/button";
import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarGroup } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useThreadActions } from "../hooks/useThreadActions";
import { openAssistantCitation } from "../lib/assistantCitationNavigation";
import { cn } from "../lib/utils";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { textDirection } from "../textDirection";
import { useMentionStore } from "./mentionStore";
import { openNewProjectDialog } from "./NewProjectDialog";

type Thread = EnvironmentThreadShell;

const HISTORY_LIMIT = 50;
const ExpandedById = Schema.Record(Schema.String, Schema.Boolean);
const NONE_EXPANDED: Readonly<Record<string, boolean>> = {};

const refOf = (thread: Thread) => scopeThreadRef(thread.environmentId, thread.id);
const keyOf = (thread: Thread) => scopedThreadKey(refOf(thread));

type RowStatus = "attention" | "working" | "done" | null;

function threadRowStatus(thread: Thread): RowStatus {
  switch (resolveThreadListRowStatus(thread)) {
    case "input":
    case "approval":
    case "action":
    case "request":
    case "limited":
    case "failed":
      return "attention";
    case "preparing":
    case "working":
    case "waiting":
      return "working";
    default:
      return hasUnseenCompletion(thread) ? "done" : null;
  }
}

function StatusIcons({ attention, status }: { attention: boolean; status: RowStatus }) {
  return (
    <span className="flex shrink-0 items-center gap-2">
      {attention ? (
        <span className="size-1.5 rounded-full bg-warning">
          <span className="sr-only">Needs you</span>
        </span>
      ) : null}
      {status === "working" ? (
        <>
          <TopStatusIcon icon="working" className="text-info-foreground" />
          <span className="sr-only">Working</span>
        </>
      ) : status === "done" ? (
        <>
          <TopStatusIcon icon="done" className="text-success-foreground" />
          <span className="sr-only">Done</span>
        </>
      ) : null}
    </span>
  );
}

function SectionHeader(props: {
  label: string;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center">
      <div className="min-w-0 flex-1">
        <CollapsibleSectionHeader expanded={props.expanded} onClick={props.onToggle}>
          {props.label}
        </CollapsibleSectionHeader>
      </div>
      {props.children}
    </div>
  );
}

const rowClassName = (active: boolean) =>
  cn(
    "group/fork-row relative flex w-full items-center rounded-md pe-1 text-sm",
    active
      ? "bg-sidebar-row-active text-sidebar-foreground"
      : "text-sidebar-foreground/80 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
  );
const ROW_BUTTON_CLASS_NAME =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function ForkSidebarSections(props: {
  threads: readonly Thread[];
  /** The sidebar's snooze clock. */
  now: string;
  routeThreadKey: string | null;
  onOpenThread: (ref: ScopedThreadRef) => unknown;
  onNewThread: (projectRef: ScopedProjectRef, group: ThreadGroup) => void;
}) {
  const { threads, routeThreadKey } = props;
  const [projectsOpen, setProjectsOpen] = useLocalStorage(
    "t3code:fork:projects-open",
    true,
    Schema.Boolean,
  );
  const [notificationsOpen, setNotificationsOpen] = useLocalStorage(
    "t3code:fork:notifications-open",
    true,
    Schema.Boolean,
  );
  const [showHistory, setShowHistory] = useLocalStorage(
    "t3code:fork:notifications-history",
    false,
    Schema.Boolean,
  );
  const [expandedById, setExpandedById] = useLocalStorage(
    "t3code:fork:expanded-projects",
    NONE_EXPANDED,
    ExpandedById,
  );
  const storedMentions = useMentionStore((state) => state.mentions);
  const dismissed = useMentionStore((state) => state.dismissed);
  const dismiss = useMentionStore((state) => state.dismiss);

  const projects = threadProjects(threads, { now: props.now });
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
  const shown = showHistory ? mentions.slice(0, HISTORY_LIMIT) : unread;
  const unreadByThread = new Map<string, Mention>();
  for (const { mention } of unread) {
    const key = scopedThreadKey(mention);
    if (!unreadByThread.has(key)) unreadByThread.set(key, mention);
  }

  const renderProject = (project: ThreadProject, depth: number): ReactNode => {
    const expanded = expandedById[project.group.id] ?? project.children.length > 0;
    return (
      <ProjectRows
        key={project.group.id}
        project={project}
        depth={depth}
        allProjects={projects}
        unreadByThread={unreadByThread}
        routeThreadKey={routeThreadKey}
        expanded={expanded}
        onToggle={() =>
          setExpandedById((current) => ({ ...current, [project.group.id]: !expanded }))
        }
        onOpenThread={props.onOpenThread}
        onNewThread={props.onNewThread}
      >
        {project.children.map((child) => renderProject(child, depth + 1))}
      </ProjectRows>
    );
  };

  return (
    <SidebarGroup className="shrink-0">
      <section aria-label="Projects">
        <SectionHeader
          label="Projects"
          expanded={projectsOpen}
          onToggle={() => setProjectsOpen((open) => !open)}
        >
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
        {!projectsOpen ? null : projects.length === 0 ? (
          <p className="px-2 pb-2 text-xs text-sidebar-muted-foreground">
            Start one to have a main thread run the work for you.
          </p>
        ) : (
          <ul className="flex flex-col gap-px">
            {projects.map((project) => renderProject(project, 0))}
          </ul>
        )}
      </section>
      <section aria-label="Notifications">
        <SectionHeader
          label={unread.length > 0 ? `Notifications (${unread.length})` : "Notifications"}
          expanded={notificationsOpen}
          onToggle={() => setNotificationsOpen((open) => !open)}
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
                onClick={() => {
                  setShowHistory((value) => !value);
                  setNotificationsOpen(true);
                }}
              />
            }
          >
            <HistoryIcon />
          </SharedTooltipTrigger>
        </SectionHeader>
        {!notificationsOpen ? null : shown.length === 0 ? (
          <p className="px-2 pb-2 text-xs text-sidebar-muted-foreground">
            {showHistory ? "No notifications yet" : "You're all caught up"}
          </p>
        ) : (
          <ul className="flex flex-col gap-px">
            {shown.map((entry) => (
              <NotificationRow
                key={mentionKey(entry.mention)}
                mention={entry.mention}
                source={entry.thread.group?.name ?? entry.thread.title}
                unread={entry.unread}
                onDismiss={() => dismiss([mentionKey(entry.mention)])}
              />
            ))}
          </ul>
        )}
      </section>
    </SidebarGroup>
  );
}

function projectSubtitle(
  members: readonly Thread[],
  unreadByThread: ReadonlyMap<string, Mention>,
): string | null {
  const mention = members
    .flatMap((thread) => unreadByThread.get(keyOf(thread)) ?? [])
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (mention) return mention.headline;
  const waiting = members.find((thread) => threadRowStatus(thread) === "attention");
  if (waiting) return `Needs you: ${waiting.title}`;
  const working = members.filter((thread) => threadRowStatus(thread) === "working").length;
  if (working === 0) return null;
  return working === 1 ? "1 thread working" : `${working} threads working`;
}

function ProjectRows(props: {
  project: ThreadProject;
  depth: number;
  allProjects: readonly ThreadProject[];
  unreadByThread: ReadonlyMap<string, Mention>;
  routeThreadKey: string | null;
  expanded: boolean;
  onToggle: () => void;
  onOpenThread: (ref: ScopedThreadRef) => unknown;
  onNewThread: (projectRef: ScopedProjectRef, group: ThreadGroup) => void;
  children: ReactNode;
}) {
  const { project, depth, unreadByThread, routeThreadKey, expanded } = props;
  const { group, lead, threads } = project;
  const members = [lead, ...threads];
  const statuses = members.map(threadRowStatus);
  const attention =
    statuses.includes("attention") || members.some((thread) => unreadByThread.has(keyOf(thread)));
  // A finished thread reports to the lead, so only the lead's own unseen reply shows as done.
  const status = statuses.includes("working") ? "working" : statuses[0] === "done" ? "done" : null;
  const subtitle = projectSubtitle(members, unreadByThread);
  const expandable = threads.length > 0 || project.children.length > 0;
  const inset = { paddingInlineStart: `${0.5 + depth}rem` };
  return (
    <li>
      <div className={rowClassName(keyOf(lead) === routeThreadKey)}>
        <button
          type="button"
          className={ROW_BUTTON_CLASS_NAME}
          style={inset}
          aria-current={keyOf(lead) === routeThreadKey ? "page" : undefined}
          onClick={() => void props.onOpenThread(refOf(lead))}
        >
          {group.icon ? (
            <ThreadGroupIcon icon={group.icon} className="size-4 shrink-0" />
          ) : (
            <FolderIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium" dir={textDirection(group.name)}>
              {group.name}
            </span>
            {subtitle ? (
              <span
                className="truncate text-xs text-sidebar-muted-foreground"
                dir={textDirection(subtitle)}
              >
                {subtitle}
              </span>
            ) : null}
          </span>
          <StatusIcons attention={attention} status={status} />
        </button>
        <ProjectMenu {...props} members={members} />
        {expandable ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={expanded ? `Collapse ${group.name}` : `Expand ${group.name}`}
            aria-expanded={expanded}
            onClick={props.onToggle}
          >
            <ChevronDownIcon className={cn(!expanded && "-rotate-90")} />
          </Button>
        ) : null}
      </div>
      {expandable && expanded ? (
        <ul className="flex flex-col gap-px pt-px">
          {props.children}
          {threads.map((thread) => (
            <ProjectThreadRow
              key={keyOf(thread)}
              thread={thread}
              depth={depth + 1}
              active={keyOf(thread) === routeThreadKey}
              unread={unreadByThread.has(keyOf(thread))}
              onOpen={() => void props.onOpenThread(refOf(thread))}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function useSettleThreads() {
  const { settleThread } = useThreadActions();
  return async (threads: readonly Thread[]) => {
    const results = await Promise.all(threads.map((thread) => settleThread(refOf(thread))));
    const failed = results.filter((result) => result._tag === "Failure").length;
    if (failed > 0) {
      toastManager.add({
        type: "error",
        title: failed === 1 ? "1 thread was not settled" : `${failed} threads were not settled`,
        description: "Threads that are still working can't be settled. Stop them first.",
      });
    }
  };
}

function ProjectThreadRow(props: {
  thread: Thread;
  depth: number;
  active: boolean;
  unread: boolean;
  onOpen: () => void;
}) {
  const { thread } = props;
  const settle = useSettleThreads();
  const status = threadRowStatus(thread);
  return (
    <li className={rowClassName(props.active)}>
      <button
        type="button"
        className={ROW_BUTTON_CLASS_NAME}
        style={{ paddingInlineStart: `${0.5 + props.depth}rem` }}
        aria-current={props.active ? "page" : undefined}
        onClick={props.onOpen}
      >
        <span className="min-w-0 flex-1 truncate" dir={textDirection(thread.title)}>
          {thread.title}
        </span>
        <StatusIcons attention={props.unread || status === "attention"} status={status} />
      </button>
      <HoverAction>
        <SharedTooltipTrigger
          label="Settle"
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Settle ${thread.title}`}
              onClick={() => void settle([thread])}
            />
          }
        >
          <CircleCheckIcon />
        </SharedTooltipTrigger>
      </HoverAction>
    </li>
  );
}

/** Takes no room until the row is hovered or holds focus. Touch screens always show it. */
function HoverAction({ open = false, children }: { open?: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        "flex w-0 shrink-0 items-center overflow-hidden opacity-0 group-hover/fork-row:w-auto group-hover/fork-row:opacity-100 has-[:focus-visible]:w-auto has-[:focus-visible]:opacity-100 any-pointer-coarse:w-auto any-pointer-coarse:opacity-100",
        open && "w-auto opacity-100",
      )}
    >
      {children}
    </span>
  );
}

function ProjectMenu(props: {
  project: ThreadProject;
  allProjects: readonly ThreadProject[];
  members: readonly Thread[];
  onNewThread: (projectRef: ScopedProjectRef, group: ThreadGroup) => void;
}) {
  const { project, members } = props;
  const { group, lead } = project;
  const [open, setOpen] = useState(false);
  const settle = useSettleThreads();
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, "Move project");
  const within = new Set(flattenProjects([project]).map((entry) => entry.group.id));
  const destinations = flattenProjects(props.allProjects).filter(
    (entry) => !within.has(entry.group.id) && entry.group.id !== project.parentId,
  );
  const moveTo = async (parentId: string | null) => {
    const target = { environmentId: lead.environmentId };
    const previous = projectParentTagOf(lead);
    // Add the new parent first: if the second step fails the project still has one.
    if (parentId !== null)
      await setTag({
        ...target,
        input: { threadId: lead.id, tag: projectParentTag(parentId), tagged: true },
      });
    if (previous !== undefined)
      await setTag({ ...target, input: { threadId: lead.id, tag: previous, tagged: false } });
  };
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <HoverAction open={open}>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Project actions for ${group.name}`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
      </HoverAction>
      <MenuPopup align="end">
        <MenuItem
          onClick={() =>
            props.onNewThread(scopeProjectRef(lead.environmentId, lead.projectId), group)
          }
        >
          <SquarePenIcon />
          New thread in project
        </MenuItem>
        <MenuItem onClick={() => openNewProjectDialog(project)}>
          <FolderPlusIcon />
          New project inside
        </MenuItem>
        {destinations.length > 0 || project.parentId !== null ? (
          <MenuSub>
            <MenuSubTrigger>
              <FolderTreeIcon />
              Move to
            </MenuSubTrigger>
            <MenuSubPopup>
              {project.parentId !== null ? (
                <MenuItem onClick={() => void moveTo(null)}>Top level</MenuItem>
              ) : null}
              {destinations.map((entry) => (
                <MenuItem key={entry.group.id} onClick={() => void moveTo(entry.group.id)}>
                  {entry.group.name}
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        <MenuSeparator />
        <MenuItem
          onClick={() => openThreadGroupDialog({ kind: "rename", group, threads: members })}
        >
          <PencilIcon />
          Edit name and icon
        </MenuItem>
        <MenuItem onClick={() => void settle(members)}>
          <CircleCheckIcon />
          Settle project
        </MenuItem>
        <MenuItem
          onClick={() => openThreadGroupDialog({ kind: "dissolve", group, threads: members })}
        >
          <UngroupIcon />
          Turn back into threads
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function NotificationRow(props: {
  mention: Mention;
  source: string;
  unread: boolean;
  onDismiss: () => void;
}) {
  const { mention, unread } = props;
  const navigate = useNavigate();
  const open = () => {
    props.onDismiss();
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
        prefix: "",
        suffix: "",
      },
      null,
    );
  };
  return (
    <li className={rowClassName(false)}>
      <button type="button" className={cn(ROW_BUTTON_CLASS_NAME, "ps-2")} onClick={open}>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn("line-clamp-2", unread && "font-medium text-sidebar-foreground")}
            dir={textDirection(mention.headline)}
          >
            {mention.headline}
          </span>
          <span className="flex min-w-0 text-xs text-sidebar-muted-foreground">
            <bdi className="truncate">{props.source}</bdi>
            <span className="shrink-0 whitespace-pre">
              {" · "}
              <RelativeTimeLabel timestamp={mention.createdAt} />
            </span>
          </span>
        </span>
      </button>
      {unread ? (
        <HoverAction>
          <SharedTooltipTrigger
            label="Mark as read"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`Mark as read: ${mention.headline}`}
                onClick={props.onDismiss}
              />
            }
          >
            <CheckIcon />
          </SharedTooltipTrigger>
        </HoverAction>
      ) : null}
    </li>
  );
}
