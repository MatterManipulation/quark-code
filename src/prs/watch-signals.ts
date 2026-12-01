// What Watch PR reads from a thread's agent and tells the person, as plain
// functions: whether the agent is in a turn, whether the person spoke in its
// conversation, and the notification a wake or a pause gives the person.
import type { AgentNews } from "@matter/sdk";
import type { PrRef } from "../domain/prs/model.ts";
import { prName } from "../domain/prs/model.ts";
import type { Pending } from "../domain/prs/watch.ts";
import type { AgentLive } from "../threads/service.ts";

/** Whether the agent is in a turn, as Matter lists it now. */
export const isBusy = (live: AgentLive | undefined): boolean =>
  live?._tag === "open" && live.running;

/** Whether news of the agent's conversation holds a message the person sent. */
export const personSpoke = (news: AgentNews): boolean =>
  news.reset !== true &&
  news.entries.some((entry) => entry.kind === "message" && entry.from.kind === "person");

const names = (refs: readonly PrRef[]) => [...new Set(refs.map(prName))].join(", ");

/** What the person is told when Watch wakes the thread's agent. */
export const wakeNotice = (
  title: string,
  woke: typeof Pending.Type,
): { readonly title: string; readonly body: string } => {
  const parts: string[] = [];
  const conflicts = woke.conflicts ?? [];
  const passed = woke.passed ?? [];
  const reviews = woke.comments.filter((each) => each.comment.verdict !== undefined);
  const comments = woke.comments.filter((each) => each.comment.verdict === undefined);
  if (conflicts.length > 0)
    parts.push(`${names(conflicts.map((each) => each.ref))} conflicts with its base.`);
  if (woke.checks.length > 0)
    parts.push(`Checks failed on ${names(woke.checks.map((each) => each.ref))}.`);
  if (passed.length > 0) parts.push(`Checks passed on ${names(passed.map((each) => each.ref))}.`);
  if (reviews.length > 0)
    parts.push(
      `${reviews.length === 1 ? "A new review" : `${reviews.length} new reviews`} on ${names(reviews.map((each) => each.ref))}.`,
    );
  if (comments.length > 0)
    parts.push(
      `${comments.length === 1 ? "A new comment" : `${comments.length} new comments`} on ${names(comments.map((each) => each.ref))}.`,
    );
  return { title: `Watch PR woke the agent in ${title}`, body: parts.join(" ") };
};

/** What the person is told when Watch pauses. */
export const pauseNotice = (title: string): { readonly title: string; readonly body: string } => ({
  title: `Watch PR paused in ${title}`,
  body: "It woke the agent three times with nothing from you between. Resume it in the pull request's tab.",
});
