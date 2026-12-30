// Agent repository tools use the window's path and real local Git, with the
// clone held only to observe what the call answers before the lane finishes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { heldPoint, tempDir } from "../domain/testing.ts";
import { startCode } from "../harness.ts";
import {
  type Code,
  cloned,
  commit,
  folderOf,
  git,
  originRepo,
  setupEnded,
  start,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

/** The person, with agents allowed to add repositories, answering every card. */
const allowing = { permissions: { repositories: true }, answer: () => "confirmed" as const };

/** Holds each Git command `named` until its source or folder is let go. */
const gates = (named: "clone" | "fetch") => {
  const held = new Map<string, Deferred.Deferred<void>>();
  const entered: string[] = [];
  const hold = (source: string) =>
    Effect.map(Deferred.make<void>(), (gate) => void held.set(source, gate));
  const letGo = (source: string) => {
    const gate = held.get(source);
    return gate === undefined ? Effect.void : Deferred.succeed(gate, undefined);
  };
  const gitWaits = (args: readonly string[]) => {
    if (args[0] !== named) return undefined;
    const source = named === "clone" ? (args.at(-2) ?? "") : "fetch";
    entered.push(source);
    const gate = held.get(source);
    return gate === undefined ? undefined : Deferred.await(gate);
  };
  /** Once `source`'s command is held: until then real Git runs before it,
   * which a clock moved on would time out. */
  const reached = (source: string) =>
    Effect.promise(async () => {
      while (!entered.includes(source)) await new Promise((done) => setTimeout(done, 5));
    });
  return { hold, letGo, entered, reached, gitWaits };
};

/** Moves the clock a minute at a time until `call` answers: never past its
 * hour, whenever its own wait began. */
const untilAnswered = <A, E>(call: Fiber.Fiber<A, E>) =>
  Effect.gen(function* () {
    while (call.pollUnsafe() === undefined) {
      yield* TestClock.adjust("1 minute");
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 5)));
    }
    return yield* Fiber.join(call);
  });

/** Long enough for a call just made to reach its wait. */
const moment = Effect.promise(() => new Promise((done) => setTimeout(done, 100)));

const quiet = (quark: Code) => quark.until(repositoriesService.progress, (all) => all.length === 0);

describe("An agent adding repositories", () => {
  it.effect(
    "asks once for only what it adds, saying what is in Code already, and answers with the clone",
    () =>
      Effect.gen(function* () {
        const old = yield* originRepo();
        const fresh = yield* originRepo({ "README.md": "fresh\n" });
        const release = yield* Deferred.make<void>();
        let held = false;
        const { quark } = yield* startCode(
          {
            gitWaits: (args) => (held && args[0] === "clone" ? Deferred.await(release) : undefined),
          },
          allowing,
        );
        const existing = yield* cloned(quark, old);
        held = true;
        const adding = yield* Effect.forkChild(
          quark.agent.call(repositoriesService.add, { sources: [old, fresh] }),
        );
        yield* quark.until(repositoriesService.progress, (all) => all.length === 1);
        assert.isUndefined(adding.pollUnsafe());
        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.join(adding);
        assert.deepStrictEqual(result[0], { _tag: "already", id: existing.id });
        assert.strictEqual(result[1]?._tag, "added");
        assert.lengthOf(quark.asked, 1);
        const card = quark.asked[0]?.input;
        assert.strictEqual(card?.title, "Add 1 repository?");
        assert.deepStrictEqual(
          card?.rows?.map((row) => row.value),
          [fresh],
        );
        assert.include(card?.summary ?? "", "1 is already in Code.");
        // Its row, as list_repositories gives it.
        const row = result[1]?._tag === "added" ? result[1].repository : undefined;
        assert.deepStrictEqual(
          row,
          (yield* quark.agent.call(repositoriesService.listRepositories, {})).repositories[1],
        );
        assert.deepStrictEqual(row?.state, { _tag: "cloned" });
        assert.strictEqual(row?.commit, git(fresh, "rev-parse", "HEAD"));
        assert.strictEqual(readFileSync(join(row?.folder ?? "", "README.md"), "utf8"), "fresh\n");
      }),
  );

  it.effect(
    "refuses each source that can't be added in its place, and leaves it off the card",
    () =>
      Effect.gen(function* () {
        const first = yield* originRepo({ "README.md": "first\n" });
        const last = yield* originRepo({ "README.md": "last\n" });
        const empty = yield* tempDir;
        const { quark } = yield* startCode({}, allowing);
        const sources = [
          first,
          "not a repository",
          "https://me:secret@example.com/a.git",
          empty,
          last,
        ];
        const result = yield* quark.agent.call(repositoriesService.add, { sources });
        assert.deepStrictEqual(
          result.map((row) => (row._tag === "refused" ? row.code : row._tag)),
          ["added", "SOURCE_INVALID", "SOURCE_INVALID", "SOURCE_NOT_A_REPOSITORY", "added"],
        );
        // Each says why, and none repeats what the agent gave.
        assert.deepStrictEqual(
          result.flatMap((row) => (row._tag === "refused" ? [row.reason] : [])),
          [
            "That isn’t a Git address or the full path of a folder holding a repository.",
            "That address carries a user name, password or token.",
            "That folder isn't a Git repository.",
          ],
        );
        assert.lengthOf(quark.asked, 1);
        assert.deepStrictEqual(
          quark.asked[0]?.input.rows?.map((row) => row.value),
          [first, last],
        );
      }),
  );

  it.effect("asks nothing when nothing in the list can be added, and answers each", () =>
    Effect.gen(function* () {
      const old = yield* originRepo();
      const { quark } = yield* startCode({}, allowing);
      const existing = yield* cloned(quark, old);
      const result = yield* quark.agent.call(repositoriesService.add, {
        sources: [old, "-not-an-address", old],
      });
      assert.deepStrictEqual(result, [
        { _tag: "already", id: existing.id },
        {
          _tag: "refused",
          code: "SOURCE_INVALID",
          reason: "That isn’t a Git address or the full path of a folder holding a repository.",
        },
        { _tag: "already", id: existing.id },
      ]);
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect(
    "a source whose add fails after the yes is refused in its place: the answer says how far it got",
    () =>
      Effect.gen(function* () {
        const sources = yield* Effect.forEach(["first", "second", "third"], (name) =>
          originRepo({ "README.md": `${name}\n` }),
        );
        const { reached, release, wait } = yield* heldPoint;
        let looks = 0;
        const { quark } = yield* startCode(
          {
            // The second source is looked at once for the card and again as it is
            // added: the person turns the action off while that second look runs.
            gitWaits: (args) =>
              args[0] === "ls-remote" && args.at(-1) === sources[1] && ++looks === 2
                ? wait
                : undefined,
          },
          allowing,
        );
        const adding = yield* Effect.forkChild(
          quark.agent.call(repositoriesService.add, { sources }),
        );
        yield* Deferred.await(reached);
        yield* quark.permit("repositories", false);
        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.join(adding);
        assert.deepStrictEqual(
          result.map((row) => (row._tag === "refused" ? row.code : row._tag)),
          ["added", "PERMISSION_OFF", "PERMISSION_OFF"],
        );
        assert.deepStrictEqual(
          (yield* quark.read(repositoriesService.repositories)).map((row) =>
            row.source._tag === "remote" ? row.source.url : undefined,
          ),
          [sources[0]],
        );
      }),
  );

  it.effect(
    "three clones reach the one lane in source order and expose their queue positions",
    () =>
      Effect.gen(function* () {
        const sources = yield* Effect.forEach(["first", "second", "third"], (name) =>
          originRepo({ "README.md": `${name}\n` }),
        );
        const entered: string[] = [];
        const release = yield* Deferred.make<void>();
        const { quark } = yield* startCode(
          {
            gitWaits: (args) =>
              args[0] === "clone"
                ? Effect.andThen(
                    Effect.sync(() => {
                      entered.push(args.at(-2) ?? "");
                    }),
                    Deferred.await(release),
                  )
                : undefined,
          },
          allowing,
        );
        const adding = yield* Effect.forkChild(
          quark.agent.call(repositoriesService.add, { sources }),
        );
        yield* quark.until(
          repositoriesService.progress,
          (all) => all.length === 3 && all[0]?.stage._tag !== "waiting",
        );
        const listed = yield* quark.agent.call(repositoriesService.listRepositories, {});
        assert.deepStrictEqual(
          listed.repositories.map((row) => row.state._tag),
          ["cloning", "queued", "queued"],
        );
        assert.deepStrictEqual(
          listed.repositories
            .slice(1)
            .map((row) => row.state._tag === "queued" && row.state.position),
          [2, 3],
        );
        assert.deepStrictEqual(entered, [sources[0]]);
        yield* Deferred.succeed(release, undefined);
        assert.deepStrictEqual(
          (yield* Fiber.join(adding)).map((row) => row._tag === "added" && row.repository?.state),
          [{ _tag: "cloned" }, { _tag: "cloned" }, { _tag: "cloned" }],
        );
        assert.deepStrictEqual(entered, sources);
        const done = yield* quark.agent.call(repositoriesService.listRepositories, {});
        assert.deepStrictEqual(
          done.repositories.map((row) => row.state._tag),
          ["cloned", "cloned", "cloned"],
        );
        assert.isTrue(
          done.repositories.every((row) => row.folder !== null && row.fetchedAt !== null),
        );
      }),
  );

  it.effect("a list it waits for still goes behind what the person adds meanwhile", () =>
    Effect.gen(function* () {
      const [first, second, persons] = [
        yield* originRepo({ "README.md": "first\n" }),
        yield* originRepo({ "README.md": "second\n" }),
        yield* originRepo({ "README.md": "the person's\n" }),
      ];
      const { hold, letGo, entered, gitWaits } = gates("clone");
      yield* Effect.forEach([first, persons], hold);
      const { quark } = yield* startCode({ gitWaits }, allowing);
      const adding = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.add, { sources: [first, second] }),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 2);
      const { id } = yield* quark.call(repositoriesService.clone, { source: persons });
      yield* quark.until(repositoriesService.progress, (all) =>
        all.some((each) => each.repositoryId === id && each.stage._tag !== "waiting"),
      );
      yield* letGo(first);
      yield* quark.until(repositoriesService.progress, (all) => all.length === 2);
      // The first ended, and the wait is on the second now: it keeps its place.
      yield* moment;
      assert.deepStrictEqual(entered, [first, persons]);
      yield* letGo(persons);
      assert.isTrue((yield* Fiber.join(adding)).every((row) => row._tag === "added"));
      assert.deepStrictEqual(entered, [first, persons, second]);
    }),
  );

  it.effect("answers within its hour with what still goes, and the clones go on", () =>
    Effect.gen(function* () {
      const sources = yield* Effect.forEach(["first", "second"], (name) =>
        originRepo({ "README.md": `${name}\n` }),
      );
      const { hold, letGo, reached, gitWaits } = gates("clone");
      yield* Effect.forEach(sources, hold);
      const { quark } = yield* startCode({ gitWaits }, allowing);
      const adding = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.add, { sources }),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 2);
      yield* reached(sources[0] ?? "");
      const result = yield* untilAnswered(adding);
      assert.deepStrictEqual(
        result.map((row) => row._tag === "added" && row.repository?.state._tag),
        ["cloning", "queued"],
      );
      yield* Effect.forEach(sources, letGo);
      yield* quiet(quark);
      const { repositories } = yield* quark.agent.call(repositoriesService.listRepositories, {});
      assert.isTrue(repositories.every((row) => row.state._tag === "cloned"));
    }),
  );

  it.effect("a call cancelled while it waits leaves its clones going", () =>
    Effect.gen(function* () {
      const sources = yield* Effect.forEach(["first", "second"], (name) =>
        originRepo({ "README.md": `${name}\n` }),
      );
      const { hold, letGo, gitWaits } = gates("clone");
      yield* Effect.forEach(sources, hold);
      const { quark } = yield* startCode({ gitWaits }, allowing);
      const adding = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.add, { sources }),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 2);
      yield* moment;
      yield* Fiber.interrupt(adding);
      yield* Effect.forEach(sources, letGo);
      yield* quiet(quark);
      const { repositories } = yield* quark.agent.call(repositoriesService.listRepositories, {});
      assert.deepStrictEqual(
        repositories.map((row) => row.state._tag),
        ["cloned", "cloned"],
      );
    }),
  );

  it.effect("one removed, cancelled or failed meanwhile is said of its own row only", () =>
    Effect.gen(function* () {
      const sources = yield* Effect.forEach(["removed", "failed", "whole", "cancelled"], (name) =>
        originRepo({ "README.md": `${name}\n` }),
      );
      const [, failed = "", whole = ""] = sources;
      const { hold, letGo, gitWaits } = gates("clone");
      yield* hold(whole);
      const { quark } = yield* startCode(
        {
          gitWaits,
          gitFails: (args) =>
            args[0] === "clone" && args.at(-2) === failed ? "fatal: no such place" : undefined,
        },
        allowing,
      );
      const adding = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.add, { sources }),
      );
      yield* quark.until(repositoriesService.syncRecords, (all) =>
        Object.values(all).some((record) => record.failure !== null),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 2);
      const rows = yield* quark.read(repositoriesService.repositories);
      const idOf = (at: number) => {
        const row = rows[at];
        if (row === undefined) throw new Error("Not added");
        return { id: row.id };
      };
      yield* quark.call(repositoriesService.remove, idOf(0));
      yield* quark.call(repositoriesService.cancelClone, idOf(3));
      yield* letGo(whole);
      const result = yield* Fiber.join(adding);
      assert.deepStrictEqual(
        result.map((row) =>
          row._tag === "refused" ? row.code : row._tag === "added" && row.repository?.state._tag,
        ),
        ["REPOSITORY_NOT_FOUND", "failed", "cloned", "FIRST_CLONE_CANCELLED"],
      );
      assert.include(JSON.stringify(result[1]), "no such place");
    }),
  );

  it.effect("refuses the whole list if a source was added while its exact card waited", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      const { reached, release, wait } = yield* heldPoint;
      const { quark } = yield* startCode(
        {},
        {
          permissions: { repositories: true },
          answer: () => Effect.as(wait, "confirmed" as const),
        },
      );
      const adding = yield* Effect.forkChild(
        Effect.flip(quark.agent.call(repositoriesService.add, { sources: [source] })),
      );
      yield* Deferred.await(reached);
      const repository = yield* quark.call(repositoriesService.clone, { source });
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual((yield* Fiber.join(adding))._tag, "REPOSITORIES_CHANGED");
      assert.deepStrictEqual(
        (yield* quark.read(repositoriesService.repositories)).map((row) => row.id),
        [repository.id],
      );
    }),
  );

  it.effect("declining adds nothing; permission off ends before any question", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      const { quark } = yield* startCode(
        {},
        { permissions: { repositories: true }, answer: () => "cancelled" },
      );
      assert.strictEqual(
        (yield* Effect.flip(quark.agent.call(repositoriesService.add, { sources: [source] })))._tag,
        "DECLINED",
      );
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
      yield* quark.permit("repositories", false);
      const denied = yield* quark.agent.mcp("matter_quark_add", { sources: [source] });
      assert.include(JSON.stringify(denied), "PERMISSION_OFF");
      assert.lengthOf(quark.asked, 1);
    }),
  );

  it.effect("a new source given 200 times in one call is added once, on one card", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      const { quark } = yield* startCode({}, allowing);
      const results = yield* quark.agent.call(repositoriesService.add, {
        sources: Array.from({ length: 200 }, () => source),
      });
      assert.lengthOf(results, 200);
      assert.strictEqual(results[0]?._tag, "added");
      assert.isTrue(results.slice(1).every((row) => row._tag === "already"));
      assert.lengthOf(quark.asked, 1);
    }),
  );

  it.effect(
    "200 long addresses with characters outside the basic plane fit one card Matter shows",
    () =>
      Effect.gen(function* () {
        // Each 1,996 code points, most of them two UTF-16 units: Matter counts code points.
        const sources = Array.from(
          { length: 200 },
          (_, at) =>
            `https://example.invalid/${String(at).padStart(3, "0")}/${"\u{1F600}".repeat(1_965)}.git`,
        );
        assert.isTrue(sources.every((source) => [...source].length <= 2_000));
        const { quark } = yield* startCode(
          // Nothing is cloned: no network.
          { gitFails: (args) => (args[0] === "clone" ? "fatal: not here" : undefined) },
          allowing,
        );
        const results = yield* quark.agent.call(repositoriesService.add, { sources });
        assert.isTrue(results.every((row) => row._tag === "added"));
        // Whole rows while they fit Matter's 64 KB; then each one's state, and
        // the first says where list_repositories goes on.
        assert.isAtMost(Buffer.byteLength(JSON.stringify(results)), 64 * 1024);
        const left = results.flatMap((row) =>
          row._tag === "added" && row.repository === undefined ? [row] : [],
        );
        assert.isAbove(left.length, 0);
        assert.isTrue(left.every((row) => row.state === "failed"));
        const [next, ...others] = left;
        assert.include(next?.nextStep, `after ${next?.id}`);
        assert.isTrue(others.every((row) => row.nextStep === undefined));
        const page = yield* quark.agent.call(repositoriesService.listRepositories, {
          after: next?.id as RepositoryId,
        });
        assert.strictEqual(page.repositories[0]?.id, next?.id);
        assert.lengthOf(quark.asked, 1);
        assert.strictEqual(quark.asked[0]?.answer, "confirmed");
        assert.lengthOf(quark.asked[0]?.input.rows ?? [], 50);
        const items = quark.asked[0]?.input.details?.items ?? [];
        assert.isAtMost(items.length, 50);
        assert.isTrue(items.every((item) => [...item.body].length <= 8_000));
      }),
  );

  it.effect("a source the card showed in Code that has gone since is refused, not re-added", () =>
    Effect.gen(function* () {
      const fresh = yield* originRepo({ "README.md": "fresh\n" });
      const gone = yield* originRepo({ "README.md": "gone\n" });
      const { reached, release, wait } = yield* heldPoint;
      let looks = 0;
      const { quark } = yield* startCode(
        {
          // The new source is looked at for the card and again as it is
          // added: the other leaves Code while that second look runs.
          gitWaits: (args) =>
            args[0] === "ls-remote" && args.at(-1) === fresh && ++looks === 2 ? wait : undefined,
        },
        allowing,
      );
      const existing = yield* cloned(quark, gone);
      const adding = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.add, { sources: [fresh, gone] }),
      );
      yield* Deferred.await(reached);
      yield* quark.call(repositoriesService.remove, { id: existing.id });
      yield* Deferred.succeed(release, undefined);
      const result = yield* Fiber.join(adding);
      assert.strictEqual(result[0]?._tag, "added");
      assert.strictEqual(result[1]?._tag === "refused" && result[1].code, "REPOSITORY_NOT_FOUND");
      assert.isFalse(
        (yield* quark.read(repositoriesService.repositories)).some(
          (row) => row.source._tag === "remote" && row.source.url === gone,
        ),
      );
    }),
  );

  it.effect("reads a failed clone with Git's reason and pages long repository lists", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      const { quark } = yield* startCode(
        {
          gitFails: (args) =>
            args[0] === "clone"
              ? "fatal: destination path already exists and is not an empty directory."
              : undefined,
        },
        allowing,
      );
      yield* quark.agent.call(repositoriesService.add, { sources: [source] });
      yield* quark.until(repositoriesService.syncRecords, (all) =>
        Object.values(all).some((row) => row.failure !== null),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
      const failure = (yield* quark.agent.call(repositoriesService.listRepositories, {}))
        .repositories[0];
      assert.strictEqual(failure?.state._tag, "failed");
      assert.include(
        failure?.state._tag === "failed" ? failure.state.reason : "",
        "destination path",
      );
      assert.isNull(failure?.folder);
      for (let at = 0; at < 80; at++)
        yield* quark.call(repositoriesService.create, { title: `${at}-${"a".repeat(70)}` });
      const first = yield* quark.agent.call(repositoriesService.listRepositories, {});
      assert.isNotNull(first.next);
      const ids = first.repositories.map((row) => row.id);
      let next: RepositoryId | null = first.next;
      while (next !== null) {
        const page: typeof first = yield* quark.agent.call(repositoriesService.listRepositories, {
          after: next,
        });
        ids.push(...page.repositories.map((row) => row.id));
        next = page.next;
      }
      assert.lengthOf(ids, 81);
      assert.strictEqual(new Set(ids).size, 81);
    }),
  );
});

describe("An agent refreshing a repository", () => {
  /** A cloned repository last fetched over a minute ago. */
  const stale = (outside: Parameters<typeof withRepository>[2]) =>
    Effect.tap(withRepository({}, {}, outside), () => TestClock.adjust("2 minutes"));

  it.effect("answers with the row its fetch left, and within a minute fetches nothing", () =>
    Effect.gen(function* () {
      const { hold, letGo, entered, gitWaits } = gates("fetch");
      const { quark, repository, origin } = yield* stale({ gitWaits });
      const { id } = repository;
      yield* commit(origin, { "README.md": "newer\n" });
      entered.length = 0;
      yield* hold("fetch");
      // Two at once: the second waits for the first's fetch.
      const refreshing = yield* Effect.forkChild(
        Effect.all(
          [
            quark.agent.call(repositoriesService.refresh, { id }),
            quark.agent.call(repositoriesService.refresh, { id }),
          ],
          { concurrency: 2 },
        ),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 1);
      assert.isUndefined(refreshing.pollUnsafe());
      yield* letGo("fetch");
      const [first, second] = yield* Fiber.join(refreshing);
      assert.isTrue(first.fetched);
      assert.strictEqual(first.repository.commit, git(origin, "rev-parse", "HEAD"));
      assert.deepStrictEqual(first.repository.state, { _tag: "cloned" });
      assert.deepStrictEqual(second, first);
      const again = yield* quark.agent.call(repositoriesService.refresh, { id });
      assert.deepStrictEqual(again, {
        fetched: false,
        recent: first.repository.fetchedAt ?? 0,
        repository: first.repository,
      });
      assert.lengthOf(entered, 1);
    }),
  );

  it.effect("a fetch that fails is answered with Git's reason, and as an old one after", () =>
    Effect.gen(function* () {
      let down = true;
      const { hold, letGo, gitWaits } = gates("fetch");
      const { quark, repository } = yield* stale({
        gitWaits,
        gitFails: (args) => (down && args[0] === "fetch" ? "fatal: the host hung up" : undefined),
      });
      const { id } = repository;
      const answer = yield* quark.agent.call(repositoriesService.refresh, { id });
      assert.isFalse(answer.fetched);
      assert.notProperty(answer, "recent");
      assert.strictEqual(answer.repository.state._tag, "failed");
      assert.include(JSON.stringify(answer.repository.state), "the host hung up");
      assert.isNotNull(answer.repository.commit);
      // Asked again at once, the same failure says it is from the last try.
      const tried = (yield* quark.read(repositoriesService.syncRecords))[id]?.failure?.at;
      yield* TestClock.adjust("20 seconds");
      down = false;
      const again = yield* quark.agent.call(repositoriesService.refresh, { id });
      assert.deepStrictEqual(again, { ...answer, recent: tried ?? 0 });
      // The person's own fetch, under way within that minute, is waited for.
      yield* hold("fetch");
      yield* quark.call(repositoriesService.retry, { id });
      const refreshing = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.refresh, { id }),
      );
      yield* moment;
      yield* letGo("fetch");
      const fetched = yield* Fiber.join(refreshing);
      assert.isTrue(fetched.fetched);
      assert.notProperty(fetched, "recent");
    }),
  );

  it.effect("a call cancelled while it waits leaves its fetch going", () =>
    Effect.gen(function* () {
      const { hold, letGo, gitWaits } = gates("fetch");
      const { quark, repository, origin } = yield* stale({ gitWaits });
      yield* commit(origin, { "README.md": "newer\n" });
      yield* hold("fetch");
      const refreshing = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.refresh, { id: repository.id }),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 1);
      yield* moment;
      yield* Fiber.interrupt(refreshing);
      yield* letGo("fetch");
      yield* quiet(quark);
      const { repositories } = yield* quark.agent.call(repositoriesService.listRepositories, {});
      assert.strictEqual(repositories[0]?.commit, git(origin, "rev-parse", "HEAD"));
    }),
  );

  it.effect("a first clone cancelled while it waits is said to be", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      const { hold, gitWaits } = gates("clone");
      yield* hold(source);
      const { quark } = yield* startCode({ gitWaits }, allowing);
      const { id } = yield* quark.call(repositoriesService.clone, { source });
      const refreshing = yield* Effect.forkChild(
        Effect.flip(quark.agent.call(repositoriesService.refresh, { id })),
      );
      yield* moment;
      yield* quark.call(repositoriesService.cancelClone, { id });
      assert.strictEqual((yield* Fiber.join(refreshing))._tag, "FIRST_CLONE_CANCELLED");
    }),
  );

  it.effect("answers within its hour while the fetch goes on; one not in Code is refused", () =>
    Effect.gen(function* () {
      const { hold, letGo, entered, reached, gitWaits } = gates("fetch");
      const { quark, repository } = yield* stale({ gitWaits });
      const { id } = repository;
      entered.length = 0;
      yield* hold("fetch");
      const refreshing = yield* Effect.forkChild(
        quark.agent.call(repositoriesService.refresh, { id }),
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 1);
      yield* reached("fetch");
      const answer = yield* untilAnswered(refreshing);
      assert.isFalse(answer.fetched);
      assert.strictEqual(answer.repository.state._tag, "fetching");
      yield* letGo("fetch");
      yield* quiet(quark);
      const { repositories } = yield* quark.agent.call(repositoriesService.listRepositories, {});
      assert.isAbove(repositories[0]?.fetchedAt ?? 0, answer.repository.fetchedAt ?? 0);
      const gone = yield* Effect.flip(
        quark.agent.call(repositoriesService.refresh, { id: "raaaaaaaaaaa" }),
      );
      assert.strictEqual(gone._tag, "REPOSITORY_NOT_FOUND");
    }),
  );
});

describe("Adding a repository to a thread", () => {
  it.effect(
    "the own agent and an outside agent confirm, then get the window's worktree setup",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode({
          permissions: { "message-threads": true },
          answer: () => "confirmed",
        });
        const first = yield* cloned(quark, yield* originRepo({ "README.md": "first\n" }));
        const second = yield* cloned(quark, yield* originRepo({ "README.md": "second\n" }));
        const id = yield* start(quark, null, "Work across repositories");
        const own = quark.ownAgent((yield* threadOf(quark, id)).agentKey);
        const missing = yield* Effect.flip(
          quark.agent.call(threadsService.addToThread, { repositoryId: first.id }),
        );
        assert.strictEqual(missing._tag, "THREAD_NOT_FOUND");
        assert.strictEqual(missing.message, "That thread isn't in Code any more.");
        assert.lengthOf(quark.asked, 0);
        const a = yield* own.call(threadsService.addToThread, { repositoryId: first.id });
        const made = yield* setupEnded(quark, id, a.id);
        assert.strictEqual(made.worktree._tag, "present");
        assert.strictEqual(
          readFileSync(join(folderOf(quark, id, made), "README.md"), "utf8"),
          "first\n",
        );
        const b = yield* quark.agent.call(threadsService.addToThread, {
          threadId: id,
          repositoryId: second.id,
        });
        const later = yield* setupEnded(quark, id, b.id);
        assert.strictEqual(later.worktree._tag, "present");
        assert.strictEqual(
          readFileSync(join(folderOf(quark, id, later), "README.md"), "utf8"),
          "second\n",
        );
        assert.lengthOf(quark.asked, 2);
        assert.deepStrictEqual(
          quark.asked.map(
            (asked) => asked.input.rows?.find((row) => row.label === "Repository")?.value,
          ),
          [first.title, second.title],
        );
      }),
  );

  it.effect("a renamed thread after the yes is refused, and permission off asks nothing", () =>
    Effect.gen(function* () {
      const { reached, release, wait } = yield* heldPoint;
      const { quark } = yield* withCode({
        permissions: { "message-threads": true },
        answer: () => Effect.as(wait, "confirmed" as const),
      });
      const repository = yield* cloned(quark, yield* originRepo());
      const id = yield* start(quark, null, "Before");
      const adding = yield* Effect.forkChild(
        Effect.flip(
          quark.agent.call(threadsService.addToThread, {
            threadId: id,
            repositoryId: repository.id,
          }),
        ),
      );
      yield* Deferred.await(reached);
      yield* quark.call(threadListService.rename, { threadId: id, title: "After" });
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual((yield* Fiber.join(adding))._tag, "THREAD_CHANGED");
      assert.lengthOf((yield* threadOf(quark, id)).repositories, 0);
      yield* quark.permit("message-threads", false);
      assert.include(
        JSON.stringify(
          yield* quark.agent.mcp("matter_quark_add_to_thread", {
            threadId: id,
            repositoryId: repository.id,
          }),
        ),
        "PERMISSION_OFF",
      );
      assert.lengthOf(quark.asked, 1);
    }),
  );

  it.effect("a settled thread answers that it is settled, before any card", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode({
        permissions: { "message-threads": true },
        answer: () => "confirmed",
      });
      const repository = yield* cloned(quark, yield* originRepo());
      const id = yield* start(quark, null, "Put away");
      yield* quark.call(threadListService.settle, { threadId: id });
      const refused = yield* Effect.flip(
        quark.agent.call(threadsService.addToThread, { threadId: id, repositoryId: repository.id }),
      );
      assert.strictEqual(refused._tag, "THREAD_SETTLED");
      assert.lengthOf(quark.asked, 0);
    }),
  );
});
