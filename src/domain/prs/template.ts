// A repository's pull request template, where GitHub looks for one (names in
// any case): `.github/`, the root, `docs/`, then a `PULL_REQUEST_TEMPLATE`
// folder in those holding exactly one Markdown file. Bitbucket has no
// template file of its own, so a Bitbucket repository follows the same file.
// Several templates in a folder are a choice GitHub asks the person to make
// by link: Code follows none of them.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Caught } from "../coded.ts";
import { TemplateUnreadable } from "./failures.ts";

const PLACES = [".github", "", "docs"] as const;
const FILE = "pull_request_template.md";
const FOLDER = "pull_request_template";
/** A template longer than this isn't one Code hands a writer. */
const MAX_BYTES = 64 * 1024;

const isMissing = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

/** `io` at `path`, `missing` when nothing is there, any other failure coded. */
const attempt = <A>(path: string, io: Effect.Effect<A, Caught>, missing: A) =>
  io.pipe(
    Effect.catch(({ cause }) =>
      isMissing(cause)
        ? Effect.succeed(missing)
        : Effect.fail(new TemplateUnreadable({ path, cause })),
    ),
  );

/** The entries of `folder` by lowercased name; none when it isn't there. */
const entries = (folder: string) =>
  attempt(
    folder,
    Effect.tryPromise({
      try: () => readdir(folder, { withFileTypes: true }),
      catch: (cause) => new Caught({ cause }),
    }),
    [],
  ).pipe(Effect.map((found) => new Map(found.map((entry) => [entry.name.toLowerCase(), entry]))));

const read = (path: string) =>
  attempt<string>(
    path,
    Effect.tryPromise({
      try: () => readFile(path, "utf8"),
      catch: (cause) => new Caught({ cause }),
    }),
    "",
  ).pipe(
    Effect.map((text) =>
      Buffer.byteLength(text) <= MAX_BYTES && text.trim() ? Option.some(text) : Option.none(),
    ),
  );

/** The template's text in the worktree at `root`, or none. */
export const prTemplate = (
  root: string,
): Effect.Effect<Option.Option<string>, TemplateUnreadable> =>
  Effect.gen(function* () {
    for (const place of PLACES) {
      const folder = join(root, place);
      const found = yield* entries(folder);
      const file = found.get(FILE);
      if (file?.isFile()) {
        const text = yield* read(join(folder, file.name));
        if (Option.isSome(text)) return text;
      }
      const many = found.get(FOLDER);
      if (many?.isDirectory()) {
        const inside = [...(yield* entries(join(folder, many.name))).values()].filter(
          (entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"),
        );
        const [only] = inside;
        if (inside.length === 1 && only) {
          const text = yield* read(join(folder, many.name, only.name));
          if (Option.isSome(text)) return text;
        }
      }
    }
    return Option.none();
  });
