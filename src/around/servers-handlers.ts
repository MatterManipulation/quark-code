// A thread's dev servers, served: a window reading them shows the thread to
// the one look; Open makes a tab of Browser's for the page, its window left
// where it was, and the thread holds it beside it (`Holds`).
import { browser } from "@matter/browser/browser";
import { DependencyUnavailable } from "@matter/sdk";
import { implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Git } from "../domain/git/git.ts";
import type { Trust } from "../domain/trust.ts";
import { previewUrl, readCommands } from "../domain/worktrees/commands.ts";
import type { RepositoryId } from "../stored/ids.ts";
import { Paths } from "../stored/paths.ts";
import { MembershipNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { Holds } from "./holds.ts";
import { Servers } from "./servers.ts";
import { NO_SERVERS, serversService } from "./servers-service.ts";

export const serversHandlers = Effect.gen(function* () {
  const servers = yield* Servers;
  const threads = yield* Threads;
  const paths = yield* Paths;
  const pages = yield* browser.v1;
  const holds = yield* Holds;
  const reading = yield* Effect.context<Git | Trust>();
  // Matter says when Browser comes and goes: the rows follow, never asking.
  const standing = yield* State.memory(serversService.browser, "unavailable");
  yield* pages.availability.pipe(
    Stream.runForEach((now) => standing.set(now)),
    Effect.forkScoped,
  );

  /** What Open shows for a worktree: the repository's preview address where
   * its trusted `code.json` names one, else the server's own page. */
  const addressOf = (repository: RepositoryId, port: number) =>
    Effect.gen(function* () {
      const own = `http://localhost:${port}`;
      const commands = yield* readCommands(repository, paths.clone(repository)).pipe(
        Effect.provide(reading),
      );
      return commands.kind === "trusted" && commands.commands.preview !== undefined
        ? previewUrl(commands.commands.preview, port)
        : own;
    }).pipe(
      // What can't be read opens the server's own page.
      Effect.catchCause(() => Effect.succeed(`http://localhost:${port}`)),
    );

  return implement(serversService, {
    // Shown from its first reader to its last; the one look feeds it meanwhile.
    servers: Effect.fn(function* ({ threadId }) {
      yield* threads.find(threadId);
      const state = yield* State.memory(serversService.servers, NO_SERVERS);
      yield* servers.shown(threadId, state);
      return { state };
    }),
    browser: standing,
    openServer: Effect.fn(function* ({ threadId, membershipId }) {
      const thread = yield* threads.find(threadId);
      const membership = thread.repositories.find((each) => each.id === membershipId);
      if (membership === undefined || membership.worktree._tag !== "present")
        return yield* new MembershipNotFound();
      const address = yield* addressOf(membership.repositoryId, membership.worktree.port);
      return yield* holds.open(threadId, address).pipe(
        Effect.map((gluon) => ({ address, gluon })),
        // Without Browser the window opens it in the system's browser.
        Effect.catchIf(
          (failure): failure is DependencyUnavailable => failure instanceof DependencyUnavailable,
          () => Effect.succeed({ address, gluon: null }),
        ),
      );
    }),
  });
});
