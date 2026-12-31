import type { Mention } from "@t3tools/client-runtime/state/mentions";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createMentionScanner } from "./mentionScanner";

const environmentId = EnvironmentId.make("e");
const thread = (id: string, completedAt: string | null) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    archivedAt: null,
    latestRun: { completedAt },
    source: { lineage: { relationshipToParent: null } },
  }) as unknown as Parameters<ReturnType<typeof createMentionScanner>["update"]>[0][number];

/** An environment whose search returns the two best threads, and what a client stored about it. */
function setup() {
  const server = {
    online: true,
    readable: true,
    listed: [] as string[],
    headlines: {} as Record<string, string[]>,
    reads: [] as string[],
  };
  const stored = new Map<ThreadId, { revision: string; headlines: string[] }>();
  let seenUntil: string | undefined;
  const start = () =>
    createMentionScanner(
      {
        searchLimit: 2,
        search: async () =>
          server.online
            ? new Map(
                server.listed.map((id) => [
                  ThreadId.make(id),
                  `${server.headlines[id]?.length ?? 0}`,
                ]),
              )
            : null,
        read: async (_, threadId) => {
          if (!server.readable) return null;
          server.reads.push(threadId);
          return (server.headlines[threadId] ?? []).map((headline) => ({ headline }) as Mention);
        },
      },
      {
        threadIds: () => [...stored].flatMap(([id, { headlines }]) => (headlines[0] ? [id] : [])),
        revision: (_, threadId) => stored.get(threadId)?.revision,
        store: (_, threadId, revision, mentions) =>
          stored.set(threadId, {
            revision,
            headlines: mentions.map(({ headline }) => headline),
          }),
        seenUntil: () => seenUntil,
        setSeenUntil: (_, completedAt) => {
          seenUntil = completedAt;
        },
      },
    );
  const headlines = () => [...stored.values()].flatMap((entry) => entry.headlines).toSorted();
  return { server, start, headlines };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("finds a mention in a finished thread that a full search leaves out", async () => {
  const { server, start, headlines } = setup();
  server.listed = ["busy-1", "busy-2"];
  const first = start();
  first.update([thread("a", "1"), thread("b", "2")]);
  await vi.advanceTimersByTimeAsync(1_000);
  // The first scan also reads the finished threads, newest first.
  expect(server.reads).toEqual(["busy-1", "busy-2", "b", "a"]);
  server.headlines.a = ["Ready"];
  first.update([thread("a", null), thread("b", "2")]);
  first.update([thread("a", "3"), thread("b", "2")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(headlines()).toEqual(["Ready"]);
  expect(server.reads.slice(4)).toEqual(["a"]);
  first.stop();

  // A run that ends while the app is closed is found by the next session.
  server.headlines.b = ["While closed"];
  start().update([thread("a", "3"), thread("b", "4")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(headlines()).toEqual(["Ready", "While closed"]);
  expect(server.reads.slice(5)).toEqual(["b"]);

  // So is a rollback.
  server.headlines.a = [];
  start().update([thread("a", "1"), thread("b", "4")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(headlines()).toEqual(["While closed"]);
});

it("drops a mention whose message was rolled back", async () => {
  const { server, start, headlines } = setup();
  server.listed = ["a"];
  server.headlines.a = ["Ready"];
  const scanner = start();
  scanner.update([thread("a", "2")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(headlines()).toEqual(["Ready"]);
  server.listed = [];
  server.headlines.a = [];
  scanner.update([thread("a", "1")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(headlines()).toEqual([]);
});

it.each(["online", "readable"] as const)("tries again until %s", async (state) => {
  const { server, start, headlines } = setup();
  server[state] = false;
  server.listed = ["a"];
  server.headlines.a = ["Ready"];
  start().update([thread("a", "1")]);
  await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
  expect(headlines()).toEqual([]);
  server[state] = true;
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(headlines()).toEqual(["Ready"]);
});
