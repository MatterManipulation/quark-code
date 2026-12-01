// An agent's viewed marks on Bitbucket are Code's own, each with the file's
// revision at the head the card showed: a deleted file's is none, kept as
// none, and nothing is read again after the person's yes but the head. A
// press with no revision (the window's, from before) reads the head again.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { prKey } from "../../src/domain/prs/model.ts";
import { prService } from "../../src/prs/service.ts";
import { prToolsService } from "../../src/prs/tools-service.ts";
import { fixture, type Recorded } from "../domain/testing.ts";
import { BITBUCKET_PULLS, withBitbucket } from "../git/git-testing.ts";
import { inStore, threadOf } from "../threads-testing.ts";
import { readUntil, withPrOn } from "./prs-testing.ts";

const OPEN = `${BITBUCKET_PULLS}/5486`;
const HEAD = "732c48f0e4fa";
const DIFF = [
  "diff --git a/gone.txt b/gone.txt",
  "deleted file mode 100644",
  "index 1111111..0000000",
  "--- a/gone.txt",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-gone",
  "diff --git a/kept.txt b/kept.txt",
  "index 2222222..3333333 100644",
  "--- a/kept.txt",
  "+++ b/kept.txt",
  "@@ -1 +1 @@",
  "-old",
  "+new",
  "",
].join("\n");

/** Bitbucket's 5486 open, made by the thread, its diff a deleted file and a changed one. */
const answersOf = (): Record<string, Recorded | string> => ({
  ...Object.fromEntries(
    (
      JSON.parse(fixture("bitbucket/memberships-hand-built.json")) as { user: { uuid: string } }[]
    ).map((each) => [
      `https://api.bitbucket.org/2.0/workspaces/atlassian/members/${encodeURIComponent(each.user.uuid)}`,
      { body: JSON.stringify(each) },
    ]),
  ),
  [`${BITBUCKET_PULLS}?pagelen=1&q=${encodeURIComponent('source.branch.name="code/fix-login" AND state="OPEN"')}`]:
    { body: '{"values":[]}' },
  [`POST ${BITBUCKET_PULLS}`]: "bitbucket/pull-5486.json",
  [OPEN]: "bitbucket/pull-5486.json",
  [`${OPEN}/statuses?pagelen=100`]: "bitbucket/statuses-5486.json",
  [`${OPEN}/comments?pagelen=100`]: "bitbucket/comments-5486.json",
  [`${OPEN}/tasks?pagelen=100`]: "bitbucket/tasks-5486.json",
  [`${OPEN}/mergeability/checks`]: { body: '{"values":[]}' },
  [`https://api.bitbucket.org/2.0/user/workspaces/atlassian/permissions/repositories?q=${encodeURIComponent('repository.full_name="atlassian/aui"')}`]:
    { body: '{"values":[{"permission":"write"}]}' },
  [`https://api.bitbucket.org/2.0/repositories/atlassian/aui/diff/${HEAD}..280d938504e0`]: {
    body: DIFF,
  },
  // The detail's lines and files, read beside it.
  [`https://api.bitbucket.org/2.0/repositories/atlassian/aui/diffstat/${HEAD}..280d938504e0?pagelen=50`]:
    { body: '{"values":[]}' },
});

describe("An agent's viewed marks on Bitbucket", () => {
  it.effect("keep a deleted file's revision as none, reading nothing more for it", () =>
    Effect.gen(function* () {
      const key = prKey({
        repo: { host: "bitbucket.org", owner: "atlassian", name: "aui" },
        number: 5486,
      });
      const { quark, at, sent } = yield* withPrOn(yield* withBitbucket(answersOf()));
      yield* readUntil(quark, (state) => state === "open", key);
      yield* quark.permit("pull-requests", true);
      const own = quark.ownAgent((yield* threadOf(quark, at.threadId)).agentKey);
      /** The pull request's reads while `mark` runs. */
      const reads = (mark: Effect.Effect<unknown, unknown>) =>
        Effect.gen(function* () {
          const before = sent.length;
          yield* mark;
          return sent.slice(before).filter((each) => each.url === OPEN).length;
        });
      const tick = (path: string) =>
        own.call(prToolsService.markPullRequestFilesViewed, {
          ...at,
          head: HEAD,
          files: [path],
          viewed: true,
        });
      // The first mark reads the diff at this head; the lane keeps it after.
      yield* tick("kept.txt");
      // Each mark reads the head now for its card, and once more after the
      // yes; a deleted file's no more than a changed one's.
      assert.strictEqual(yield* reads(tick("kept.txt")), 2);
      assert.strictEqual(yield* reads(tick("gone.txt")), 2);
      // A press that names no revision reads the head again for it, and one
      // that names it doesn't.
      const press = (revision?: string) =>
        quark.call(prService.markViewed, {
          ...at,
          files: [
            { path: "kept.txt", viewed: true, ...(revision === undefined ? {} : { revision }) },
          ],
        });
      assert.strictEqual(yield* reads(press()), 1);
      assert.strictEqual(yield* reads(press("3333333")), 0);
      assert.deepStrictEqual(
        inStore(quark, (db) =>
          db.prepare("SELECT path, revision FROM pr_viewed ORDER BY path").all(),
        ),
        [
          { path: "gone.txt", revision: null },
          { path: "kept.txt", revision: "3333333" },
        ],
      );
    }),
  );
});
