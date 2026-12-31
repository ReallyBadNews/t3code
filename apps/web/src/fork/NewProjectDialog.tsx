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
import {
  type ChosenLocation,
  type FolderLocation,
  NO_FOLDER_KEY,
  type ProjectFolder,
  projectFolders,
  resolveFolderLocation,
} from "@t3tools/client-runtime/state/project-folders";
import { formatSelectedEffort } from "@t3tools/client-runtime/state/thread-execution";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useId, useState } from "react";
import { create } from "zustand";

import { runtimeModeConfig } from "../components/chat/runtimeModeConfig";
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
import { Textarea } from "../components/ui/textarea";
import { toastManager } from "../components/ui/toast";
import { useScratchProject } from "../hooks/useScratchProject";
import { cn, newMessageId, newThreadId, randomUUID } from "../lib/utils";
import { useProjects, useServerConfigs } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { FolderPicker, MachinePicker, shortPath } from "./ProjectFolderPicker";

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
  const m = useMessages();
  const projects = useProjects();
  const providers = useEnvironmentProvidersIgnoringCheckedAt();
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
  const [chosenLocation, setLocation] = useState<ChosenLocation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const machines = environments.map(({ environmentId, label, connection }) => ({
    environmentId,
    label,
    scratchWorkspaceRoot: scratchWorkspaceRootFor(environmentId),
    unavailable:
      connection.phase !== "connected"
        ? "offline"
        : serverConfigs.get(environmentId)?.settings.threadGroupsEnabled === true
          ? null
          : "turn on Settings → Labs → Thread groups",
  }));
  const folders = projectFolders({
    projects,
    machines,
    preferredEnvironmentId: parent?.lead.environmentId ?? primaryEnvironmentId,
  });
  // A nested project starts where its parent's lead works.
  const isParentLocation = ({ machine, project }: FolderLocation) =>
    machine.environmentId === parent?.lead.environmentId && project?.id === parent.lead.projectId;
  const parentFolder = folders.find((entry) => entry.locations.some(isParentLocation));
  const folder =
    chosenFolderKey === null
      ? (parentFolder ?? folders[0] ?? null)
      : (folders.find(({ key }) => key === chosenFolderKey) ?? null);
  const parentLocation = parentFolder?.locations.find(isParentLocation);
  const location =
    folder &&
    resolveFolderLocation(
      folder,
      chosenLocation ??
        (parentLocation && {
          folderKey: parentFolder!.key,
          key: parentLocation.key,
          environmentId: parentLocation.machine.environmentId,
        }) ??
        null,
    );
  const chooseLocation = (chosen: ProjectFolder, { key, machine }: FolderLocation) => {
    setFolderKey(chosen.key);
    setLocation({ folderKey: chosen.key, key, environmentId: machine.environmentId });
  };
  // One machine can have two copies of a folder.
  const showMachinePicker = machines.length > 1 || (folder?.locations.length ?? 0) > 1;

  const leadModel = (environmentId: EnvironmentId): ModelSelection => {
    const offered = providers
      .get(environmentId)
      ?.some(
        (provider) =>
          provider.instanceId === LEAD_INSTANCE_ID &&
          provider.enabled &&
          provider.models.some((model) => model.slug === LEAD_MODEL.model),
      );
    return offered
      ? LEAD_MODEL
      : (serverConfigs.get(environmentId)?.settings.defaultModelSelection ?? LEAD_MODEL);
  };

  const runtimeModeOn = (environmentId: EnvironmentId) =>
    serverConfigs.get(environmentId)?.settings.defaultRuntimeMode ?? "auto";
  const describeLead = (environmentId: EnvironmentId) => {
    const selection = leadModel(environmentId);
    const model = providers
      .get(environmentId)
      ?.find((provider) => provider.instanceId === selection.instanceId)
      ?.models.find((entry) => entry.slug === selection.model);
    const effort = formatSelectedEffort(selection, model?.capabilities?.optionDescriptors);
    return `Main thread: ${model?.name ?? selection.model}${effort ? `, ${effort}` : ""} · Permissions: ${m(runtimeModeConfig[runtimeModeOn(environmentId)].label)}`;
  };

  const createProject = async () => {
    if (!folder) return "Choose a folder first.";
    if (!location) {
      const reasons = folder.locations.map(
        ({ machine }) => `${machine.label}: ${machine.unavailable ?? "available"}`,
      );
      return `Choose another machine or folder. ${reasons.join(", ")}.`;
    }
    const { environmentId } = location.machine;
    const project =
      folder.key === NO_FOLDER_KEY ? await openScratchProject(environmentId) : location.project;
    if (!project) return "Could not set up a place to work on that machine.";
    const threadId = newThreadId();
    const modelSelection = leadModel(environmentId);
    const runtimeMode = runtimeModeOn(environmentId);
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
            projectId: project.id,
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
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <div className={cn("grid gap-3", showMachinePicker && "sm:grid-cols-[3fr_2fr]")}>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor={`${id}-folder`}>Folder</Label>
                  <FolderPicker
                    id={`${id}-folder`}
                    folders={folders}
                    folder={folder}
                    showMachines={machines.length > 1}
                    onChoose={(next, named) => {
                      if (named) chooseLocation(next, named);
                      else setFolderKey(next.key);
                    }}
                  />
                </div>
                {showMachinePicker ? (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={`${id}-machine`}>Machine</Label>
                    <MachinePicker
                      id={`${id}-machine`}
                      folder={folder}
                      location={location}
                      onChoose={(next) => {
                        if (folder) chooseLocation(folder, next);
                      }}
                    />
                  </div>
                ) : null}
              </div>
              <div className="text-xs text-muted-foreground">
                <p className="truncate" dir="ltr">
                  {folder?.key === NO_FOLDER_KEY
                    ? "The main thread gets its own empty folder."
                    : location?.project
                      ? shortPath(location.project.workspaceRoot)
                      : "\u00a0"}
                </p>
                <p className="truncate">
                  {location ? describeLead(location.machine.environmentId) : "\u00a0"}
                </p>
              </div>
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
