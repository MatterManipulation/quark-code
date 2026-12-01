// An agent reads Code's list and a long diff in one answer in the common
// case, and a page at a time past it: it follows `next` (the list) or `from`
// (a file's diff) to the end, and a page from before the list or the file
// changed is refused, never wrong.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  DIFF_PAGE_BYTES,
  LIST_PAGE_BYTES,
  type ThreadsListed,
  threadListService,
} from "../../src/list/service.ts";
import { write } from "../domain/testing.ts";
import {
  folderOf,
  settled,
  start,
  startedThread,
  withCode,
  withRepository,
} from "../threads-testing.ts";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

describe("The thread list, a page at a time", () => {
  it.effect("200 threads with long emoji titles: a first page, then each by following next", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const ids: string[] = [];
      for (let at = 0; at < 200; at++) {
        const id = yield* start(quark, null, `Thread ${at}`);
        yield* quark.call(threadListService.rename, {
          threadId: id,
          title: `${at} ${"🧵".repeat(60)}`,
        });
        ids.push(id);
      }
      const first = yield* quark.call(threadListService.listThreads, {});
      assert.isAtLeast(first.threads.length, 1);
      assert.isAtMost(bytes(first.threads), LIST_PAGE_BYTES);
      assert.isDefined(first.repositories);
      assert.isNotNull(first.next);
      assert.strictEqual(first.more, 200 - first.threads.length);
      const seen = [...first.threads.map((each) => each.id)];
      let next: string | null = first.next;
      while (next !== null) {
        const page: ThreadsListed = yield* quark.call(threadListService.listThreads, {
          cursor: next,
        });
        assert.isAtLeast(page.threads.length, 1);
        assert.isUndefined(page.repositories);
        seen.push(...page.threads.map((each) => each.id));
        next = page.next;
      }
      assert.deepStrictEqual(seen.toSorted(), ids.toSorted());
    }),
  );

  it.effect(
    "a page from before a thread was settled is refused, to read again from the start",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode();
        const ids: string[] = [];
        for (let at = 0; at < 30; at++) {
          const id = yield* start(quark, null, `Thread ${at}`);
          yield* quark.call(threadListService.rename, { threadId: id, title: "🧵".repeat(64) });
          ids.push(id);
        }
        const first = yield* quark.call(threadListService.listThreads, {});
        assert.isNotNull(first.next);
        yield* settled(quark, ids[29] as never);
        const stale = yield* Effect.flip(
          quark.call(threadListService.listThreads, { cursor: first.next ?? "" }),
        );
        assert.strictEqual(stale._tag, "PAGE_STALE");
      }),
  );
});

describe("The common case", () => {
  it.effect(
    "thread pages carry a clickable item for each thread; an ordinary diff stays one answer",
    () =>
      Effect.gen(function* () {
        const { quark, repository, attached } = yield* withRepository();
        const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login page");
        for (let at = 0; at < 40; at++)
          yield* start(quark, null, `Write the release notes for week ${at}`);
        const before = attached.length;
        const listed = yield* quark.agent.call(threadListService.listThreads, {});
        assert.lengthOf(listed.threads, 10);
        assert.isNotNull(listed.next);
        assert.strictEqual(listed.more, 31);
        assert.sameDeepMembers(
          attached.slice(before),
          listed.threads.map((thread) => ({ gluon: { kind: "thread-gluon", id: thread.id } })),
        );
        const lines = Array.from(
          { length: 300 },
          (_, at) => `const value${at} = compute(${at}); // a line`,
        );
        yield* write(folderOf(quark, id, membership), { "src.ts": `${lines.join("\n")}\n` });
        const file = yield* quark.call(threadListService.readThreadDiff, {
          threadId: id,
          repositoryId: repository.id,
          path: "src.ts",
        });
        assert.deepInclude(file, { _tag: "file", next: null, hunks: 1 });
      }),
  );
});

describe("A file's diff, a page at a time", () => {
  it.effect(
    "a 5,000-line file is read to its end by following from, and the pages are its diff",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository();
        const { id, membership } = yield* startedThread(quark, repository.id, "Long file");
        const lines = Array.from(
          { length: 5_000 },
          (_, at) => `${String(at).padStart(5, "0")} ${"x".repeat(94)}`,
        );
        yield* write(folderOf(quark, id, membership), { "long.txt": `${lines.join("\n")}\n` });
        const at = { threadId: id, repositoryId: repository.id, path: "long.txt" };
        const pages: string[] = [];
        let from: string | null | undefined;
        let hunks = 0;
        do {
          const page = yield* quark.call(threadListService.readThreadDiff, {
            ...at,
            ...(from == null ? {} : { from }),
          });
          if (page._tag !== "file") throw new Error(`a ${page._tag}`);
          assert.isAtMost(Buffer.byteLength(page.diff, "utf8"), DIFF_PAGE_BYTES);
          pages.push(page.diff);
          hunks = page.hunks;
          from = page.next;
        } while (from !== null);
        assert.strictEqual(hunks, 1);
        assert.match(pages[0] ?? "", /^@@ -0 \+1 @@ [a-z0-9]+/);
        assert.strictEqual(
          pages.join("\n").replace(/^(@@ -0 \+1 @@) [^\n]+/, "$1"),
          ["@@ -0 +1 @@", ...lines.map((line) => `+${line}`)].join("\n"),
        );
      }),
  );

  it.effect("a page from before the file changed is refused, to read again from the start", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Long file");
      const folder = folderOf(quark, id, membership);
      const long = Array.from({ length: 500 }, (_, at) => `line ${at} ${"y".repeat(60)}`).join(
        "\n",
      );
      yield* write(folder, { "long.txt": `${long}\n` });
      const at = { threadId: id, repositoryId: repository.id, path: "long.txt" };
      const first = yield* quark.call(threadListService.readThreadDiff, at);
      if (first._tag !== "file" || first.next === null) throw new Error("one page");
      yield* write(folder, { "long.txt": `${long}\nchanged\n` });
      const stale = yield* Effect.flip(
        quark.call(threadListService.readThreadDiff, { ...at, from: first.next }),
      );
      assert.strictEqual(stale._tag, "PAGE_STALE");
    }),
  );

  it.effect("the file list is cut by bytes, with how many more there are", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Many files");
      const names = Array.from(
        { length: 300 },
        (_, at) => `dir-${"z".repeat(40)}/f${String(at).padStart(3, "0")}.txt`,
      );
      yield* write(
        folderOf(quark, id, membership),
        Object.fromEntries(names.map((name) => [name, "x\n"])),
      );
      const listed = yield* quark.call(threadListService.readThreadDiff, { threadId: id });
      const page = listed._tag === "files" ? listed.repositories[0] : undefined;
      assert.isAtMost(bytes(page?.files), LIST_PAGE_BYTES);
      assert.strictEqual(page?.more, 300 - (page?.files?.length ?? 0));
    }),
  );
});
