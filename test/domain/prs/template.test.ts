import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { prTemplate } from "../../../src/domain/prs/template.ts";

/** A worktree holding `files`, removed with the test's scope. */
const worktree = (files: Record<string, string>) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const root = await mkdtemp(join(tmpdir(), "code-template-"));
      for (const [path, text] of Object.entries(files)) {
        await mkdir(join(root, path, ".."), { recursive: true });
        await writeFile(join(root, path), text);
      }
      return root;
    }),
    (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
  );

describe("A repository's pull request template", () => {
  it.effect("is found where GitHub looks, .github first, in any case", () =>
    Effect.gen(function* () {
      const root = yield* worktree({
        "docs/pull_request_template.md": "docs",
        ".github/PULL_REQUEST_TEMPLATE.md": "## Why\n",
      });
      assert.deepStrictEqual(yield* prTemplate(root), Option.some("## Why\n"));
    }).pipe(Effect.scoped),
  );

  it.effect("is the one file of a template folder, and none when the folder offers several", () =>
    Effect.gen(function* () {
      const one = yield* worktree({ ".github/PULL_REQUEST_TEMPLATE/default.md": "one" });
      assert.deepStrictEqual(yield* prTemplate(one), Option.some("one"));
      const several = yield* worktree({
        ".github/PULL_REQUEST_TEMPLATE/bug.md": "bug",
        ".github/PULL_REQUEST_TEMPLATE/feature.md": "feature",
      });
      assert.isTrue(Option.isNone(yield* prTemplate(several)));
    }).pipe(Effect.scoped),
  );

  it.effect("is none in a repository without one, an empty one included", () =>
    Effect.gen(function* () {
      const root = yield* worktree({ "README.md": "hi", "pull_request_template.md": "  \n" });
      assert.isTrue(Option.isNone(yield* prTemplate(root)));
    }).pipe(Effect.scoped),
  );
});
