// oxlint-disable t3code/no-untranslated-copy -- This fork is English only, which keeps the catalogs free of rebase conflicts.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { MENTION_MARKER } from "@t3tools/client-runtime/state/mentions";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  newProjectGroupId,
  PROJECT_LEAD_TAG,
  projectLeadBrief,
  projectParentTag,
  type ThreadProject,
} from "@t3tools/client-runtime/state/thread-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { create } from "zustand";

import { DialogWindow } from "../components/DialogWindow";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { toastManager } from "../components/ui/toast";
import { useScratchProject } from "../hooks/useScratchProject";
import { newMessageId, newThreadId, randomUUID } from "../lib/utils";
import {
  readEnvironmentThreadGroupsEnabled,
  useProjects,
  useServerConfigs,
} from "../state/entities";
import { threadEnvironment } from "../state/threads";
import {
  readEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";

const folderKeyOf = (environmentId: EnvironmentId, folderId: string | null) =>
  `${environmentId}:${folderId ?? ""}`;
const LEAD_INSTANCE_ID = ProviderInstanceId.make("claudeAgent");
/** The lead mostly plans and routes, so it runs a strong model at low effort. */
const LEAD_MODEL: ModelSelection = {
  instanceId: LEAD_INSTANCE_ID,
  model: "claude-opus-5-6",
  options: [{ id: "effort", value: "low" }],
};

type Request = { readonly key: string; readonly parent: ThreadProject | null };
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

export function openNewProjectDialog(parent: ThreadProject | null = null) {
  useRequest.setState({ request: { key: randomUUID(), parent } });
}

export function NewProjectDialogHost() {
  const request = useRequest((state) => state.request);
  if (!request) return null;
  const close = () => useRequest.setState({ request: null });
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <NewProjectDialog parent={request.parent} close={close} />
    </DialogWindow>
  );
}

function NewProjectDialog({ parent, close }: { parent: ThreadProject | null; close: () => void }) {
  const id = useId();
  const navigate = useNavigate();
  const folders = useProjects().filter((project) => project.archivedAt == null);
  const serverConfigs = useServerConfigs();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const { scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, { reportFailure: false });
  const setAutoSettle = useOrchestrationCommand(threadEnvironment.setAutoSettle, {
    reportFailure: false,
  });
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [chosenFolderKey, setFolderKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A nested project reports to its parent's lead, so the parent's machine comes first.
  const firstEnvironmentId = parent?.lead.environmentId ?? primaryEnvironmentId;
  const machines = environments
    .map(({ environmentId, label }) => ({
      environmentId,
      label,
      folders: [
        ...(scratchWorkspaceRootFor(environmentId) === null
          ? []
          : [{ key: folderKeyOf(environmentId, null), title: "No folder" }]),
        ...folders
          .filter(
            (folder) =>
              folder.environmentId === environmentId &&
              folder.workspaceRoot !== scratchWorkspaceRootFor(environmentId),
          )
          .map((folder) => ({ key: folderKeyOf(environmentId, folder.id), title: folder.title }))
          .toSorted((a, b) => a.title.localeCompare(b.title)),
      ],
    }))
    .filter((machine) => machine.folders.length > 0)
    .toSorted(
      (a, b) =>
        Number(b.environmentId === firstEnvironmentId) -
          Number(a.environmentId === firstEnvironmentId) || a.label.localeCompare(b.label),
    );
  const folderItems = machines.flatMap((machine) =>
    machine.folders.map(({ key, title }) => ({
      value: key,
      label: machines.length > 1 ? `${title} · ${machine.label}` : title,
    })),
  );
  const folderKey = chosenFolderKey ?? folderItems[0]?.value ?? null;

  const leadModel = (environmentId: EnvironmentId): ModelSelection => {
    const offered = readEnvironmentProviders(environmentId)?.some(
      (provider) =>
        provider.instanceId === LEAD_INSTANCE_ID &&
        provider.enabled &&
        provider.models.some((model) => model.slug === LEAD_MODEL.model),
    );
    return offered
      ? LEAD_MODEL
      : (serverConfigs.get(environmentId)?.settings.defaultModelSelection ?? LEAD_MODEL);
  };

  const createProject = async () => {
    const machine = machines.find((entry) => entry.folders.some(({ key }) => key === folderKey));
    const folder =
      folders.find((entry) => folderKeyOf(entry.environmentId, entry.id) === folderKey) ??
      (machine && folderKey === folderKeyOf(machine.environmentId, null)
        ? await openScratchProject(machine.environmentId)
        : null);
    if (!folder) return "Choose a folder first.";
    const { environmentId } = folder;
    if (!readEnvironmentThreadGroupsEnabled(environmentId))
      return "Turn on Settings → Labs → Thread groups for this machine first.";
    const threadId = newThreadId();
    const modelSelection = leadModel(environmentId);
    const runtimeMode = serverConfigs.get(environmentId)?.settings.defaultRuntimeMode ?? "auto";
    const started = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: projectLeadBrief({
            name: name.trim(),
            goal,
            leadThreadId: threadId,
            mentionMarker: MENTION_MARKER,
            parent: parent && { name: parent.group.name, leadThreadId: parent.lead.id },
          }),
          attachments: [],
        },
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: folder.id,
            title: name.trim(),
            modelSelection,
            runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
            group: { id: newProjectGroupId(randomUUID()), name: name.trim() },
          },
        },
      },
    });
    if (started._tag === "Failure") {
      if (isAtomCommandInterrupted(started)) return "Creating the project was interrupted.";
      const cause = squashAtomCommandFailure(started);
      return cause instanceof Error ? cause.message : "Could not create the project.";
    }
    const setup = await Promise.all([
      setTag({ environmentId, input: { threadId, tag: PROJECT_LEAD_TAG, tagged: true } }),
      ...(parent
        ? [
            setTag({
              environmentId,
              input: { threadId, tag: projectParentTag(parent.group.id), tagged: true },
            }),
          ]
        : []),
      setAutoSettle({ environmentId, input: { threadId, enabled: false } }),
    ]);
    if (setup.some((result) => result._tag === "Failure")) {
      toastManager.add({
        type: "warning",
        title: "The project started, but some of its settings were not saved",
        description: parent
          ? `Use the project's menu to move it under ${parent.group.name}.`
          : "Its main thread may settle on its own after a week without activity.",
      });
    }
    close();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
    return null;
  };

  const submit = async () => {
    if (busy || name.trim() === "") return;
    setBusy(true);
    setError(null);
    const failure = await createProject().catch((cause: unknown) =>
      cause instanceof Error ? cause.message : "Could not create the project.",
    );
    if (failure !== null) {
      setError(failure);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {parent ? `New project in ${parent.group.name}` : "New project"}
            </DialogTitle>
            <DialogDescription>
              One main thread runs the project, starts other threads for the work, and notifies you
              when it needs you.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input
                id={`${id}-name`}
                autoFocus
                maxLength={80}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-goal`}>Goal and context</Label>
              <Textarea
                id={`${id}-goal`}
                rows={5}
                placeholder="What should it get done? Add links, rules and preferences."
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-folder`}>Folder</Label>
              <Select items={folderItems} value={folderKey} onValueChange={setFolderKey}>
                <SelectTrigger id={`${id}-folder`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {machines.map((machine) => (
                    <SelectGroup key={machine.environmentId}>
                      {machines.length > 1 ? (
                        <SelectGroupLabel>{machine.label}</SelectGroupLabel>
                      ) : null}
                      {machine.folders.map((folder) => (
                        <SelectItem key={folder.key} value={folder.key}>
                          {folder.title}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {error ? (
              <p role="alert" className="text-destructive-foreground text-sm">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || name.trim() === ""}>
              {busy ? "Creating…" : "Create project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
