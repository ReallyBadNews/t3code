import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { isMentionUnread, mentionHeadline, transcriptMentions } from "./mentions.ts";

describe("mentionHeadline", () => {
  it.each([
    ["@kenny: Tests pass", "Tests pass"],
    ["Done.\n\n@kenny: OK to merge?\n\nDetails", "OK to merge?"],
    ["**@kenny: Build is red**", "Build is red"],
    ["**@kenny:** Build is red", "Build is red"],
    ["- @Kenny: from a list", "from a list"],
    ["@kenny: see [PR 12](https://example.com/a_b) and `main`", "see PR 12 and main"],
    ["@kenny: first\n@kenny: second", "first"],
    ["@kenny: keep snake_case_name", "keep snake_case_name"],
  ])("reads %j", (text, headline) => {
    expect(mentionHeadline(text)).toBe(headline);
  });

  it.each([
    "I'll use @kenny: when it matters",
    "```\n@kenny: example\n```",
    "> @kenny: OK to reply to the support ticket?",
    "`@kenny: example`",
    "@kenny:",
    "@kennymoore: hi",
  ])("ignores %j", (text) => {
    expect(mentionHeadline(text)).toBeNull();
  });
});

it("keeps only a thread's own finished messages", () => {
  const item = (id: string, over: object = {}, visibility = "local") => ({
    visibility,
    item: {
      type: "assistant_message",
      messageId: id,
      text: `@kenny: ${id}`,
      streaming: false,
      completedAt: null,
      updatedAt: { epochMilliseconds: 0 },
      ...over,
    },
  });
  const transcript = {
    threadId: "t",
    items: [
      item("streaming", { streaming: true }),
      item("inherited", {}, "inherited"),
      item("user", { type: "user_message" }),
    ],
  } as unknown as Parameters<typeof transcriptMentions>[1];
  expect(transcriptMentions(EnvironmentId.make("e"), transcript)).toEqual([]);
});

it("reads a mention once its thread is viewed after it", () => {
  const mention = { createdAt: "2026-12-30T12:00:00.000Z" };
  expect(isMentionUnread(mention, null)).toBe(true);
  expect(isMentionUnread(mention, "2026-12-30T11:59:59.000Z")).toBe(true);
  expect(isMentionUnread(mention, "2026-12-30T12:00:01.000Z")).toBe(false);
});
