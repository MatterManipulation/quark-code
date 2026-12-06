// Open in, served: the place a thread opens at comes from Code's one mapping
// of ids to folders, never from the window.
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { callLine, implement, type Settings } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { describedPath } from "../described-path.ts";
import { Caught } from "../domain/coded.ts";
import { Git } from "../domain/git/git.ts";
import { hostName, hostRepoOf } from "../domain/hosts/repo.ts";
import type { Trust } from "../domain/trust.ts";
import { previewUrl, readCommands } from "../domain/worktrees/commands.ts";
import { Repositories } from "../repositories/repositories.ts";
import { reviewThread } from "../review/caller.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import { realInside } from "../threads/folder.ts";
import { MembershipNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { threadForDescription } from "../threads/tool-thread.ts";
import { EDITORS } from "./editors.ts";
import { EditorNotChosen } from "./errors.ts";
import { openedInEditor } from "./open-file.ts";
import { OpenIn } from "./open-in.ts";
import { FileGone, FileOutside, FolderGone, type OpenTargets, openInService } from "./service.ts";

const segments = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** A host repository's page, at `branch` when it has one. */
export const pageOf = (
  base: string,
  host: "github.com" | "bitbucket.org",
  branch: string | null,
) =>
  branch === null ? base : `${base}/${host === "github.com" ? "tree" : "src"}/${segments(branch)}`;

export const openInHandlers = Effect.gen(function* () {
  const threads = yield* Threads;
  const repositories = yield* Repositories;
  const paths = yield* Paths;
  const git = yield* Git;
  const openIn = yield* OpenIn;
  const own = yield* Effect.context<OpenIn | Settings>();
  const reading = yield* Effect.context<Git | Trust>();

  /** The named worktree's preview page, from its repository's trusted commands. */
  const previewOf = (thread: Thread, membershipId: MembershipId | null) =>
    Effect.gen(function* () {
      const named = thread.repositories.find((each) => each.id === membershipId);
      if (named === undefined || named.worktree._tag !== "present") return null;
      const commands = yield* readCommands(
        named.repositoryId,
        paths.clone(named.repositoryId),
      ).pipe(Effect.provide(reading));
      return commands.kind === "trusted" && commands.commands.preview !== undefined
        ? previewUrl(commands.commands.preview, named.worktree.port)
        : null;
    }).pipe(
      // What can't be read offers no preview; the rest of Open in still works.
      Effect.catchCause((cause) =>
        Effect.as(
          Effect.logWarning("Open in couldn't read the repository's commands", cause),
          null,
        ),
      ),
    );

  /** The exact named worktree, or the thread's folder when none is named.
   * A missing worktree never substitutes a different folder. */
  const folderOf = (thread: Thread, membershipId: MembershipId | null) =>
    Effect.gen(function* () {
      if (membershipId === null) return paths.thread(thread.id);
      const named = thread.repositories.find((each) => each.id === membershipId);
      if (named === undefined) return yield* new MembershipNotFound();
      const worktree = paths.worktree(thread.id, named.folder);
      if (named.worktree._tag !== "present" || !(yield* exists(worktree)))
        return yield* new FolderGone();
      return worktree;
    });

  /** The repository's page on its host: the membership's branch once
   * pushed, else the repository's own. None off the two hosts. */
  const page = (membership: Membership, repository: Repository) =>
    Effect.gen(function* () {
      if (repository.source._tag !== "remote") return [];
      const repo = hostRepoOf(repository.source.url);
      if (Option.isNone(repo)) return [];
      const { host, owner, name } = repo.value;
      const base = `https://${host}/${owner}/${name}`;
      const branch = membership.worktree._tag === "planned" ? null : membership.worktree.branch;
      // A branch the host has is one the clone has fetched or pushed; what
      // can't be read links the repository's own page.
      const pushed =
        branch !== null &&
        (yield* git
          .read(["for-each-ref", "--format=%(refname)", `refs/remotes/origin/${branch}`], {
            cwd: paths.clone(repository.id),
            repository: repository.id,
          })
          .pipe(Effect.orElseSucceed(() => ""))) !== "";
      return [
        {
          repository: repository.title,
          host: hostName(host),
          url: pageOf(base, host, pushed ? branch : null),
        },
      ];
    });

  const found = (threadId: ThreadId, membershipId: MembershipId | null) =>
    Effect.flatMap(threads.find(threadId), (thread) =>
      Effect.map(folderOf(thread, membershipId), (folder) => ({ thread, folder })),
    );

  const openFile = Effect.fn(function* ({
    threadId,
    membershipId,
    path,
    line,
    column,
    editor,
    openFolderIfMissing,
    inFiles,
  }: typeof openInService.openFile.input.Type & { readonly editor?: string }) {
    const { folder } = yield* found(threadId, membershipId);
    // The one inside-the-folder rule, by real path, as Files reads the
    // folder: a link leading outside opens nothing. The editor reads the
    // file after Code's looks, which no look of Code's can follow.
    // A path in full (an agent's answer names one) is read from the folder,
    // so a path elsewhere leads out of it and is refused by the same rule.
    const asked = isAbsolute(path) ? relative(folder, path) : path;
    const at = yield* realInside(
      folder,
      asked,
      Effect.fn(function* (real) {
        // Where it is from the folder, as Files names it.
        const home = yield* Effect.tryPromise({
          try: () => realpath(folder),
          catch: (cause) => new Caught({ cause }),
        });
        return relative(home, real).split(sep).join("/");
      }),
    ).pipe(Effect.catch(() => Effect.succeed("unreadable" as const)));
    if (at === "outside") return yield* new FileOutside({ path });
    if (at === "gone" || at === "unreadable") {
      if (!(yield* exists(folder))) return yield* new FolderGone();
      if (at !== "gone" || openFolderIfMissing !== true) return yield* new FileGone({ path });
    }
    const create = at === "gone" ? { create: true as const } : {};
    const file = typeof at === "object" ? at.real : folder;
    const place = typeof at === "object" ? at.value : "";
    // Asked for Files alone: no editor opens on this computer's screen.
    if (inFiles === true) return { opened: false, path: file, place, ...create };
    // None chosen: the window shows it in the thread's Files.
    return yield* (
      editor === undefined
        ? openedInEditor({ path: file, line, column })
        : openIn.open(editor, { path: file, line, column })
    ).pipe(
      Effect.as({ opened: true, path: file, place, ...create }),
      Effect.catchTag("EDITOR_NOT_CHOSEN", () =>
        Effect.succeed({ opened: false, path: file, place, ...create }),
      ),
      Effect.provide(own),
    );
  });

  return implement(
    openInService,
    {
      targets: Effect.fn(function* ({ threadId, membershipId }) {
        const { thread, folder } = yield* found(threadId, membershipId);
        const known = yield* repositories.all;
        const [editors, pages, preview, reached] = yield* Effect.all([
          openIn.editors,
          Effect.forEach(thread.repositories, (membership) => {
            const repository = known.find((each) => each.id === membership.repositoryId);
            return repository === undefined ? Effect.succeed([]) : page(membership, repository);
          }),
          previewOf(thread, membershipId),
          openIn.reached,
        ]);
        return {
          folder,
          files: openIn.files,
          editors: editors.map(({ id, name }) => ({ id, name })),
          pages: pages.flat(),
          preview,
          reached,
        } satisfies OpenTargets;
      }),
      openInEditor: Effect.fn(function* ({ threadId, membershipId, editor, path, line, column }) {
        const thread = yield* reviewThread(threadId).pipe(Effect.provideService(Threads, threads));
        if (path !== undefined) {
          const result = yield* openFile({
            threadId: thread.id,
            membershipId: membershipId ?? null,
            path,
            line,
            column,
            editor,
          });
          if (!result.opened) return yield* new EditorNotChosen();
        } else {
          const { folder } = yield* found(thread.id, membershipId ?? null);
          if (!(yield* exists(folder))) return yield* new FolderGone();
          if (editor === undefined)
            yield* openedInEditor({ path: folder }).pipe(Effect.provide(own));
          else yield* openIn.open(editor, { path: folder });
        }
      }),
      openFile,
    },
    {
      describe: {
        openInEditor: ({ threadId, membershipId, editor, path, line, column }, { ownAgent }) =>
          Effect.gen(function* () {
            const thread = yield* threadForDescription(threads, threadId, ownAgent);
            if (thread === undefined) return undefined;
            const named =
              membershipId == null
                ? undefined
                : thread.repositories.find((each) => each.id === membershipId);
            if (membershipId != null && named === undefined) return undefined;
            const app =
              editor === undefined
                ? "the editor"
                : EDITORS.find((each) => each.id === editor)?.name;
            if (app === undefined) return undefined;
            const folder =
              named === undefined
                ? paths.thread(thread.id)
                : paths.worktree(thread.id, named.folder);
            if (named?.worktree._tag === "planned") return undefined;
            const target =
              named === undefined
                ? thread.title
                : `${(yield* repositories.find(named.repositoryId)).title} · ${named.worktree.branch}`;
            if (path !== undefined) {
              const place = describedPath(path, folder);
              const at =
                line === undefined ? "" : `:${line}${column === undefined ? "" : `:${column}`}`;
              return place === undefined
                ? undefined
                : callLine`Open ${place}${at} in ${app} for ${target}`;
            }
            return named === undefined
              ? callLine`Open ${thread.title}'s folder in ${app}`
              : callLine`Open ${target} in ${app}`;
          }).pipe(Effect.catchTag("REPOSITORY_NOT_FOUND", () => Effect.succeed(undefined))),
      },
    },
  );
});
