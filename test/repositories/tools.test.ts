// Agent repository tools use the window's path and real local Git, with the
// clone held only to observe what the call answers before the lane finishes.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { threadListService } from "../../src/list/service.ts";
import { addingCard } from "../../src/repositories/adding.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { tempDir } from "../domain/testing.ts";
import { startCode } from "../harness.ts";
import {
  cloned,
  folderOf,
  originRepo,
  setupEnded,
  start,
  threadOf,
  withCode,
} from "../threads-testing.ts";

/** The person, with agents allowed to add repositories, answering every card. */
const allowing = { permissions: { repositories: true }, answer: () => "confirmed" as const };

describe("An agent adding repositories", () => {
  it("says each repository is copied without claiming a local folder needs Git access", () => {
    const card = addingCard([{ _tag: "source", url: "/work/local-repo", id: null }]);
    assert.strictEqual(card.summary, "Code makes its own copy of each repository, one at a time.");
  });
  it.effect(
    "asks once for only what it adds, saying what is in Code already; the clone is queued",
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
        const result = yield* quark.agent.call(repositoriesService.add, { sources: [old, fresh] });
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
        const id = result[1]?._tag === "added" ? result[1].id : undefined;
        assert.isDefined(id);
        assert.isFalse(existsSync(join(quark.dataDir, "c", id ?? "")));
        yield* Deferred.succeed(release, undefined);
        yield* quark.until(
          repositoriesService.syncRecords,
          (rows) => rows[id ?? ""]?.fetchedAt != null,
        );
        assert.strictEqual(
          readFileSync(join(quark.dataDir, "c", id ?? "", "README.md"), "utf8"),
          "fresh\n",
        );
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
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let looks = 0;
        const { quark } = yield* startCode(
          {
            // The second source is looked at once for the card and again as it is
            // added: the person turns the action off while that second look runs.
            gitWaits: (args) =>
              args[0] === "ls-remote" && args.at(-1) === sources[1] && ++looks === 2
                ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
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
        const result = yield* quark.agent.call(repositoriesService.add, { sources });
        assert.deepStrictEqual(
          result.map((row) => row._tag),
          ["added", "added", "added"],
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
        yield* quark.until(
          repositoriesService.syncRecords,
          (all) => Object.values(all).filter((row) => row.fetchedAt != null).length === 3,
        );
        assert.deepStrictEqual(entered, sources);
        yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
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

  it.effect("refuses the whole list if a source was added while its exact card waited", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { quark } = yield* startCode(
        {},
        {
          permissions: { repositories: true },
          answer: () =>
            Effect.as(
              Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)),
              "confirmed" as const,
            ),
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

  it.effect(
    "accepts 200 sources, refuses 201 before asking, and every maximum-length source fits one card",
    () =>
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
        const card = addingCard(
          Array.from({ length: 200 }, (_, at) => ({
            _tag: "source" as const,
            url: `/${String(at).padStart(3, "0")}/${"a".repeat(1_995)}`,
            id: null,
          })),
        );
        assert.lengthOf(card.rows ?? [], 50);
        assert.isAtMost(card.details?.items.length ?? 0, 50);
        assert.isTrue(card.details?.items.every((item) => item.body.length <= 8_000));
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
        assert.lengthOf(quark.asked, 1);
        assert.strictEqual(quark.asked[0]?.answer, "confirmed");
        const items = quark.asked[0]?.input.details?.items ?? [];
        assert.isAtMost(items.length, 50);
        assert.isTrue(items.every((item) => [...item.body].length <= 8_000));
      }),
  );

  it.effect("a source the card showed in Code that has gone since is refused, not re-added", () =>
    Effect.gen(function* () {
      const fresh = yield* originRepo({ "README.md": "fresh\n" });
      const gone = yield* originRepo({ "README.md": "gone\n" });
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let looks = 0;
      const { quark } = yield* startCode(
        {
          // The new source is looked at for the card and again as it is
          // added: the other leaves Code while that second look runs.
          gitWaits: (args) =>
            args[0] === "ls-remote" && args.at(-1) === fresh && ++looks === 2
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
              : undefined,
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
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { quark } = yield* withCode({
        permissions: { "message-threads": true },
        answer: () =>
          Effect.as(
            Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)),
            "confirmed" as const,
          ),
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

it.live(
  "an undecided add meets Matter's card and runs nothing of Code; once on, Code's own checks refuse before its card; the three restored tools are published",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder: resolve(import.meta.dirname, "../..") });
      assert.includeMembers(
        (yield* quark.tools).map((tool) => tool.name),
        ["matter_code_add", "matter_code_list_repositories", "matter_code_add_to_thread"],
      );
      // Undecided and unanswered: refused, and Code never looked at the folder.
      const undecided = yield* quark.agent.mcp("matter_code_add", {
        sources: ["/local/repository"],
      });
      assert.include(JSON.stringify(undecided), "PERMISSION_OFF");
      assert.notInclude(JSON.stringify(undecided), "SOURCE_MISSING");
      assert.lengthOf(quark.asked, 1);
      assert.match(quark.asked[0]?.input.title ?? "", /^Turn on “.+” for Code\?$/);
      yield* quark.permit("repositories", true);
      const missing = yield* quark.agent.mcp("matter_code_add", { sources: ["/local/repository"] });
      assert.include(JSON.stringify(missing), "SOURCE_MISSING");
      const tooMany = yield* quark.agent.mcp("matter_code_add", {
        sources: Array.from({ length: 201 }, () => "/local/repository"),
      });
      assert.include(JSON.stringify(tooMany), "INVALID_INPUT");
      assert.lengthOf(quark.asked, 1);
    }).pipe(Effect.scoped),
);
