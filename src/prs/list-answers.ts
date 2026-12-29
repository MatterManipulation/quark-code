// `list_pull_requests`'s answer: the page's list, its two groups in the sort
// asked for (words searched for ranked as T3 ranks them, sizes from the
// lane's diff stats), a page at a time within what Matter takes. A page is
// cut where rows stop fitting; where it goes on is a continuation Code
// keeps (`lists.ts`), naming the hosts' reads it came from and how many of
// their rows were given. Past a read's last row, it names the hosts' own
// next reads. What the host's users wrote, and a host's own
// words when it refused, sit under `untrusted`.
import {
  compareByRecency,
  type ListEntry,
  type ListGroups,
  type ListSort,
  rankMatches,
  type Sized,
  sortGroups,
} from "../domain/prs/list.ts";
import { prKey, prPage } from "../domain/prs/model.ts";
import { forAgents } from "../git/pr-answers.ts";
import { REPLY_BYTES } from "../git/pr-pages.ts";
import type { Failure } from "../stored/repositories.ts";
import type { ListAgentFailure, PrListAnswer } from "./list-service.ts";
import type { Continuation, HostPage, ListCursors } from "./lists.ts";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

type Row = PrListAnswer["untrusted"]["authored"][number];

/** Rows' lines added and removed, by key, where they were read (GitHub's). */
export type Sizes = ReadonlyMap<string, { readonly additions: number; readonly deletions: number }>;

const rowOf = (entry: ListEntry, sizes: Sizes): Row => ({
  url: prPage(entry.ref),
  title: entry.title,
  author: entry.author?.name ?? null,
  state: entry.state,
  draft: entry.draft,
  mergeability: entry.mergeability,
  review: entry.reviewDecision ?? null,
  checks: entry.checks ?? null,
  labels: entry.labels.map((label) => label.name),
  head: entry.headBranch,
  base: entry.baseBranch,
  updatedAt: entry.updatedAt,
  ...(sizes.get(prKey(entry.ref)) ?? {}),
});

/** A failure as an agent reads it: its code and Code's own words on top,
 * the host's own (why it refused, what it says it needs) under `untrusted`. */
export const agentFailure = (failure: Failure): ListAgentFailure => {
  const told = forAgents(failure);
  const needs =
    told.code === "HOST_REFUSED" && told.guidance?.startsWith("It needs ") === true
      ? told.guidance.slice("It needs ".length).replace(/\.$/, "")
      : undefined;
  if (needs === undefined) return told;
  const { guidance: _host, ...rest } = told;
  return {
    ...rest,
    guidance: "Its sign-in lacks a permission: what the host names is under untrusted.",
    untrusted: { ...told.untrusted, needs },
  };
};

/** The answer to a page of `pages`, from `start`, and where it goes on. */
export const answerOf = (input: {
  readonly of: string;
  readonly pages: readonly HostPage[];
  readonly start: Continuation | null;
  readonly sort: ListSort;
  readonly text: string;
  readonly sizes: Sizes;
  /** Why rows' sizes couldn't be read, if they couldn't: GitHub's alone. */
  readonly unsized: Failure | null;
}) => {
  const { pages, start, text, unsized } = input;
  const merged: ListGroups = {
    authored: pages.flatMap((each) => each.read?.authored ?? []).toSorted(compareByRecency),
    reviewRequested: pages
      .flatMap((each) => each.read?.reviewRequested ?? [])
      .toSorted(compareByRecency),
  };
  // Words searched for: T3's ranking of what the hosts found, then the sort.
  const ranked =
    text.trim().length === 0
      ? merged
      : {
          authored: rankMatches(merged.authored, text),
          reviewRequested: rankMatches(merged.reviewRequested, text),
        };
  const sized: Sized = (entry) =>
    input.sizes.get(prKey(entry.ref)) ?? { additions: 0, deletions: 0 };
  const sorted = sortGroups(ranked, input.sort, text, sized);
  const items = [
    ...sorted.authored.map((entry) => ({ group: "authored" as const, entry })),
    ...sorted.reviewRequested.map((entry) => ({ group: "reviewRequested" as const, entry })),
  ];
  const skip = start?.skip ?? 0;
  const going: ListCursors = {};
  for (const each of pages)
    if (each.read !== null && Object.keys(each.read.next).length > 0)
      going[each.host] = each.read.next;
  const hostsOf = pages.map(({ host, readAt, failure }) => {
    const why = failure ?? (host === "github.com" ? unsized : null);
    return { host, readAt, failure: why === null ? null : agentFailure(why) };
  });
  const failures = pages.flatMap((each) =>
    (each.read?.failures ?? []).map(({ repo, failure }) => ({
      repository: `${each.host}/${repo}`,
      failure: agentFailure(failure),
    })),
  );
  // What else the answer carries: its hosts, failures, a handle and its step.
  const room = REPLY_BYTES - bytes(hostsOf) - bytes(failures) - 600;
  const authored: Row[] = [];
  const reviewRequested: Row[] = [];
  let used = 0;
  let end = skip;
  for (; end < items.length; end += 1) {
    const item = items[end] as (typeof items)[number];
    const row = rowOf(item.entry, input.sizes);
    const size = bytes(row) + 1;
    if (end > skip && used + size > room) break;
    used += size;
    (item.group === "authored" ? authored : reviewRequested).push(row);
  }
  const next: Continuation | null =
    end < items.length
      ? { of: input.of, cursors: start?.cursors ?? null, skip: end }
      : Object.keys(going).length > 0
        ? { of: input.of, cursors: going, skip: 0 }
        : null;
  const given = authored.length + reviewRequested.length;
  const failed = failures.length > 0 || hostsOf.some((each) => each.failure !== null);
  const nextStep =
    given > 0
      ? next === null
        ? "read_pull_request with a row's url reads that pull request whole."
        : "read_pull_request with a row's url reads one whole; pass next as after, with the same filters, for more."
      : next !== null
        ? "None in what was read so far, but the hosts have more: pass next as after, with the same filters."
        : failed
          ? "A host or repository couldn't be read: tell the person what its failure says."
          : "Nothing involves the person under these filters.";
  return {
    answer: {
      hosts: hostsOf,
      failures,
      untrusted: { authored, reviewRequested },
      nextStep:
        unsized === null
          ? nextStep
          : `Some sizes couldn't be read (github.com's failure says why), so the order counts them as 0. ${nextStep}`,
    },
    next,
  };
};
