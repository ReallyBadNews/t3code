import type { Mention } from "@t3tools/client-runtime/state/mentions";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

const SCAN_DELAY_MS = 1_000;
const RETRY_DELAY_MS = 60_000;
const MAX_RETRY_DELAY_MS = 60 * 60_000;
const MAX_FAILED_READS = 3;
/** How many finished threads a first scan reads beyond a full search result. */
const FIRST_SCAN_READS = 50;

export interface MentionSource {
  /** The most threads `search` returns. */
  readonly searchLimit: number;
  /** A revision for each thread with a mention, best match first, or null when it can't be read. */
  readonly search: (environmentId: EnvironmentId) => Promise<ReadonlyMap<ThreadId, string> | null>;
  /** Every mention in a thread, or null when it can't be read. */
  readonly read: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Promise<readonly Mention[] | null>;
}

/** What outlives the session. */
export interface MentionRecord {
  /** The threads with a stored mention. */
  readonly threadIds: (environmentId: EnvironmentId) => readonly ThreadId[];
  /** The revision a thread was last read at. */
  readonly revision: (environmentId: EnvironmentId, threadId: ThreadId) => string | undefined;
  readonly store: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    revision: string,
    mentions: readonly Mention[],
  ) => void;
  /** When the last run a finished scan covered ended. */
  readonly seenUntil: (environmentId: EnvironmentId) => string | undefined;
  readonly setSeenUntil: (environmentId: EnvironmentId, completedAt: string) => void;
}

type ScannedThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "archivedAt" | "source"
> & { readonly latestRun: { readonly completedAt: string | null } | null };

/**
 * Search names the threads that hold a mention and is cheap, but returns one message per thread.
 * A thread whose result changed is then read in full, which finds every mention in it, including
 * those written while no client was open. A thread search leaves out is read directly when its
 * mentions may have changed: a rollback can remove them, and a full result can miss new ones.
 */
async function scanEnvironment(
  source: MentionSource,
  record: MentionRecord,
  environmentId: EnvironmentId,
  finishedRuns: ReadonlyMap<ThreadId, string>,
  due: ReadonlySet<ThreadId>,
): Promise<{ readonly offline: boolean; readonly unread: readonly ThreadId[] }> {
  const found = await source.search(environmentId);
  if (found === null) return { offline: true, unread: [...due] };
  const revisions = new Map(found);
  const mayHaveChanged = [...record.threadIds(environmentId)];
  if (found.size >= source.searchLimit) {
    mayHaveChanged.push(...due);
    if (record.seenUntil(environmentId) === undefined) {
      const newest = [...finishedRuns].sort(([, a], [, b]) => (a < b ? 1 : a > b ? -1 : 0));
      for (const [threadId, completedAt] of newest.slice(0, FIRST_SCAN_READS))
        if (completedAt !== "") mayHaveChanged.push(threadId);
    }
  }
  for (const threadId of mayHaveChanged) {
    const run = finishedRuns.get(threadId);
    if (run !== undefined && !found.has(threadId)) revisions.set(threadId, `unlisted:${run}`);
  }
  const unread: ThreadId[] = [];
  for (const [threadId, revision] of revisions) {
    if (record.revision(environmentId, threadId) === revision) continue;
    const mentions = await source.read(environmentId, threadId);
    if (mentions === null) unread.push(threadId);
    else record.store(environmentId, threadId, revision, mentions);
  }
  return { offline: false, unread };
}

/** The end of a thread's last run, "" before its first, or null while one is under way. */
const finishedRun = ({ latestRun }: ScannedThread) =>
  latestRun === null ? "" : latestRun.completedAt;

/** The threads search covers. */
const isSearched = ({ archivedAt, source: { lineage } }: ScannedThread) =>
  archivedAt === null && lineage.relationshipToParent !== "subagent" && lineage.sideChat !== true;

interface EnvironmentScan {
  readonly finishedRuns: Map<ThreadId, string>;
  /** Threads with a run that ended since they were last read. */
  due: Set<ThreadId>;
  failedReads: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  running: Promise<void>;
}

/** Looks for new mentions whenever a run ends. Give `update` every change to the threads. */
export function createMentionScanner(source: MentionSource, record: MentionRecord) {
  const scans = new Map<EnvironmentId, EnvironmentScan>();
  let stopped = false;
  const schedule = (environmentId: EnvironmentId, scan: EnvironmentScan, delay: number) => {
    clearTimeout(scan.timer);
    if (stopped) return;
    scan.timer = setTimeout(() => {
      scan.timer = undefined;
      scan.running = scan.running.then(() => run(environmentId, scan)).catch(() => {});
    }, delay);
  };
  const run = async (environmentId: EnvironmentId, scan: EnvironmentScan) => {
    const { due } = scan;
    scan.due = new Set();
    const finishedRuns = new Map(scan.finishedRuns);
    const { offline, unread } = await scanEnvironment(
      source,
      record,
      environmentId,
      finishedRuns,
      due,
    );
    for (const threadId of unread) scan.due.add(threadId);
    scan.failedReads = offline || unread.length === 0 ? 0 : scan.failedReads + 1;
    if ((offline || unread.length > 0) && scan.timer === undefined) {
      const delay = Math.min(RETRY_DELAY_MS * 2 ** scan.failedReads, MAX_RETRY_DELAY_MS);
      schedule(environmentId, scan, delay);
    }
    // A thread can be too large to ever read. It must not make each session start over.
    if (offline || (unread.length > 0 && scan.failedReads < MAX_FAILED_READS)) return;
    let seenUntil = "";
    for (const completedAt of finishedRuns.values())
      if (completedAt > seenUntil) seenUntil = completedAt;
    record.setSeenUntil(environmentId, seenUntil);
  };
  return {
    update: (threads: readonly ScannedThread[]) => {
      const changed = new Map<EnvironmentId, EnvironmentScan>();
      for (const thread of threads) {
        const { environmentId, id } = thread;
        const completedAt = finishedRun(thread);
        if (completedAt === null || !isSearched(thread)) continue;
        let scan = scans.get(environmentId);
        if (!scan) {
          scan = {
            finishedRuns: new Map(),
            due: new Set(),
            failedReads: 0,
            timer: undefined,
            running: Promise.resolve(),
          };
          scans.set(environmentId, scan);
        }
        const known = scan.finishedRuns.get(id);
        if (known === completedAt) continue;
        scan.finishedRuns.set(id, completedAt);
        if (known === undefined && completedAt === "") continue;
        // On the first look, only runs that ended since the last session are news.
        const seenUntil = record.seenUntil(environmentId);
        if (known !== undefined || (seenUntil !== undefined && completedAt > seenUntil))
          scan.due.add(id);
        changed.set(environmentId, scan);
      }
      for (const [environmentId, scan] of changed) {
        scan.failedReads = 0;
        schedule(environmentId, scan, SCAN_DELAY_MS);
      }
    },
    stop: () => {
      stopped = true;
      for (const { timer } of scans.values()) clearTimeout(timer);
    },
  };
}
