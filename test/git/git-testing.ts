// What the git service's tests share: Code with a repository cloned from a
// GitHub address that the person's own Git rewrites to a folder of the
// test's (a plain bare origin), trusted, with GitHub connected through gh
// and its answers recorded; and a thread's worktree there.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PersonOptions } from "@matter/testing";
import * as Effect from "effect/Effect";
import { gitService } from "../../src/git/service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import type { MembershipId, ThreadId } from "../../src/stored/ids.ts";
import { fixture, tempDir } from "../domain/testing.ts";
import { connected, type Outside } from "../harness.ts";
import { type Code, cloned, folderOf, named, startedThread, withCode } from "../threads-testing.ts";

export const SOURCE = "https://github.com/acme/app";
export const GITHUB_USER = "https://api.github.com/user";
export const PULLS = "https://api.github.com/repos/acme/app/pulls";
/** GitHub's open pull requests from `branch`, as Code looks for one. */
export const openPulls = (branch: string) =>
  `${PULLS}?state=open&per_page=1&head=${encodeURIComponent(`acme:${branch}`)}`;

const BARE_ORIGIN_TEMPLATE_KEY = Symbol.for("@matter/code/test/bareOriginTemplate");
const bareOriginTemplates = globalThis as { [BARE_ORIGIN_TEMPLATE_KEY]?: string };

/** Builds one bare three-file origin template per worker and copies it via
 * `cpSync` for every `withGitHub` / `withBitbucket` test. */
function getBareOriginTemplate(): string {
  const existing = bareOriginTemplates[BARE_ORIGIN_TEMPLATE_KEY];
  if (existing !== undefined) return existing;
  const work = mkdtempSync(join(tmpdir(), "code-bare-src-"));
  const bare = mkdtempSync(join(tmpdir(), "code-bare-tpl-"));
  try {
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: work });
    writeFileSync(join(work, "a.txt"), "one\n");
    writeFileSync(join(work, "b.txt"), "one\n");
    writeFileSync(join(work, "c.txt"), "one\n");
    execFileSync("git", ["add", "--all"], { cwd: work });
    execFileSync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "--quiet", "-m", "first"],
      { cwd: work },
    );
    execFileSync("git", ["clone", "--quiet", "--bare", work, bare], { cwd: work });
  } catch (error) {
    rmSync(bare, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  process.once("exit", () => {
    rmSync(bare, { recursive: true, force: true });
  });
  bareOriginTemplates[BARE_ORIGIN_TEMPLATE_KEY] = bare;
  return bare;
}

/** A bare origin with three files, and the person's Git settings that
 * rewrite `source` to it, with their name and email. */
const originAt = (source: string) =>
  Effect.gen(function* () {
    const dir = yield* tempDir;
    const origin = join(dir, "origin.git");
    cpSync(getBareOriginTemplate(), origin, { recursive: true });
    const gitConfig = join(dir, "gitconfig");
    writeFileSync(
      gitConfig,
      `[user]\n\tname = Pat\n\temail = pat@example.invalid\n[url "${origin}"]\n\tinsteadOf = ${source}\n`,
    );
    return { origin, gitConfig };
  });

/** Code with the repository, trusted unless said, and GitHub connected.
 * `answers` adds GitHub's recorded answers; `outside.answers`, when given,
 * is the very object Code's requests are answered from. */
export const withGitHub = (
  outside: Outside = {},
  person: PersonOptions = {},
  answers: Outside["answers"] = {},
  trusted = true,
  source = SOURCE,
) =>
  Effect.gen(function* () {
    const { origin, gitConfig } = yield* originAt(source);
    const code = yield* withCode(
      { generate: named("Fix login"), answer: () => "confirmed", ...person },
      {
        gitConfig,
        gh: "gho_from_gh",
        ...outside,
        // One object, so a test that changes an answer later is heard.
        answers: Object.assign(outside.answers ?? {}, {
          [GITHUB_USER]: "github/user-octocat.json",
          ...answers,
        }),
      },
    );
    const repository = yield* cloned(code.quark, source);
    if (trusted) yield* code.quark.call(repositoriesService.trust, { id: repository.id });
    const { id } = connected(
      yield* code.quark.call(connectionsService.connect, { way: "github-gh" }),
    );
    yield* code.quark.until(connectionsService.checking, (ids) => !ids.includes(id));
    return { ...code, origin, gitConfig, repository };
  });

export const BITBUCKET_SOURCE = "https://bitbucket.org/atlassian/aui";
export const BITBUCKET_PULLS =
  "https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests";

/** Code with Bitbucket's `atlassian/aui`, trusted, and Bitbucket connected
 * with an API token as `user`, its requests answered from `answers`. */
export const withBitbucket = (
  answers: NonNullable<Outside["answers"]>,
  user = '{"uuid":"{1}","display_name":"Ada"}',
  token = () => "ATATT",
) =>
  Effect.gen(function* () {
    const { origin, gitConfig } = yield* originAt(BITBUCKET_SOURCE);
    const code = yield* withCode(
      {
        generate: named("Fix login"),
        // The person types their email and token where asked, and confirms the rest.
        answer: (asked) =>
          asked.input?.label === "Atlassian account email"
            ? { decision: "confirmed", inputValue: "ada@example.com" }
            : asked.input?.label === "Atlassian API token"
              ? { decision: "confirmed", inputValue: token() }
              : "confirmed",
      },
      {
        gitConfig,
        answers: Object.assign(answers, {
          "https://api.bitbucket.org/2.0/user": { body: user },
        }),
      },
    );
    const repository = yield* cloned(code.quark, BITBUCKET_SOURCE);
    yield* code.quark.call(repositoriesService.trust, { id: repository.id });
    const { id } = connected(
      yield* code.quark.call(connectionsService.connect, { way: "bitbucket-token" }),
    );
    yield* code.quark.until(connectionsService.checking, (ids) => !ids.includes(id));
    return { ...code, origin, gitConfig, repository };
  });

/** A thread in the repository, its worktree made: where the service acts. */
export const threadIn = (quark: Code, repositoryId: Parameters<typeof startedThread>[1]) =>
  Effect.gen(function* () {
    const { id, membership } = yield* startedThread(quark, repositoryId, "Fix the login");
    const at = { threadId: id, membershipId: membership.id };
    return { at, worktree: folderOf(quark, id, membership) };
  });

/** What the commit dialog shows now, the person picking `files` (all, unsaid). */
export const looked = (
  quark: Code,
  at: { threadId: ThreadId; membershipId: MembershipId },
  files?: readonly string[],
) =>
  Effect.gen(function* () {
    const look = yield* quark.call(gitService.look, at);
    const picked = files ?? look.files.map((file) => file.path);
    const [first, ...rest] = picked;
    if (first === undefined) throw new Error("nothing to pick");
    return {
      look,
      shown: {
        head: look.head,
        branch: look.branch,
        tree: look.tree,
        files: [first, ...rest] as const,
      },
    };
  });

export const API = "https://api.github.com/repos/acme/app";
/** The head GitHub's recorded pull request 15001 is at. */
export const PR_HEAD = "7c981936881a9e27d0a462d5ee9675701c1dfdbd";

/** What GitHub's one background request says of the pull requests it asks of,
 * in their order: each 15001, open at `PR_HEAD`, but for what `each` changes. */
export const briefs = (...each: readonly Readonly<Record<string, unknown>>[]) => ({
  "POST https://api.github.com/graphql#PullRequestBriefs": {
    body: JSON.stringify({
      data: Object.fromEntries(
        each.map((change, at) => {
          const { title, base } = JSON.parse(fixture("github/pull-15001.json"));
          const pullRequest = {
            title,
            state: "OPEN",
            isDraft: false,
            headRefOid: PR_HEAD,
            baseRefName: base.ref,
            mergeable: "MERGEABLE",
            mergeStateStatus: "CLEAN",
            latestOpinionatedReviews: { nodes: [] },
            commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
            ...change,
          };
          return [`p${at}`, { pullRequest }];
        }),
      ),
    }),
  },
});

/** GitHub's recorded answers for reading pull request 15001, as `acme/app`'s:
 * open, at `PR_HEAD`, with `checks` as its check runs' body. */
export const prAnswers = (
  checks: string | { readonly body: string } = "github/checkruns-15001.json",
) => ({
  ...Object.fromEntries(
    Object.entries(JSON.parse(fixture("github/permissions-hand-built.json"))).map(
      ([login, body]) => [
        `${API}/collaborators/${encodeURIComponent(login)}/permission`,
        { body: JSON.stringify(body) },
      ],
    ),
  ),
  [`${API}/pulls/15001`]: "github/pull-15001.json",
  [`${API}/commits/${PR_HEAD}/check-runs?per_page=100`]: checks,
  [`${API}/commits/${PR_HEAD}/status?per_page=100`]: "github/status-15001.json",
  [`${API}/issues/15001/comments?per_page=100`]: "github/issuecomments-15001.json",
  [`${API}/pulls/15001/comments?per_page=100`]: "github/reviewcomments-15001.json",
  [`${API}/pulls/15001/reviews?per_page=100`]: "github/reviews-15001.json",
  ...briefs({}),
  // What the signed-in account may do with it, read before a write.
  "POST https://api.github.com/graphql#ViewerPermissions":
    "github/viewer-permissions-hand-built.json",
  // What a merge or an update reads just before it acts: its head, and whether a queue takes it.
  "POST https://api.github.com/graphql#PullRequestActionState":
    "github/action-state-15001-hand-built.json",
});

/** Pull request 15001 as GitHub answers once it merged. */
export const mergedPull = () => ({
  body: JSON.stringify({
    ...JSON.parse(fixture("github/pull-15001.json")),
    state: "closed",
    merged: true,
  }),
});

/** An agent's call that succeeds, under `startQuark`: its answer attaches the
 * thread's gluon last, which only `runQuark` carries (through main), so the
 * test reads what it did from its effects. Any other defect stays one. */
export const acted = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.catchDefect(Effect.asVoid(call), (defect) =>
    defect instanceof Error && defect.message.startsWith("Test Call.attach")
      ? Effect.void
      : Effect.die(defect),
  );
