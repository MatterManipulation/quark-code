// What only a repository's clone holds, as Remove's and Clone again's cards
// show it and their yes is bound to: each local branch's commits its remote
// doesn't have (all of them for a repository made here, which has none), the
// stashes, commits on no branch that any other ref holds (HEAD, a tag its
// remote doesn't have, a ref of the person's own), and files only the clone
// has (changed, staged, untracked or ignored). One digest of the local refs,
// the stashes, those counts, the status, the index and those files binds the
// card: read again in the repository's turn, any change refuses. A fetch
// changes only remote-tracking refs, which aren't in it.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as Effect from "effect/Effect";
import { Git, RAW_HISTORY, text } from "../domain/git/git.ts";
import { includedPaths } from "../domain/worktrees/include.ts";
import { pathsNamed } from "../paths-named.ts";
import { StoreFailed } from "../stored/failures.ts";
import type { Repository } from "../stored/repositories.ts";
import { filesRead, TooMuchToRead } from "../threads/folder.ts";
import { count as plural } from "../threads/worktree-words.ts";
import { CloneTooLarge } from "./service.ts";

/** The paths `git status -z` names, a rename's old path left out, with
 * whether each is still there to read (a deletion isn't). */
const statusPaths = (status: string) => {
  const entries = status.split("\0");
  const paths: { path: string; there: boolean }[] = [];
  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at] ?? "";
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    paths.push({ path: entry.slice(3).replace(/\/$/, ""), there: !code.includes("D") });
    if (code[0] === "R" || code[0] === "C") at += 1;
  }
  return paths;
};

/** One row of Remove's card. */
export interface OnlyHereRow {
  readonly label: string;
  readonly value: string;
  readonly warn: true;
}

export interface OnlyHere {
  readonly rows: readonly OnlyHereRow[];
  readonly digest: string;
  /** The branches with commits of the person's own, which Clone again
   * never discards: it refuses. */
  readonly branches: readonly string[];
  /** A branch is at `fromOrigin` and no remote holds it any more: the
   * remote's branch was rewritten under a clone holding nothing of its own. */
  readonly rewritten: boolean;
  /** The commits on no branch that the remote holds by a tag. */
  readonly kept: readonly string[];
}

/** How long the person's card waits for a remote that doesn't answer. */
const REMOTE_WAIT = "5 seconds";

/** As many commits as fit one command line on Windows. */
const MOST_KEPT = 500;

/** Every local ref but the stash (counted apart) and the remotes': HEAD, tags,
 * refs of the person's own. */
const OFF_BRANCH = [
  "--exclude=refs/stash",
  "--exclude=refs/remotes/*",
  "--all",
  "--not",
  "--branches",
  "--remotes",
];

/** The commits on no branch that the remote holds by a tag, as a release whose
 * branch was deleted: they aren't only here. The remote is asked only when
 * there are such commits. What it doesn't say, or is past `MOST_KEPT`, is
 * counted as only here. */
const keptByTags = (repository: Repository, clone: string) =>
  Effect.gen(function* () {
    if (repository.source._tag === "created") return [];
    const git = yield* Git;
    const call = { cwd: clone, repository: repository.id } as const;
    const loose = yield* git.run(["rev-list", ...OFF_BRANCH, "--"], {
      ...call,
      kind: "read",
      env: RAW_HISTORY,
      ok: [128],
    });
    const commits = text(loose.stdout).split("\n").filter(Boolean);
    if (commits.length === 0) return [];
    const tags = yield* git
      .read(["ls-remote", "--tags", "origin"], { ...call, kind: "fetch" })
      .pipe(
        Effect.timeout(REMOTE_WAIT),
        Effect.catch(() => Effect.succeed("")),
      );
    const there = new Set(tags.split("\n").map((line) => line.split("\t")[0]));
    return commits.filter((commit) => there.has(commit)).slice(0, MOST_KEPT);
  });

/** Those of the card's `kept` that the remote still holds, asked after the
 * yes: it may have dropped a tag meanwhile, and the card said nothing of its
 * commits. One it no longer holds, or doesn't answer for, counts as only here
 * at the last check, which then refuses. */
export const stillKept = (repository: Repository, clone: string, kept: readonly string[]) =>
  kept.length === 0
    ? Effect.succeed(kept)
    : Effect.map(keptByTags(repository, clone), (now) =>
        kept.filter((commit) => now.includes(commit)),
      );

/** Whether the `fresh` clone has each of the card's `kept` on a ref: the remote
 * may have dropped a tag since. The commit alone isn't enough, as a clone from
 * a folder copies what no ref holds, and Git deletes that later. */
export const holds = (fresh: string, kept: readonly string[]) =>
  Effect.gen(function* () {
    if (kept.length === 0) return true;
    const missing = yield* (yield* Git).run(
      ["rev-list", "--max-count=1", ...kept, "--not", "--all", "--"],
      // 128: a commit isn't there at all.
      { cwd: fresh, repository: null, ok: [128] },
    );
    return missing.code === 0 && missing.stdout.length === 0;
  });

/** What only `clone` holds; none for a clone never made. A branch at
 * `fromOrigin` (the sync record's: a commit Code saw inside the remote's
 * branch) holds only what came from the remote, so it is never listed as
 * the person's, as Clone again's own guard lets it through. For Clone
 * again (`replacing`), the files `.worktreeinclude` takes into the fresh
 * clone aren't listed as lost, though the digest still binds them. The remote
 * is asked before the look, which checks the clone's settings once for all it
 * reads. The last check is given `kept`, so it waits for no remote. */
export const onlyHere = (
  repository: Repository,
  clone: string,
  {
    fromOrigin,
    replacing = false,
    kept: known,
  }: {
    readonly fromOrigin?: string | undefined;
    readonly replacing?: boolean;
    readonly kept?: readonly string[];
  } = {},
) =>
  Effect.gen(function* () {
    if (!existsSync(clone))
      return {
        rows: [],
        digest: "none",
        branches: [],
        rewritten: false,
        kept: [],
      } satisfies OnlyHere;
    const kept = known ?? (yield* keptByTags(repository, clone));
    const git = yield* Git;
    return yield* git.inLook(
      Effect.gen(function* () {
        const call = { cwd: clone, repository: repository.id, kind: "read" } as const;
        const read = (args: readonly string[]) => git.read(args, call);
        /** A count Git gives, none where the ref isn't there (exit 128); read
         * with no replace ref or graft, which could hide a commit only here. */
        const count = (args: readonly string[]) =>
          Effect.map(git.run(args, { ...call, env: RAW_HISTORY, ok: [128] }), (ran) =>
            ran.code === 0 ? Number(text(ran.stdout).trim()) : 0,
          );
        const made = repository.source._tag === "created";
        const carried = replacing ? (yield* includedPaths(repository.id, clone)).paths : [];
        const refs = (yield* read(["for-each-ref", "--format=%(objectname) %(refname)"]))
          .split("\n")
          .filter((line) => line !== "" && !line.split(" ")[1]?.startsWith("refs/remotes/"));
        const branches = refs.flatMap((line) => {
          const [tip = "", ref = ""] = line.split(" ");
          return ref.startsWith("refs/heads/") ? [{ ref, tip }] : [];
        });
        const branchCounts = yield* Effect.forEach(
          branches,
          ({ ref, tip }) =>
            count(["rev-list", "--count", ref, "--not", "--remotes", "--"]).pipe(
              Effect.map((ahead) => ({ ref, tip, ahead })),
            ),
          { concurrency: 4 },
        );
        const rows: OnlyHereRow[] = [];
        const counts: string[] = [];
        const own: string[] = [];
        let rewritten = false;
        for (const { ref, tip, ahead } of branchCounts) {
          counts.push(`${ref} ${ahead}`);
          if (tip === fromOrigin) {
            rewritten ||= ahead > 0;
            continue;
          }
          if (ahead === 0) continue;
          const name = ref.slice("refs/heads/".length);
          own.push(name);
          rows.push({
            label: name,
            value: made ? plural(ahead, "commit") : `${plural(ahead, "commit")} not on its remote`,
            warn: true,
          });
        }
        const stashes = refs.some((line) => line.endsWith(" refs/stash"))
          ? yield* read(["rev-list", "--walk-reflogs", "refs/stash", "--"])
          : "";
        const stashCount = stashes.split("\n").filter(Boolean).length;
        if (stashCount > 0)
          rows.push({
            label: "Stashes",
            value: plural(stashCount, "stash", "stashes"),
            warn: true,
          });
        const loose = yield* count(["rev-list", "--count", ...OFF_BRANCH, ...kept, "--"]);
        if (loose > 0)
          rows.push({ label: "On no branch", value: plural(loose, "commit"), warn: true });
        // Files only the clone has, changed, untracked or ignored (a .env its
        // worktrees copy): named, and read as Delete reads a folder.
        const status = yield* read([
          "status",
          "--porcelain=v1",
          "-z",
          "--untracked-files=all",
          "--ignored=matching",
        ]);
        const changed = statusPaths(status);
        const files = yield* filesRead(
          clone,
          changed.filter((each) => each.there).map((each) => each.path),
        ).pipe(
          Effect.mapError(({ cause }) =>
            cause instanceof TooMuchToRead
              ? new CloneTooLarge({ folder: clone })
              : new StoreFailed({ reason: "disk", cause }),
          ),
        );
        const lost = changed.map((each) => each.path).filter((path) => !carried.includes(path));
        if (lost.length > 0)
          rows.push({ label: "Only in the clone", value: pathsNamed(lost), warn: true });
        const index = yield* read(["ls-files", "--stage", "-z"]);
        const head = yield* git.run(["rev-parse", "--verify", "--quiet", "HEAD"], {
          ...call,
          ok: [1, 128],
        });
        const digest = createHash("sha256")
          .update(
            [
              ...refs,
              ...counts,
              stashes,
              `loose ${loose}`,
              `HEAD ${text(head.stdout).trim()}`,
              status,
              index,
              files.digest,
            ].join("\n"),
          )
          .digest("hex");
        return { rows, digest, branches: own, rewritten, kept } satisfies OnlyHere;
      }),
    );
  });
