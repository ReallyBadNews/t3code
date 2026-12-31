// oxlint-disable t3code/no-untranslated-copy -- This fork is English only, which keeps the catalogs free of rebase conflicts.
import {
  type FolderLocation,
  type ProjectFolder,
  searchProjectFolders,
} from "@t3tools/client-runtime/state/project-folders";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { ProjectFavicon } from "../components/ProjectFavicon";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../components/ui/combobox";
import {
  Select,
  SelectButton,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";

/** Drops the front of a long path: the end tells copies apart, and truncation would cut it. */
export function shortPath(path: string) {
  const parts = path.split(/[\\/]/);
  return parts.length > 5 ? `…/${parts.slice(-3).join("/")}` : path;
}

function FolderLabel({ folder }: { folder: ProjectFolder }) {
  const project = folder.locations[0]?.project;
  return (
    <>
      {project && !project.isScratch ? (
        <ProjectFavicon project={project} className="size-4 shrink-0" />
      ) : (
        <FolderIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
      )}
      <span className="min-w-0 truncate" dir="auto">
        {folder.title}
      </span>
    </>
  );
}

const isOffered = (folder: ProjectFolder) =>
  folder.locations.some(({ machine }) => machine.unavailable === null);

export function FolderPicker(props: {
  id: string;
  folders: readonly ProjectFolder[];
  folder: ProjectFolder | null;
  showMachines: boolean;
  /** `location` is set when the search named a machine too. */
  onChoose: (folder: ProjectFolder, location: FolderLocation | null) => void;
}) {
  const { folders, folder } = props;
  const [query, setQuery] = useState("");
  const matches = searchProjectFolders(folders, query);
  const titles = folders.map(({ title }) => title);
  const isRepeated = (title: string) => titles.indexOf(title) !== titles.lastIndexOf(title);
  return (
    <Combobox
      items={folders.map(({ key }) => key)}
      filteredItems={matches.map((match) => match.folder.key)}
      itemToStringLabel={(key: string) => folders.find((entry) => entry.key === key)?.title ?? key}
      autoHighlight
      value={folder?.key ?? null}
      onValueChange={(key) => {
        const match = matches.find((entry) => entry.folder.key === key);
        if (match) props.onChoose(match.folder, match.location);
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setQuery("");
      }}
    >
      <ComboboxTrigger id={props.id} render={<SelectButton />}>
        {folder ? (
          <span className="flex min-w-0 items-center gap-2">
            <FolderLabel folder={folder} />
          </span>
        ) : (
          "Choose a folder"
        )}
      </ComboboxTrigger>
      <ComboboxPopup className="w-[min(29rem,var(--available-width))]" aria-label="Folder">
        <ComboboxSearchInput
          placeholder={props.showMachines ? "Search folders and machines" : "Search folders"}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>No matching folders.</ComboboxEmpty>
        <ComboboxList>
          {matches.map(({ folder: entry, location }) => (
            <ComboboxItem key={entry.key} value={entry.key} disabled={!isOffered(entry)}>
              <FolderLabel folder={entry} />
              <span
                className="ms-auto min-w-0 max-w-3/5 shrink-0 truncate ps-3 text-xs text-muted-foreground"
                dir="ltr"
              >
                {isRepeated(entry.title) && entry.locations[0]?.project
                  ? `${shortPath(entry.locations[0].project.workspaceRoot)} · `
                  : null}
                {!props.showMachines
                  ? null
                  : (location ? [location] : entry.locations)
                      .map(({ machine }) =>
                        machine.unavailable === null
                          ? machine.label
                          : `${machine.label} (${machine.unavailable})`,
                      )
                      .filter((label, index, all) => all.indexOf(label) === index)
                      .join(", ")}
              </span>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

/** Lists the machines that have the folder. One with two copies shows their paths. */
export function MachinePicker(props: {
  id: string;
  folder: ProjectFolder | null;
  location: FolderLocation | null;
  onChoose: (location: FolderLocation) => void;
}) {
  const locations = props.folder?.locations ?? [];
  const hasCopies = (location: FolderLocation) =>
    locations.filter(({ machine }) => machine === location.machine).length > 1;
  return (
    <Select
      value={props.location?.key ?? null}
      onValueChange={(key) => {
        const location = locations.find((entry) => entry.key === key);
        if (location) props.onChoose(location);
      }}
    >
      <SelectTrigger id={props.id} className="min-w-0">
        <SelectValue>{props.location?.machine.label ?? "Choose a machine"}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false} align="end">
        {locations.map((location) => (
          <SelectItem
            key={location.key}
            value={location.key}
            disabled={location.machine.unavailable !== null}
          >
            {location.machine.label}
            {location.machine.unavailable === null ? null : (
              <span className="text-muted-foreground"> ({location.machine.unavailable})</span>
            )}
            {hasCopies(location) && location.project ? (
              <span className="block max-w-80 truncate text-xs text-muted-foreground" dir="ltr">
                {shortPath(location.project.workspaceRoot)}
              </span>
            ) : null}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
