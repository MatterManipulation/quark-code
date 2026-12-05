// A thread on several repositories as its details card and the thread list
// say it, tested without a window: the names' shared prefix, the branch once
// or a count, and each repository's row (its group, mark and one line of
// why). Nothing here is read or kept:
// it is drawn from Git's standing, the setup and the pull request as the
// window already has them.
import { prKey } from "../../src/domain/prs/model.ts";
import type { PrLive, Standing } from "../../src/git/service.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Membership } from "../../src/stored/threads.ts";
import { type Standing as Setup, STEP_TITLES, standingWords } from "../thread/setup-state.ts";
import { prOnBranchNow, prWordsOf } from "./button.ts";

/** The longest start every name shares that ends at a `.`, `-` or `/`,
 * leaving each name something of its own: none for a single name. */
export const sharedPrefix = (names: readonly string[]): string => {
  if (names.length < 2 || names.some((name) => name === "")) return "";
  const [first = "", ...rest] = names;
  let end = 0;
  for (let at = 0; at < first.length; at++) {
    const char = first.charAt(at);
    if (rest.some((name) => name.charAt(at) !== char)) break;
    // A cut leaves every name a part of its own after it.
    if (
      (char === "." || char === "-" || char === "/") &&
      names.every((name) => name.length > at + 1)
    )
      end = at + 1;
  }
  return first.slice(0, end);
};

/** A repository's pull request as the window shows it: the one kept, only
 * while the worktree is on its branch as Git has it now (`prOnBranchNow`;
 * another branch has none kept), with what its host last said. The switcher, the thread list's badge and the
 * hover card all read it here. */
export const prOf = (
  membership: Pick<Membership, "id" | "worktree">,
  kept: Readonly<Record<string, KeptPr | undefined>>,
  statuses: Readonly<Record<string, PrLive | undefined>>,
  /** Git's latest read of it, where the window has one (`prOnBranchNow`). */
  standing?: Standing,
): { readonly kept: KeptPr | undefined; readonly live: PrLive | undefined } => {
  const pr = prOnBranchNow(kept[membership.id], membership.worktree, standing);
  return { kept: pr, live: pr === undefined ? undefined : statuses[prKey(pr.ref)] };
};

/** A name as its shared start and the part that tells it apart. */
export const splitName = (name: string, prefix: string) =>
  prefix !== "" && name.startsWith(prefix)
    ? { prefix, own: name.slice(prefix.length) }
    : { prefix: "", own: name };

/** The branch as the header says it: the one every repository is on, or
 * how many there are, with each named for its tooltip. */
export const branchesOf = (
  branches: readonly (string | null)[],
): { readonly label: string; readonly all: readonly string[] } | null => {
  const all = [...new Set(branches.filter((branch): branch is string => branch !== null))];
  if (all.length === 0) return null;
  return all.length === 1 ? { label: all[0] ?? "", all } : { label: `${all.length} branches`, all };
};

export type Group = "waits" | "setup" | "nothing";
export const GROUPS: readonly { readonly group: Group; readonly label: string }[] = [
  { group: "waits", label: "Waits on you" },
  { group: "setup", label: "Setting up" },
  { group: "nothing", label: "All clear" },
];

/** What the window knows of one repository of the thread. */
export interface Known {
  readonly id: string;
  readonly title: string;
  readonly branch: string | null;
  /** Its worktree is there: it can be chosen. */
  readonly present: boolean;
  readonly setup: Setup;
  /** When its setup's step began, while one runs (ms). */
  readonly stepSince?: number | undefined;
  /** Where its branch stands, as last read; none before the first read. */
  readonly standing: Standing | undefined;
  /** Why Git's latest read of it failed. */
  readonly unread?: string | undefined;
  /** Why its host couldn't be asked for its pull request. */
  readonly notLooked?: string | undefined;
  readonly kept: KeptPr | undefined;
  readonly live: PrLive | undefined;
}

export type Mark = "danger" | "warn" | "working" | null;

/** A repository as the switcher lists it. */
export interface Row {
  readonly id: string;
  readonly group: Group;
  readonly mark: Mark;
  /** One line of why, in plain words. */
  readonly why: string;
  /** Its pull request's number and its checks' dot. */
  readonly pr: { readonly number: number; readonly tone: "ok" | "warn" | "danger" | null } | null;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const lineCountsLabel = (additions: number, deletions: number): string =>
  `${plural(additions, "line", "lines")} added, ${deletions} removed`;

/** Seconds since `since`, as the setting-up line counts them. */
export const elapsed = (since: number, now: number): string =>
  `${Math.max(0, Math.floor((now - since) / 1000))} s`;

/** A repository's row: setup first (it running, or ending where the person
 * must act), then a latest read of Git that failed, then failing checks,
 * then what waits to be committed or pushed, then its pull request's word,
 * then where its branch stands. */
export const rowOf = (known: Known, now: number): Row => {
  const { setup, standing, kept, live } = known;
  const pr =
    kept === undefined
      ? null
      : (() => {
          const words = prWordsOf(kept, live);
          return { words, shown: { number: kept.ref.number, tone: words.tone } };
        })();
  const base = { id: known.id, pr: pr?.shown ?? null };
  if (setup.kind === "running")
    return {
      ...base,
      group: "setup",
      mark: "working",
      why:
        known.stepSince === undefined
          ? `${STEP_TITLES[setup.step]}`
          : `${STEP_TITLES[setup.step]} · ${elapsed(known.stepSince, now)}`,
    };
  if (setup.kind === "failed")
    return { ...base, group: "waits", mark: "danger", why: setup.reason };
  if (setup.kind === "removed")
    return { ...base, group: "nothing", mark: null, why: standingWords(setup) };
  if (setup.kind !== "ready")
    return { ...base, group: "waits", mark: "warn", why: standingWords(setup) };
  // The latest read failed: that is the word, over any standing kept from before.
  if (known.unread !== undefined)
    return {
      ...base,
      group: "waits",
      mark: "warn",
      why: `Couldn’t read Git: ${known.unread}`,
    };
  // Its host couldn't say whether a pushed branch has a pull request: never
  // read as none ("Ready for a pull request").
  if (known.notLooked !== undefined && kept === undefined && standing?._tag === "pushed")
    return {
      ...base,
      group: "waits",
      mark: "warn",
      why: `Couldn’t look for its pull request: ${known.notLooked}`,
    };
  const open = kept !== undefined && kept.mergedAt === null;
  if (open && pr !== null && pr.words.failed.length > 0)
    return {
      ...base,
      group: "waits",
      mark: "danger",
      why: `Checks failing on #${kept.ref.number}`,
    };
  if (standing === undefined) return { ...base, group: "nothing", mark: null, why: "Reading…" };
  if (standing._tag === "changes")
    return {
      ...base,
      group: "waits",
      mark: "warn",
      why: `${plural(standing.files, "file", "files")} to commit`,
    };
  if (standing._tag === "unpushed")
    return {
      ...base,
      group: "waits",
      mark: "warn",
      why: `${plural(standing.commits, "commit", "commits")} to push`,
    };
  if (standing._tag === "diverged")
    return { ...base, group: "waits", mark: "warn", why: "Diverged from origin" };
  if (pr !== null && (standing._tag === "pr" || standing._tag === "nothing")) {
    const { words } = pr;
    const asks =
      open &&
      (words.tone === "danger" ||
        words.tone === "warn" ||
        (words.canMerge && words.tone === "ok" && !words.pulse));
    return {
      ...base,
      group: asks ? "waits" : "nothing",
      mark: asks ? (words.tone === "danger" ? "danger" : "warn") : null,
      why:
        words.word === "Changes requested"
          ? `Changes requested on #${kept?.ref.number}`
          : words.word,
    };
  }
  switch (standing._tag) {
    case "pushed":
      return standing.host === null
        ? { ...base, group: "nothing", mark: null, why: "Pushed" }
        : { ...base, group: "waits", mark: "warn", why: "Ready for a pull request" };
    case "detached":
      return { ...base, group: "nothing", mark: null, why: "On no branch" };
    default:
      return { ...base, group: "nothing", mark: null, why: "No changes yet" };
  }
};
