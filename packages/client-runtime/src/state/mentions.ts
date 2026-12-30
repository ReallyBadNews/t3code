import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadTranscript } from "@t3tools/contracts/orchestrationV2";
import { visitMarkdownLines } from "@t3tools/shared/markdownLinks";
import * as DateTime from "effect/DateTime";

/** What an agent writes at the start of a line to notify the user. Server search finds it too. */
export const MENTION_MARKER = "@kenny:";
export const MENTION_SEARCH_QUERY = `"${MENTION_MARKER}"`;

const MAX_HEADLINE_LENGTH = 200;

export interface Mention {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** The headline as it renders, without Markdown marks. */
  readonly headline: string;
  readonly createdAt: string;
}

export const mentionKey = (mention: Pick<Mention, "environmentId" | "messageId">) =>
  `${mention.environmentId}:${mention.messageId}`;

// List and emphasis marks may come before the marker; other text may not, so a sentence that
// talks about the marker, or a quote of the instructions, is not a mention.
const MENTION_LINE = /^[\s*_-]*@kenny:[*_]*\s*(\S.*)$/i;

function plainInline(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\s)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, "$1$2")
    .replace(/[*_]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first mention in a message, or null. Fenced code never counts. */
export function mentionHeadline(text: string): string | null {
  let headline: string | null = null;
  visitMarkdownLines(text, (line, _start, code) => {
    if (code || headline !== null) return;
    const match = MENTION_LINE.exec(line);
    const plain = match?.[1] === undefined ? "" : plainInline(match[1]);
    if (plain !== "") headline = plain.slice(0, MAX_HEADLINE_LENGTH);
  });
  return headline;
}

/** Every mention in a thread's own finished assistant messages. A fork's inherited ones are skipped. */
export function transcriptMentions(
  environmentId: EnvironmentId,
  transcript: Pick<OrchestrationV2ThreadTranscript, "threadId" | "items">,
): Mention[] {
  return transcript.items.flatMap(({ item, visibility }) => {
    if (item.type !== "assistant_message" || item.streaming || visibility === "inherited")
      return [];
    const headline = mentionHeadline(item.text);
    return headline === null
      ? []
      : [
          {
            environmentId,
            threadId: transcript.threadId,
            messageId: item.messageId,
            headline,
            createdAt: DateTime.formatIso(item.completedAt ?? item.updatedAt),
          },
        ];
  });
}

/** Viewing a thread reads its mentions. The visit is stored on the server, so it syncs. */
export function isMentionUnread(
  mention: Pick<Mention, "createdAt">,
  lastVisitedAt: string | null | undefined,
): boolean {
  if (!lastVisitedAt) return true;
  return Date.parse(mention.createdAt) > Date.parse(lastVisitedAt);
}
