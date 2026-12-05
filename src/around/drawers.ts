// The one owner of `thread_terminals`: each thread's terminal drawer as the
// person left it, and the terminal Terminal opened for it. A terminal is
// opened only on the person's ask to show it (`show`), in the worktree of the
// repository the thread's details card has chosen (`Chosen`), and Code keeps its id
// with that worktree: shown again while Terminal has it, opened anew once
// Matter says it is gone. Back on a worktree whose terminal it held earlier
// this run, Code shows that one again; it never ends a terminal, which stays
// in Terminal's list, running. Terminal is optional: Matter's word on
// whether it is there is followed live, and an ask without it fails as
// Matter says (DEPENDENCY_UNAVAILABLE), keeping nothing. The reference is
// Matter's (`Gluons.ref`), kept as it came.
import {
  DependencyUnavailable,
  type GluonGone,
  type GluonRef,
  type MatterFailure,
} from "@matter/sdk";
import { Gluons, type QuarkState, State } from "@matter/sdk/backend";
import { terminal } from "@matter/terminal/terminal";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Chosen } from "../git/chosen.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import { published, type Reading, Store } from "../stored/store.ts";
import { type Drawers as DrawerStates, NEW_DRAWER, type TerminalRow } from "../stored/terminals.ts";
import type { Thread } from "../stored/threads.ts";
import type { ThreadNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { drawerService, TerminalNotOpened } from "./drawer-service.ts";
import { FolderGone } from "./service.ts";

/** The most a terminal's name holds, as Terminal's open takes it. */
const NAME_MOST = 80;

/** Matter's reference to Terminal's terminal `id`, as it came. */
const refOf = (id: string) => Gluons.ref(terminal.v1, "terminal", id);

/** A thread's title as its terminal's name, or none when nothing of it is left. */
export const terminalName = (title: string) =>
  Array.from(title.trim()).slice(0, NAME_MOST).join("").trim() || undefined;

export class Drawers extends Context.Service<
  Drawers,
  {
    readonly state: QuarkState<typeof drawerService.drawers>;
    readonly terminal: QuarkState<typeof drawerService.terminal>;
    readonly set: (
      thread: ThreadId,
      change: { readonly open?: boolean; readonly height?: number },
    ) => Effect.Effect<void, ThreadNotFound | StoreFailed>;
    readonly show: (
      thread: ThreadId,
    ) => Effect.Effect<
      GluonRef,
      | ThreadNotFound
      | FolderGone
      | StoreFailed
      | TerminalNotOpened
      | GluonGone
      | DependencyUnavailable
      | MatterFailure
    >;
  }
>()("@matter/code/Drawers") {
  static readonly layer = Layer.effect(
    Drawers,
    Effect.gen(function* () {
      const store = yield* Store;
      const threads = yield* Threads;
      const paths = yield* Paths;
      const terminals = yield* terminal.v1;
      const chosen = yield* Chosen;
      /** The terminal held earlier this run for each thread's worktree, by
       * `<thread>:<membership>`: back on it, that one is shown again. */
      const earlier = new Map<string, string>();
      const earlierKey = (thread: ThreadId, membership: MembershipId | null) =>
        `${thread}:${membership ?? ""}`;
      const all = store.prepare<[], TerminalRow>("SELECT * FROM thread_terminals");
      const one = store.prepare<[ThreadId], TerminalRow>(
        "SELECT * FROM thread_terminals WHERE thread_id = ?",
      );
      const put = store.prepare<
        [ThreadId, number, number, MembershipId | null, string | null, ThreadId]
      >(
        `INSERT INTO thread_terminals (thread_id, open, height, thread_repository_id, terminal_id)
         SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?)
         ON CONFLICT (thread_id) DO UPDATE SET open = excluded.open, height = excluded.height,
           thread_repository_id = excluded.thread_repository_id, terminal_id = excluded.terminal_id`,
      );
      const rows = (db: Reading): DrawerStates =>
        Object.fromEntries(
          db.all(all).map((row) => [
            row.thread_id,
            {
              open: row.open === 1,
              height: row.height,
              hasTerminal: row.terminal_id !== null,
            },
          ]),
        );
      const { state, change } = yield* published(drawerService.drawers, rows);
      // Matter says when Terminal comes and goes: the drawer follows, never asking.
      const standing = yield* State.memory(drawerService.terminal, "unavailable");
      yield* terminals.availability.pipe(
        Stream.runForEach((now) => standing.set(now)),
        Effect.forkScoped,
      );
      // A thread or membership gone takes or clears its row (the cascade): the copy follows.
      yield* threads.state.changes.pipe(
        Stream.runForEach(() => change(() => undefined).pipe(Effect.ignore)),
        Effect.forkScoped,
      );

      /** The thread's row as kept, or a new drawer's. */
      const rowOf = (thread: ThreadId) =>
        Effect.map(
          store.read((db) => db.get(one, thread)),
          (row) => ({
            open: row === undefined ? NEW_DRAWER.open : row.open === 1,
            height: row?.height ?? NEW_DRAWER.height,
            membership: row?.thread_repository_id ?? null,
            terminal: row?.terminal_id ?? null,
          }),
        );
      type Kept = Effect.Success<ReturnType<typeof rowOf>>;
      const keep = (thread: ThreadId, kept: Kept) =>
        change((db) =>
          db.run(
            put,
            thread,
            kept.open ? 1 : 0,
            kept.height,
            kept.membership,
            kept.terminal,
            thread,
          ),
        );

      /** The worktree the drawer is in, as the details card's: the chosen one while
       * it is there, else the first that is; null for a thread with none. */
      const worktreeOf = (thread: Thread) =>
        Effect.gen(function* () {
          if (thread.repositories.length === 0) return null;
          const present = thread.repositories.filter((each) => each.worktree._tag === "present");
          const kept = yield* chosen.of(thread.id);
          const membership = present.find((each) => each.id === kept) ?? present[0];
          if (membership === undefined) return yield* new FolderGone();
          return membership.id;
        });
      const membershipOf = (thread: Thread, id: MembershipId) =>
        thread.repositories.find((each) => each.id === id);
      /** Where a terminal in `membership` opens (its worktree's folder, named
       * on its row); the thread's folder for none. */
      const folderOf = (thread: Thread, membership: MembershipId | null) =>
        Effect.gen(function* () {
          const named = membership === null ? undefined : membershipOf(thread, membership);
          if (membership !== null && named === undefined) return yield* new FolderGone();
          const folder =
            named === undefined ? paths.thread(thread.id) : paths.worktree(thread.id, named.folder);
          if (!(yield* exists(folder))) return yield* new FolderGone();
          return folder;
        });
      /** Matter's reference to a terminal while Terminal has it. */
      const held = (id: string) =>
        ref(id).pipe(
          Effect.map((gluon): GluonRef | undefined => gluon),
          // One Terminal no longer has is opened anew, on this ask.
          Effect.catchTag("GLUON_GONE", () => Effect.succeed(undefined)),
        );

      const services = yield* Effect.context<Effect.Services<ReturnType<typeof refOf>>>();
      const ref = (id: string) => refOf(id).pipe(Effect.provide(services));

      // One ask at a time: two quick ones mustn't open two terminals for a
      // thread; a repository chosen while one opens gets its own on the next.
      const oneAtATime = yield* Semaphore.make(1);

      return Drawers.of({
        state,
        terminal: standing,
        set: (id, { open, height }) =>
          Effect.gen(function* () {
            yield* threads.find(id);
            const kept = yield* rowOf(id);
            yield* keep(id, { ...kept, open: open ?? kept.open, height: height ?? kept.height });
          }),
        show: (id) =>
          Effect.gen(function* () {
            const thread = yield* threads.find(id);
            const membership = yield* worktreeOf(thread);
            const kept = yield* rowOf(id);
            if (kept.terminal !== null) {
              if (kept.membership === membership) {
                const gluon = yield* held(kept.terminal);
                if (gluon !== undefined) return gluon;
              } else earlier.set(earlierKey(id, kept.membership), kept.terminal);
            }
            const before = earlier.get(earlierKey(id, membership));
            if (before !== undefined) {
              const gluon = yield* held(before);
              if (gluon !== undefined) {
                yield* keep(id, { ...(yield* rowOf(id)), membership, terminal: before });
                return gluon;
              }
            }
            const folder = yield* folderOf(thread, membership);
            const name = terminalName(thread.title);
            const opened = yield* terminals
              .open({ cwd: folder, show: false, ...(name ? { name } : {}) })
              .pipe(
                // Matter's own failure as it is; Terminal's in its words.
                Effect.catch((failure) =>
                  Effect.fail(
                    failure instanceof DependencyUnavailable
                      ? failure
                      : new TerminalNotOpened({ said: failure.message }),
                  ),
                ),
              );
            yield* keep(id, { ...(yield* rowOf(id)), membership, terminal: opened.id });
            earlier.set(earlierKey(id, membership), opened.id);
            return yield* ref(opened.id);
          }).pipe(oneAtATime.withPermit),
      });
    }),
  );
}
