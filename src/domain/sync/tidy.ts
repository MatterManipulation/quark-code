// Git's tidying of Code's clones, with nobody waiting for it: no command of
// Code's stops to tidy behind its answer (`NO_TIDYING` in `git.ts`), so Code
// asks Git itself, one clone at a time and once a day each. Git tidies only
// when its own count says it is due, beside everything else that goes on in
// the clone, as it does when it detaches from a terminal's command.
import { Poller } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Git } from "../git/git.ts";
import { inLane, makeLanes } from "../lanes.ts";

/** How often Code looks for a clone to tidy, and how long after its start it
 * first does: starting has the computer to itself. */
export const TIDY_LOOK = Duration.minutes(10);
/** A clone is asked about once a day, as Git holds off after a tidy that didn't get far. */
const TIDY_MS = Duration.toMillis(Duration.days(1));

/** Objects alone, on one of the person's cores. Matter ends a program at once
 * when it quits, and Git ended while it packs refs or cuts reflogs leaves
 * their locks: every commit and fetch after would be refused. So it does
 * neither, as the person's own `git gc` still does. Nor is it `maintenance
 * run --auto`, which, once ended so, takes its own lock for a run under way
 * and never tidies again. */
const TIDY = [
  "gc.packRefs=false",
  "gc.reflogExpire=never",
  "gc.reflogExpireUnreachable=never",
  "pack.threads=1",
]
  .flatMap((setting) => ["-c", setting])
  .concat("gc", "--auto", "--quiet");

/** Tidies `clones` in the background for the scope that makes it. Answers
 * how work that moves or deletes a clone's folder runs: with no tidying in
 * it, one under way ended first. */
export const makeTidying = Effect.fn("Tidying.make")(function* (
  clones: Effect.Effect<readonly { readonly id: string; readonly clone: string }[]>,
) {
  const git = yield* Git;
  const lanes = yield* makeLanes<string>();
  const going = yield* SubscriptionRef.make(HashSet.empty<string>());
  const startedAt = yield* Clock.currentTimeMillis;
  /** When each clone was last asked about, this run. */
  const asked = new Map<string, number>();

  const tidy = (id: string, clone: string) =>
    git.run(TIDY, { cwd: clone, repository: id, kind: "tidy" }).pipe(
      Effect.catch((cause) => Effect.logWarning("A clone wasn't tidied", cause)),
      Effect.raceFirst(
        SubscriptionRef.changes(going).pipe(Stream.filter(HashSet.has(id)), Stream.runHead),
      ),
      (work) => inLane(lanes, id)(work),
    );

  const look = Effect.gen(function* () {
    if ((yield* Clock.currentTimeMillis) - startedAt < Duration.toMillis(TIDY_LOOK)) return;
    for (const { id, clone } of yield* clones) {
      const at = yield* Clock.currentTimeMillis;
      if (at - (asked.get(id) ?? -Infinity) < TIDY_MS) continue;
      asked.set(id, at);
      yield* tidy(id, clone);
    }
  }).pipe(Effect.withSpan("Tidying.look"));
  yield* Effect.asVoid(Poller.every(TIDY_LOOK, look, { unseen: true }));

  return (id: string) =>
    <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        SubscriptionRef.update(going, HashSet.add(id)),
        () => inLane(lanes, id)(work),
        () => SubscriptionRef.update(going, HashSet.remove(id)),
      );
});
