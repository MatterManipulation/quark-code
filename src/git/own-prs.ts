// A pull request the agent opened itself (`gh pr create` in its shell), which
// no act of Code's says: looked for as its turn ends, so its badge, Watch and
// settling don't wait for a window to look. A thread that pushed nothing
// costs no Git process and no request: a push leaves origin's branch in the
// clone's files. What was pushed and has none is asked for through the
// lane, at its pace, and only so often until the next push. A look that
// failed isn't one of those: while a host is limited or out of reach the
// lane's own hold paces them, and one it refused leaves the repository alone.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Agents } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { localGitDir } from "../domain/checkpoints/capture.ts";
import type { HostFailure } from "../domain/hosts/failures.ts";
import { type Host, repoSlug } from "../domain/hosts/repo.ts";
import { READ_GAP } from "../domain/prs/lane.ts";
import type { Worktree } from "../domain/thread.ts";
import { logged } from "../jobs.ts";
import { Connections } from "../repositories/connections.ts";
import { edgesOf } from "../review/points.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import type { Membership } from "../stored/threads.ts";
import { Threads } from "../threads/threads.ts";
import { type gitActs, hostRepo } from "./acts.ts";

/** Looks a host answers for one pushed commit's pull request, at most: two a
 * turn's end, so five turns that go on without a push. A new push starts them
 * again. */
const LOOKS = 10;
/** Looks under way at once at each host, all threads together: many turns that
 * end at once leave the rest of a slow host's places to the person's own reads. */
const AT_ONCE = 2;
/** How long a repository whose host refused a look is left, by every thread:
 * asking again can't help until the person mends the sign-in, or the host
 * itself. A new connection starts afresh. */
const REFUSED_MS = 15 * 60_000;

/** Whether the lane paces asking again by itself: the host gave no answer, so
 * it holds the whole host, or the read was dropped as its sign-in changed. */
const unanswered = ({ _tag }: HostFailure) =>
  _tag === "RATE_LIMITED" || _tag === "HOST_UNREACHABLE" || _tag === "PR_READ_EXPIRED";

/** One of Git's own files; none when it isn't there. */
const fileOf = (path: string) => Effect.promise(() => readFile(path).catch(() => null));

/** The branch the worktree is on now and its commit on origin as last pushed
 * or fetched, read from Git's files: none while detached or not there. */
const pushedFrom = Effect.fnUntraced(function* ({ path, clone }: Pick<Worktree, "path" | "clone">) {
  const [own, shared] = [localGitDir(path), localGitDir(clone)];
  if (own === null || shared === null) return null;
  const head = yield* fileOf(join(own, "HEAD"));
  const branch = head?.toString().match(/^ref: refs\/heads\/(.+)\n/)?.[1];
  if (branch === undefined) return null;
  const ref = `refs/remotes/origin/${branch}`;
  const loose = yield* fileOf(join(shared, ref));
  if (loose !== null) return { branch, commit: loose.toString().trim() };
  // Git packs its refs into one file by itself, often: a line each, the commit first.
  const packed = yield* fileOf(join(shared, "packed-refs"));
  const end = packed?.indexOf(` ${ref}\n`) ?? -1;
  if (packed === null || end === -1) return null;
  return { branch, commit: packed.toString("latin1", packed.lastIndexOf("\n", end) + 1, end) };
});

/** Looks for each thread's own pull requests as its agent's turns end. */
export const ownPrs = Effect.fnUntraced(function* (acts: Effect.Success<typeof gitActs>) {
  const agents = yield* Agents;
  const threads = yield* Threads;
  const connections = yield* Connections;
  /** What each membership was last looked for at, and how often. */
  const looked = new Map<MembershipId, { readonly at: string; readonly looks: number }>();
  /** Until when each repository is left, by the connection it was refused. */
  const refused = new Map<string, number>();
  const scope = yield* Effect.scope;
  const places = {
    "github.com": yield* Semaphore.make(AT_ONCE),
    "bitbucket.org": yield* Semaphore.make(AT_ONCE),
  } satisfies Record<Host, Semaphore.Semaphore>;
  /** Runs `ask` in a place of its host's it holds until it ends: a newer turn's
   * end stops the wait for it, but not the lane's request, which would then be
   * one more. */
  const placed = <A, E, R>(host: Host, ask: Effect.Effect<A, E, R>) =>
    Effect.uninterruptibleMask((restore) =>
      restore(places[host].take(1)).pipe(
        Effect.andThen(Effect.forkIn(Effect.ensuring(ask, places[host].release(1)), scope)),
        Effect.flatMap((running) => restore(Fiber.join(running))),
      ),
    );

  /** Looks for one repository's: whether it is worth another look. */
  const lookFor = Effect.fnUntraced(function* (threadId: ThreadId, membership: Membership) {
    const { id, worktree } = membership;
    if (worktree._tag !== "present") return false;
    const input = { threadId, membershipId: id };
    const there = yield* acts.at(input);
    const repo = hostRepo(there.repository);
    if (repo === null) return false;
    const connection = yield* connections.of(repo.host);
    if (Option.isNone(connection)) return false;
    const pushed = yield* pushedFrom(there.worktree);
    if (pushed === null || (yield* acts.keptFrom(id, pushed.branch)) !== null) return false;
    const at = `${pushed.branch} ${pushed.commit}`;
    const last = looked.get(id);
    const looks = last?.at === at ? last.looks : 0;
    if (looks >= LOOKS) return false;
    // The look goes by the branch the thread's row says: one the agent
    // switched to in its turn is written there first.
    if (pushed.branch !== worktree.branch) yield* acts.readAndKeep(input);
    const asked = `${connection.value.id} ${repoSlug(repo)}`;
    return yield* placed(
      repo.host,
      Effect.gen(function* () {
        // Once in its place: a look it waited behind may have been refused.
        if ((refused.get(asked) ?? 0) > (yield* Clock.currentTimeMillis)) return false;
        looked.set(id, { at, looks: looks + 1 });
        const [failed] = yield* acts.discoverPrs(input);
        if (failed !== undefined) {
          yield* Effect.logInfo("A turn's pull request couldn't be looked for", failed.failure);
          looked.set(id, { at, looks });
          if (!unanswered(failed.failure))
            refused.set(asked, (yield* Clock.currentTimeMillis) + REFUSED_MS);
          return false;
        }
        return (yield* acts.keptFrom(id, pushed.branch)) === null;
      }),
    );
  });

  const look = Effect.fnUntraced(function* (agentKey: string) {
    const thread = yield* threads.findByAgentKey(agentKey);
    if (thread === undefined) return false;
    const again = yield* Effect.forEach(
      thread.repositories,
      (membership) =>
        lookFor(thread.id, membership).pipe(
          // One that can't be read holds no other up.
          Effect.catchCause((cause) =>
            Effect.as(Effect.logWarning("A turn's pull request wasn't looked for", cause), false),
          ),
        ),
      { concurrency: 4 },
    );
    return again.includes(true);
  });

  const looks = yield* FiberMap.make<string>();
  yield* agents.statuses.pipe(
    Stream.mapAccum(() => new Map<string, boolean>() as ReadonlyMap<string, boolean>, edgesOf),
    Stream.filter(({ edge }) => edge === "end"),
    Stream.runForEach(({ key }) =>
      FiberMap.run(
        looks,
        key,
        Effect.gen(function* () {
          if (!(yield* look(key))) return;
          // The host may not list one made a second ago, and the lane answers
          // from a look within the minute: once more past it.
          yield* Effect.sleep(READ_GAP);
          yield* look(key);
        }).pipe(logged("A turn's pull requests weren't looked for")),
      ),
    ),
    Effect.forkScoped,
  );
});
