import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  MENTION_SEARCH_QUERY,
  type Mention,
  transcriptMentions,
} from "@t3tools/client-runtime/state/mentions";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { orchestrationEnvironment } from "../state/orchestration";
import { environmentThreadShells } from "../state/threads";
import { createMentionScanner, type MentionRecord, type MentionSource } from "./mentionScanner";

const MAX_MENTIONS = 200;
/** The most the server returns. */
const SEARCH_LIMIT = 50;

interface MentionState {
  /** Newest first. */
  readonly mentions: readonly Mention[];
  /** The search result each thread's mentions were last read at, so only a new one is read again. */
  readonly scanned: Readonly<Record<string, string>>;
  /** By environment, when the last run a finished scan covered ended. */
  readonly seenUntil: Readonly<Record<string, string>>;
  /** Mentions marked read here without opening their thread. */
  readonly dismissed: readonly string[];
  readonly dismiss: (keys: readonly string[]) => void;
}

export const useMentionStore = create<MentionState>()(
  persist(
    (set) => ({
      mentions: [],
      scanned: {},
      seenUntil: {},
      dismissed: [],
      dismiss: (keys) =>
        set((state) => ({
          dismissed: [...new Set([...state.dismissed, ...keys])].slice(-MAX_MENTIONS),
        })),
    }),
    {
      name: "t3code:fork:mentions:v1",
      storage: createJSONStorage(() => window.localStorage),
      partialize: ({ mentions, scanned, seenUntil, dismissed }) => ({
        mentions,
        scanned,
        seenUntil,
        dismissed,
      }),
    },
  ),
);

const source: MentionSource = {
  searchLimit: SEARCH_LIMIT,
  search: async (environmentId) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      orchestrationEnvironment.searchThreadMessages,
      { environmentId, input: { query: MENTION_SEARCH_QUERY, limit: SEARCH_LIMIT } },
      { reportFailure: false },
    );
    if (result._tag !== "Success") return null;
    return new Map(
      result.value.matches.map((match) => [
        match.threadId,
        `${match.hits ?? 0}:${match.messageId ?? match.messageCreatedAt ?? ""}`,
      ]),
    );
  },
  read: async (environmentId, threadId) => {
    const transcript = await runAtomCommand(
      appAtomRegistry,
      orchestrationEnvironment.threadTranscript,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    );
    return transcript._tag === "Success"
      ? transcriptMentions(environmentId, transcript.value)
      : null;
  },
};

const record: MentionRecord = {
  threadIds: (environmentId) =>
    useMentionStore
      .getState()
      .mentions.filter((mention) => mention.environmentId === environmentId)
      .map(({ threadId }) => threadId),
  revision: (environmentId, threadId) =>
    useMentionStore.getState().scanned[threadKey({ environmentId, threadId })],
  store: (environmentId, threadId, revision, found) => {
    const key = threadKey({ environmentId, threadId });
    useMentionStore.setState((state) => ({
      mentions: [...state.mentions.filter((mention) => threadKey(mention) !== key), ...found]
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_MENTIONS),
      scanned: { ...state.scanned, [key]: revision },
    }));
  },
  seenUntil: (environmentId) => useMentionStore.getState().seenUntil[environmentId],
  setSeenUntil: (environmentId, completedAt) =>
    useMentionStore.setState((state) => ({
      seenUntil: { ...state.seenUntil, [environmentId]: completedAt },
    })),
};

/** Runs for the life of the app. */
export function startMentionScanner(): () => void {
  const scanner = createMentionScanner(source, record);
  const unsubscribe = appAtomRegistry.subscribe(
    environmentThreadShells.quietThreadShellsAtom,
    scanner.update,
    { immediate: true },
  );
  return () => {
    unsubscribe();
    scanner.stop();
  };
}
