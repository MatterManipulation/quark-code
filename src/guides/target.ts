// Which pull request a guide's call names, and Code's clone of its
// repository: by its address, by `owner/name` and number, or, for a thread's
// own agent naming none, the one pull request its thread has. A pull request
// is its repository's on the host, so its repository must be one of Code's.
import type { AgentKey } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { type HostRepo, hostRepoOf, repoSlug } from "../domain/hosts/repo.ts";
import { type PrRef, prKey, prName } from "../domain/prs/model.ts";
import { PullRequests } from "../prs/prs.ts";
import { Repositories } from "../repositories/repositories.ts";
import { hasRemote, type Remote } from "../repositories/syncing.ts";
import { onBranch } from "../stored/prs.ts";
import { Threads } from "../threads/threads.ts";
import {
  NoThreadPr,
  PrNotInCode,
  PrRepositoryAmbiguous,
  PrTargetIncomplete,
  PrUrlInvalid,
  ThreadPrsSeveral,
} from "./service.ts";

/** A pull request and Code's repository it is in. */
export interface Located {
  readonly ref: PrRef;
  readonly repository: Remote;
}

export interface Target {
  readonly url?: string;
  readonly repository?: string;
  readonly number?: number;
}

const GITHUB_PR = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const BITBUCKET_PR =
  /^https:\/\/bitbucket\.org\/([^/]+)\/([^/]+)\/pull-requests\/(\d+)(?:[/?#].*)?$/i;

/** The pull request a host's page for it names; none for any other address. */
export const prOfUrl = (url: string): PrRef | null => {
  const trimmed = url.trim();
  for (const [pattern, host] of [
    [GITHUB_PR, "github.com"],
    [BITBUCKET_PR, "bitbucket.org"],
  ] as const) {
    const found = pattern.exec(trimmed);
    if (found === null) continue;
    const [, owner = "", name = "", number = "0"] = found;
    const parsed = Number(number);
    if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
    return { repo: { host, owner, name }, number: parsed };
  }
  return null;
};

/** Hosts compare repositories without case. */
const sameRepo = (one: HostRepo, other: HostRepo) =>
  one.host === other.host && repoSlug(one).toLowerCase() === repoSlug(other).toLowerCase();

export const locator = Effect.gen(function* () {
  const repositories = yield* Repositories;
  const threads = yield* Threads;
  const pulls = yield* PullRequests;

  const remotes = Effect.map(repositories.state.get, (all) =>
    all.flatMap((each) => {
      if (!hasRemote(each)) return [];
      const repo = hostRepoOf(each.source.url);
      return repo._tag === "Some" ? [{ repository: each, repo: repo.value }] : [];
    }),
  );

  /** Code's repository for `ref`, with the pull request named as Code's clone names it. */
  const inCode = Effect.fn("Guides.inCode")(function* (ref: PrRef) {
    const found = (yield* remotes).find((each) => sameRepo(each.repo, ref.repo));
    if (found === undefined) return yield* new PrNotInCode({ repository: repoSlug(ref.repo) });
    return { ref: { repo: found.repo, number: ref.number }, repository: found.repository };
  });

  /** The thread's own pull requests, as Code keeps them for its branches. */
  const threadPrs = Effect.fn("Guides.threadPrs")(function* (agent: AgentKey) {
    const thread = (yield* threads.all).find((each) => each.agentKey === agent);
    if (thread === undefined) return [];
    const kept = yield* pulls.state.get;
    const refs = new Map<string, PrRef>();
    for (const member of thread.repositories) {
      const pr = onBranch(kept[member.id], member.worktree);
      if (pr !== null) refs.set(prKey(pr.ref), pr.ref);
    }
    return [...refs.values()];
  });

  /** The pull request a call names; `own` is the calling agent of Code's, if one. */
  const locate = Effect.fn("Guides.locate")(function* (target: Target, own: AgentKey | undefined) {
    if (target.url !== undefined) {
      const ref = prOfUrl(target.url);
      if (ref === null) return yield* new PrUrlInvalid({ url: target.url });
      return yield* inCode(ref);
    }
    if (target.repository !== undefined && target.number !== undefined) {
      const slug = target.repository
        .trim()
        .replace(/\.git$/i, "")
        .toLowerCase();
      const matches = (yield* remotes).filter((each) => repoSlug(each.repo).toLowerCase() === slug);
      const [first, second] = matches;
      if (first === undefined) return yield* new PrNotInCode({ repository: target.repository });
      if (second !== undefined)
        return yield* new PrRepositoryAmbiguous({ repository: target.repository });
      return { ref: { repo: first.repo, number: target.number }, repository: first.repository };
    }
    if (target.repository !== undefined || target.number !== undefined || own === undefined)
      return yield* new PrTargetIncomplete();
    const [only, ...others] = yield* threadPrs(own);
    if (only === undefined) return yield* new NoThreadPr();
    if (others.length > 0)
      return yield* new ThreadPrsSeveral({ pullRequests: [only, ...others].map(prName) });
    return yield* inCode(only);
  });

  /** The thread that has the pull request as its own, and its repository
   * there, for where its guide opens. */
  const threadOf = Effect.fn("Guides.threadOf")(function* (ref: PrRef) {
    const kept = yield* pulls.state.get;
    const key = prKey(ref);
    for (const thread of yield* threads.all)
      for (const member of thread.repositories) {
        const pr = onBranch(kept[member.id], member.worktree);
        if (pr !== null && prKey(pr.ref) === key)
          return {
            thread: thread.id,
            membership: member.id,
            several: thread.repositories.length > 1,
          };
      }
    return null;
  });

  return { locate, inCode, threadOf };
});
