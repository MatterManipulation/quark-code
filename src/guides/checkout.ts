// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/pullRequest/PullRequestReviewGuideService.ts (`checkoutHead`, `readChange`).
//
// The writer's checkout: the pull request's head in Code's clone, as origin
// had it at the fetch just made, and its base as origin's branch there. T3
// fetches the base, the head commit, the head branch and the host's head ref
// into the project's own checkout; Code's clone is fetched by its one lane,
// again when the head isn't in it yet, which brings origin's branches, so a
// head no branch of origin has (a fork's) isn't found.
import * as Effect from "effect/Effect";
import { Git, text } from "../domain/git/git.ts";
import { parseReviewGuideChange } from "./normalize.ts";
import { GuideFailed } from "./service.ts";

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,64}$/;
// Override user diff prefixes so the parser can find headers.
const PATCH_RENDER_PREFIX_ARGS = ["--src-prefix=a/", "--dst-prefix=b/"] as const;
/** What a change's patch may take: T3's `maxOutputBytes`. */
const CHANGE_BYTES = 64 * 1024 * 1024;

const failed = (detail: string) => new GuideFailed({ reason: detail });

/** The commit `revision` names in the clone, if it names one. */
const commitOf = (repository: string, cwd: string, revision: string) =>
  Effect.gen(function* () {
    const ran = yield* (yield* Git).run(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`],
      { cwd, repository, ok: [1] },
    );
    return ran.code === 0 ? text(ran.stdout).trim() : null;
  });

/** The full commit of the head the host reported for #`number`: in the
 * clone as it is, else after `fetch`, a fetch of the clone now. */
export const headCommit = Effect.fn("Guides.headCommit")(function* <E>(input: {
  readonly repository: string;
  readonly clone: string;
  readonly number: number;
  readonly head: string;
  readonly fetch: Effect.Effect<void, E>;
}) {
  const sha = input.head.toLowerCase();
  if (!COMMIT_HASH_PATTERN.test(sha))
    return yield* failed(
      `The host reported a head for #${input.number} that is not a commit hash.`,
    );
  const commit =
    (yield* commitOf(input.repository, input.clone, sha)) ??
    (yield* Effect.andThen(input.fetch, commitOf(input.repository, input.clone, sha)));
  if (commit === null)
    return yield* failed(
      `Could not find head ${sha} of #${input.number}. Code's clone has the branches of the repository's origin, and no branch there has it: a pull request from a fork has its head in another repository.`,
    );
  // rev-parse prefers same-named branches/tags over short hashes.
  if (!commit.startsWith(sha))
    return yield* failed(`${sha} names ${commit} here, a branch or tag rather than the commit.`);
  return commit;
});

/** The commit origin's `branch` is at in the clone. */
export const baseTip = Effect.fn("Guides.baseTip")(function* (input: {
  readonly repository: string;
  readonly clone: string;
  readonly branch: string;
}) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      // Reject invalid branch names and refspec operators before reading host-provided names.
      const valid = yield* git.run(["check-ref-format", "--branch", input.branch], {
        cwd: input.clone,
        repository: input.repository,
        ok: [1, 128],
      });
      if (valid.code !== 0 || input.branch.startsWith("+") || input.branch.includes(":"))
        return yield* failed("The pull request's base branch name is not one git can fetch.");
      const tip = yield* commitOf(
        input.repository,
        input.clone,
        `refs/remotes/origin/${input.branch}`,
      );
      if (tip === null)
        return yield* failed(
          `Code's clone has no branch ${input.branch} from the repository's origin.`,
        );
      return tip;
    }),
  );
});

/** Where `head`'s history meets `base`'s, read in the clone or checkout. */
export const mergeBase = (repository: string, cwd: string, base: string, head = "HEAD") =>
  Effect.gen(function* () {
    const out = yield* (yield* Git).read(["merge-base", base, head], {
      cwd,
      repository,
    });
    return out.trim();
  });

/** The files and hunks of `base...HEAD`, as the normaliser reads them. */
export const readChange = Effect.fn("Guides.readChange")(function* (
  repository: string,
  checkout: string,
  base: string,
) {
  const git = yield* Git;
  const diff = (args: ReadonlyArray<string>) =>
    git.read(
      [
        "-c",
        "core.quotePath=false",
        "diff",
        ...PATCH_RENDER_PREFIX_ARGS,
        ...args,
        `${base}...HEAD`,
      ],
      { cwd: checkout, repository, limit: CHANGE_BYTES },
    );
  const [nameOnly, patch] = yield* git.listingOnce(
    Effect.all(
      [
        diff(["--name-only", "-z"]),
        diff(["--unified=0", "--no-color", "--no-ext-diff", "--no-textconv"]),
      ],
      { concurrency: "unbounded" },
    ),
  );
  return parseReviewGuideChange(nameOnly, patch);
});
