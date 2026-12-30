import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  MENTION_SEARCH_QUERY,
  type Mention,
  transcriptMentions,
} from "@t3tools/client-runtime/state/mentions";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { orchestrationEnvironment } from "../state/orchestration";
import { environmentThreadShells } from "../state/threads";

const MAX_MENTIONS = 200;
const SCAN_DELAY_MS = 1_000;

interface MentionState {
  /** Newest first. */
  readonly mentions: readonly Mention[];
  /** The search result each thread's mentions were last read at, so only a new one is read again. */
  readonly scanned: Readonly<Record<string, string>>;
  /** Mentions marked read here without opening their thread. */
  readonly dismissed: readonly string[];
  readonly dismiss: (keys: readonly string[]) => void;
}

export const useMentionStore = create<MentionState>()(
  persist(
    (set) => ({
      mentions: [],
      scanned: {},
      dismissed: [],
      dismiss: (keys) =>
        set((state) => ({
          dismissed: [...new Set([...state.dismissed, ...keys])].slice(-MAX_MENTIONS),
        })),
    }),
    {
      name: "t3code:fork:mentions:v1",
      storage: createJSONStorage(() => window.localStorage),
      partialize: ({ mentions, scanned, dismissed }) => ({ mentions, scanned, dismissed }),
    },
  ),
);

function storeThreadMentions(key: string, revision: string, found: readonly Mention[]) {
  useMentionStore.setState((state) => ({
    mentions: [...state.mentions.filter((mention) => threadKey(mention) !== key), ...found]
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_MENTIONS),
    scanned: { ...state.scanned, [key]: revision },
  }));
}

/**
 * Search names the threads that hold a mention and is cheap, but returns one message per thread.
 * A thread whose result changed is then read in full, which finds every mention in it, including
 * those written while no client was open.
 */
async function scanEnvironment(environmentId: EnvironmentId) {
  const result = await runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.searchThreadMessages,
    { environmentId, input: { query: MENTION_SEARCH_QUERY, limit: 50 } },
    { reportFailure: false },
  );
  if (result._tag !== "Success") return;
  for (const match of result.value.matches) {
    const key = threadKey({ environmentId, threadId: match.threadId });
    const revision = `${match.hits ?? 0}:${match.messageId ?? match.messageCreatedAt ?? ""}`;
    if (useMentionStore.getState().scanned[key] === revision) continue;
    const transcript = await runAtomCommand(
      appAtomRegistry,
      orchestrationEnvironment.threadTranscript,
      { environmentId, input: { threadId: match.threadId } },
      { reportFailure: false },
    );
    if (transcript._tag !== "Success") continue;
    storeThreadMentions(key, revision, transcriptMentions(environmentId, transcript.value));
  }
}

/** Changes only when a run in the environment ends, not while one streams. */
function finishedRunRevisions(threads: readonly EnvironmentThreadShell[]) {
  const latest = new Map<EnvironmentId, string>();
  for (const { environmentId, latestRun } of threads) {
    const completedAt = latestRun?.completedAt ?? "";
    if (completedAt >= (latest.get(environmentId) ?? "")) latest.set(environmentId, completedAt);
  }
  return latest;
}

/** Looks for new mentions whenever a run ends. Runs for the life of the app. */
export function startMentionScanner(): () => void {
  const revisions = new Map<EnvironmentId, string>();
  const timers = new Map<EnvironmentId, ReturnType<typeof setTimeout>>();
  const running = new Map<EnvironmentId, Promise<void>>();
  const schedule = (environmentId: EnvironmentId) => {
    clearTimeout(timers.get(environmentId));
    timers.set(
      environmentId,
      setTimeout(() => {
        timers.delete(environmentId);
        const previous = running.get(environmentId) ?? Promise.resolve();
        running.set(
          environmentId,
          previous.then(() => scanEnvironment(environmentId)).catch(() => {}),
        );
      }, SCAN_DELAY_MS),
    );
  };
  const unsubscribe = appAtomRegistry.subscribe(
    environmentThreadShells.quietThreadShellsAtom,
    (threads) => {
      for (const [environmentId, revision] of finishedRunRevisions(threads)) {
        if (revisions.get(environmentId) === revision) continue;
        revisions.set(environmentId, revision);
        schedule(environmentId);
      }
    },
    { immediate: true },
  );
  return () => {
    unsubscribe();
    for (const timer of timers.values()) clearTimeout(timer);
  };
}
