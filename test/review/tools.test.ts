import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PersonOptions } from "@matter/testing";
import * as Effect from "effect/Effect";
import { LINE_SHOWN } from "../../src/domain/diffs/shapes.ts";
import { threadListService } from "../../src/list/service.ts";
import { reviewAgentService, reviewService } from "../../src/review/service.ts";
import { newLineThreadId } from "../../src/stored/ids.ts";
import { commit, folderOf, startedThread, threadOf, withRepository } from "../threads-testing.ts";

/** A diff's added and removed lines, in order. */
const changedLines = (diff: string) =>
  diff.split("\n").filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line));

const changed = (person: PersonOptions = {}) =>
  Effect.gen(function* () {
    const code = yield* withRepository({ "a.txt": "first\n" }, person);
    yield* code.quark.permit("change-threads", true);
    const { id, membership } = yield* startedThread(code.quark, code.repository.id);
    const { agentKey } = yield* threadOf(code.quark, id);
    const folder = folderOf(code.quark, id, membership);
    for (let n = 1; n <= 2; n++) {
      yield* code.turn(agentKey, true);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2 - 1);
      writeFileSync(join(folder, "a.txt"), `turn ${n}\n`);
      yield* code.turn(agentKey, false);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2);
    }
    return { ...code, id, membership, folder, agentKey };
  });

describe("A line too long to draw", () => {
  it.effect("is cut in the window alone: its Undo, its comment and an agent have it whole", () =>
    Effect.gen(function* () {
      const long = (end: string) => `${"x".repeat(LINE_SHOWN)}${end}`;
      const was = `${long("was")}\n${"same\n".repeat(9)}${long("kept")}\n`;
      const { quark, repository, told } = yield* withRepository(
        { "a.js": was },
        { answer: () => "confirmed" },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      const path = join(folderOf(quark, id, membership), "a.js");
      writeFileSync(path, was.replace("was", "now"));
      const own = quark.ownAgent((yield* threadOf(quark, id)).agentKey);
      const read = yield* own.call(threadListService.readThreadDiff, {
        repositoryId: repository.id,
        path: "a.js",
      });
      if (read._tag !== "file" || read.comparison === null || read.file === null)
        throw new Error("No diff");
      assert.deepStrictEqual(changedLines(read.diff), [`-${long("was")}`, `+${long("now")}`]);
      const at = { threadId: id, comparison: read.comparison };

      const file = yield* quark.call(reviewService.file, {
        ...at,
        file: read.file,
        whitespace: "shown",
      });
      const hunk = file.kind === "text" ? file.hunks[0] : undefined;
      if (hunk === undefined) throw new Error("No hunk");
      const cut = `${"x".repeat(LINE_SHOWN)} … 3 more characters`;
      assert.deepStrictEqual(
        hunk.lines.slice(0, 2).map((line) => line.text),
        [cut, cut],
      );
      assert.deepStrictEqual(
        yield* quark.call(reviewService.lines, { ...at, path: "a.js", from: 10, to: 11 }),
        ["same", `${"x".repeat(LINE_SHOWN)} … 4 more characters`],
      );

      yield* quark.call(reviewService.comment, {
        ...at,
        lineThread: newLineThreadId(),
        pair: read.file.pair,
        id: "long-line",
        path: "a.js",
        range: { side: "new", from: 1, to: 1 },
        text: "Why?",
      });
      assert.include(JSON.stringify(told.at(-1)), long("now"));
      // Quoted as the diff shows the line, which the window finds it by.
      const [line] = yield* quark.call(reviewService.lineThreads, { threadId: id });
      assert.strictEqual(line?.quoted, cut);

      yield* quark.call(reviewService.restore, {
        threadId: id,
        target: {
          kind: "hunk",
          comparison: read.comparison,
          path: "a.js",
          renamedFrom: null,
          hunk: hunk.id,
          whitespace: "shown",
        },
      });
      assert.include(quark.asked.at(-1)?.input.diffs?.[0]?.after ?? "", long("was"));
      assert.strictEqual(readFileSync(path, "utf8"), was);
    }),
  );
});

describe("An agent reviewing a Code thread", () => {
  it.effect(
    "reads the window's history and each comparison, with its own id implicit or explicit",
    () =>
      Effect.gen(function* () {
        const { quark, id, membership, folder, agentKey, repository, attached } = yield* changed();
        // Reviewed through turn 1, so "since review" is turn 2 alone, never the thread.
        yield* quark.call(reviewService.markReviewed, { threadId: id, point: 1 });
        yield* commit(folder, { "committed.txt": "in a commit\n" });
        const own = quark.ownAgent(agentKey);
        const history = yield* own.call(reviewService.readThreadHistory, {});
        assert.deepStrictEqual(
          history,
          yield* own.call(reviewService.readThreadHistory, { threadId: id }),
        );
        assert.deepStrictEqual(
          history,
          yield* quark.agent.call(reviewService.readThreadHistory, { threadId: id }),
        );
        const points = history.entries.filter((entry) => entry._tag === "point");
        assert.deepStrictEqual(
          points.map(({ _tag, ...point }) => point),
          yield* quark.call(reviewService.history, { threadId: id }),
        );
        const branch = history.entries.find((entry) => entry._tag === "commit");
        if (branch?._tag !== "commit") throw new Error("No branch commit");
        const asked = [
          [{ _tag: "turn", point: 1 }, "a.txt", ["-first", "+turn 1"]],
          [
            { _tag: "commit", membershipId: membership.id, sha: branch.commit.sha },
            "committed.txt",
            ["+in a commit"],
          ],
          [{ _tag: "sinceReview" }, "a.txt", ["-turn 1", "+turn 2"]],
          [{ _tag: "thread" }, "a.txt", ["-first", "+turn 2"]],
        ] as const;
        for (const [compare, path, lines] of asked) {
          const diff = yield* own.call(threadListService.readThreadDiff, {
            compare,
            repositoryId: repository.id,
            path,
          });
          if (diff._tag !== "file" || diff.comparison === null || diff.file === null)
            throw new Error(`No ${compare._tag} diff of ${path}`);
          assert.deepStrictEqual(changedLines(diff.diff), [...lines], compare._tag);
          const file = yield* quark.call(reviewService.file, {
            threadId: id,
            comparison: diff.comparison,
            file: diff.file,
            whitespace: "shown",
          });
          if (file.kind !== "text" || file.hunks[0] === undefined)
            throw new Error(`No hunk in the ${compare._tag} diff`);
          assert.include(diff.diff, `@@ ${file.hunks[0].id}`);
        }
        assert.includeDeepMembers(attached, [{ gluon: { kind: "thread-gluon", id } }]);
        const wrong = yield* Effect.flip(
          own.call(reviewService.readThreadHistory, { threadId: "t00000000000" }),
        );
        assert.strictEqual(wrong._tag, "THREAD_NOT_FOUND");
        assert.isNotEmpty(wrong.agentGuidance ?? wrong.guidance);
        const other = yield* startedThread(quark, repository.id, "Other");
        const otherKey = (yield* threadOf(quark, other.id)).agentKey;
        assert.deepStrictEqual(
          history,
          yield* quark.ownAgent(otherKey).call(reviewService.readThreadHistory, { threadId: id }),
        );
      }),
  );

  it.effect("comments and replies as agents, each named as Matter stamped it, and resolves", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, told, quarkTold, repository } = yield* changed({
        permissions: { "message-threads": true },
      });
      const diff = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
      if (diff._tag !== "files") throw new Error("No files");
      const repo = diff.repositories[0];
      const file = repo?.files?.[0];
      if (repo?.comparison == null || file === undefined) throw new Error("No comparison");
      const input = {
        threadId: id,
        comparison: repo.comparison,
        pair: file.pair,
        path: file.path,
        range: { side: "new", from: 1, to: 1 } as const,
        text: "Explain this change",
      };
      const sent = told.length;
      const { lineThread } = yield* quark.agent.call(reviewAgentService.commentOnLines, input);
      // Never the person's message: the caller's words alone, its writer passed
      // on for Matter to name, and Code's part (the lines, where to answer) beside.
      assert.strictEqual(told.length, sent);
      assert.strictEqual(quarkTold.at(-1)?.text, "Explain this change");
      assert.deepInclude(quarkTold.at(-1)?.from ?? {}, { kind: "outside", name: "Test client" });
      assert.include(JSON.stringify(quarkTold.at(-1)?.context), `${lineThread}: answer on`);
      yield* quark
        .ownAgent(agentKey)
        .call(reviewAgentService.replyOnLine, { lineThread, text: "The task needs it" });
      yield* quark.agent.call(reviewAgentService.replyOnLine, {
        threadId: id,
        lineThread,
        text: "Keep it",
      });
      assert.strictEqual(quarkTold.at(-1)?.text, "Keep it");
      assert.strictEqual(quarkTold.at(-1)?.from?.kind, "outside");
      yield* quark.agent.call(reviewAgentService.resolveLine, {
        threadId: id,
        lineThread,
        resolved: true,
      });
      assert.isTrue((yield* quark.call(reviewService.lineThreads, { threadId: id }))[0]?.resolved);
      const comments = yield* quark.agent.call(reviewService.readThreadComments, {
        threadId: id,
      });
      assert.isTrue(
        comments.entries.some((entry) => entry._tag === "line" && entry.quoted === "turn 2"),
      );
      const messages = comments.entries.filter((entry) => entry._tag === "message");
      const outside = {
        author: "caller",
        caller: { _tag: "outside", name: "Test client" },
      } as const;
      assert.deepStrictEqual(
        messages.map(({ message: { at: _at, ...message } }) => message),
        [
          { ...outside, text: "Explain this change" },
          { author: "agent", text: "The task needs it" },
          { ...outside, text: "Keep it" },
        ],
      );
      yield* quark.permit("message-threads", false);
      assert.strictEqual(
        (yield* Effect.flip(
          quark.agent.call(reviewAgentService.replyOnLine, {
            threadId: id,
            lineThread,
            text: "No",
          }),
        ))._tag,
        "PERMISSION_OFF",
      );
      assert.deepStrictEqual(
        yield* quark.ownAgent(agentKey).call(reviewAgentService.replyOnLine, {
          lineThread,
          text: "Own reply is still allowed",
        }),
        { at: "a.txt:1", sent: false },
      );
      assert.strictEqual(
        (yield* Effect.flip(quark.agent.call(reviewAgentService.commentOnLines, input)))._tag,
        "PERMISSION_OFF",
      );
      yield* quark.permit("change-threads", false);
      assert.strictEqual(
        (yield* Effect.flip(
          quark.agent.call(reviewAgentService.resolveLine, {
            threadId: id,
            lineThread,
            resolved: false,
          }),
        ))._tag,
        "PERMISSION_OFF",
      );
      // Another thread's agent, a quark's: its words alone, it the writer.
      yield* quark.permit("message-threads", true);
      const other = yield* startedThread(quark, repository.id, "Other");
      const otherKey = (yield* threadOf(quark, other.id)).agentKey;
      yield* quark
        .ownAgent(otherKey)
        .call(reviewAgentService.commentOnLines, { ...input, text: "Why here?" });
      const last = quarkTold.at(-1);
      assert.deepStrictEqual([last?.key, last?.text], [agentKey, "Why here?"]);
      // The runner names a quark's agent by its key.
      assert.deepInclude(last?.from ?? {}, { kind: "quark", name: otherKey });
    }),
  );

  it.effect("one reply tool accepts any caller and reports whether it sent the reply", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, repository, quarkTold } = yield* changed({
        permissions: { "message-threads": true },
      });
      const diff = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
      if (diff._tag !== "files") throw new Error("No files");
      const repo = diff.repositories[0];
      const file = repo?.files?.[0];
      if (repo?.comparison == null || file === undefined) throw new Error("No comparison");
      const { lineThread } = yield* quark.agent.call(reviewAgentService.commentOnLines, {
        threadId: id,
        comparison: repo.comparison,
        pair: file.pair,
        path: file.path,
        range: { side: "new", from: 1, to: 1 },
        text: "Explain this line",
      });
      const sent = quarkTold.length;
      const outside = yield* quark.agent.call(reviewAgentService.replyOnLine, {
        threadId: id,
        lineThread,
        text: "Outside reply",
      });
      assert.deepStrictEqual(outside, { at: "a.txt:1", sent: true });
      assert.lengthOf(quarkTold, sent + 1);
      assert.deepInclude(quarkTold.at(-1), { key: agentKey, text: "Outside reply" });
      assert.deepInclude(quarkTold.at(-1)?.from ?? {}, { kind: "outside", name: "Test client" });

      const other = yield* startedThread(quark, repository.id, "Other");
      const otherKey = (yield* threadOf(quark, other.id)).agentKey;
      const elsewhere = yield* quark.ownAgent(otherKey).call(reviewAgentService.replyOnLine, {
        threadId: id,
        lineThread,
        text: "Another thread replies",
      });
      assert.deepStrictEqual(elsewhere, { at: "a.txt:1", sent: true });
      assert.deepInclude(quarkTold.at(-1), { key: agentKey, text: "Another thread replies" });
      assert.deepInclude(quarkTold.at(-1)?.from ?? {}, { kind: "quark", name: otherKey });

      const beforeOwn = quarkTold.length;
      for (const input of [
        { lineThread, text: "Own implicit reply" },
        { threadId: id, lineThread, text: "Own explicit reply" },
      ]) {
        const own = yield* quark.ownAgent(agentKey).call(reviewAgentService.replyOnLine, input);
        assert.deepStrictEqual(own, { at: "a.txt:1", sent: false });
      }
      assert.lengthOf(quarkTold, beforeOwn);
      const [line] = yield* quark.call(reviewService.lineThreads, { threadId: id });
      assert.deepStrictEqual(
        line?.messages.slice(-4).map(({ author, text }) => [author, text]),
        [
          ["caller", "Outside reply"],
          ["caller", "Another thread replies"],
          ["agent", "Own implicit reply"],
          ["agent", "Own explicit reply"],
        ],
      );
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect("own replies need no allowed action; other agents need message-threads", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, repository, quarkTold, told, attached } = yield* changed();
      const [section] = yield* quark.call(reviewService.thread, { threadId: id });
      if (section?.shown._tag !== "compared") throw new Error("No comparison");
      const [file] = (yield* quark.call(reviewService.files, {
        threadId: id,
        comparison: section.shown.comparison,
        whitespace: "shown",
      })).files;
      if (file === undefined) throw new Error("No file");
      const lineThread = newLineThreadId();
      yield* quark.call(reviewService.comment, {
        threadId: id,
        comparison: section.shown.comparison,
        lineThread,
        pair: file.pair,
        id: "person-comment",
        path: file.path,
        range: { side: "new", from: 1, to: 1 },
        text: "Explain",
      });
      yield* quark.permit("message-threads", false);
      const other = yield* startedThread(quark, repository.id, "Other");
      const otherKey = (yield* threadOf(quark, other.id)).agentKey;
      const sent = [told.length, quarkTold.length] as const;
      for (const input of [
        { lineThread, text: "Own implicit reply" },
        { threadId: id, lineThread, text: "Own explicit reply" },
      ]) {
        assert.deepStrictEqual(
          yield* quark.ownAgent(agentKey).call(reviewAgentService.replyOnLine, input),
          { at: "a.txt:1", sent: false },
        );
      }
      assert.deepStrictEqual([told.length, quarkTold.length], sent);
      const [line] = yield* quark.call(reviewService.lineThreads, { threadId: id });
      assert.deepStrictEqual(
        line?.messages.map(({ author, text }) => [author, text]),
        [
          ["person", "Explain"],
          ["agent", "Own implicit reply"],
          ["agent", "Own explicit reply"],
        ],
      );

      const before = yield* quark.call(reviewService.lineThreads, { threadId: id });
      const shown = attached.length;
      for (const caller of [quark.agent, quark.ownAgent(otherKey)]) {
        for (const at of [lineThread, newLineThreadId()]) {
          const result = yield* Effect.flip(
            caller.call(reviewAgentService.replyOnLine, {
              threadId: id,
              lineThread: at,
              text: "Blocked reply",
            }),
          );
          assert.strictEqual(result._tag, "PERMISSION_OFF");
        }
      }
      assert.deepStrictEqual(
        yield* quark.call(reviewService.lineThreads, { threadId: id }),
        before,
      );
      assert.deepStrictEqual([told.length, quarkTold.length], sent);
      assert.lengthOf(attached, shown);

      yield* quark.permit("message-threads", true);
      for (const [caller, text] of [
        [quark.agent, "Outside reply"],
        [quark.ownAgent(otherKey), "Other thread replies"],
      ] as const) {
        assert.deepStrictEqual(
          yield* caller.call(reviewAgentService.replyOnLine, { threadId: id, lineThread, text }),
          { at: "a.txt:1", sent: true },
        );
        assert.deepInclude(quarkTold.at(-1), { key: agentKey, text });
      }
      assert.lengthOf(quarkTold, sent[1] + 2);
      assert.lengthOf(told, sent[0]);
      assert.lengthOf(quark.asked, 0);
    }),
  );

  // Fails if an agent's mark is kept without the person's yes, if the card
  // doesn't name what it marks, or if a refusal comes after a card.
  // Fails if 200 files' details go past Matter's 8,000 characters a text: the
  // card would never show.
  it.effect("a mark for 200 files fits one card, every file named", () =>
    Effect.gen(function* () {
      const { quark, id, repository } = yield* changed({ answer: () => "confirmed" });
      const files = Array.from({ length: 200 }, (_, at) => ({
        repositoryId: repository.id,
        path: `src/components/settings/appearance/panels/${String(at).padStart(3, "0")}-theme-picker-preview.tsx`,
        pair: "a:1>b:2",
      }));
      yield* quark.agent.call(reviewAgentService.markReviewed, {
        threadId: id,
        mark: { _tag: "files", files, viewed: true },
      });
      const card = quark.asked.at(-1)?.input;
      assert.strictEqual(card?.title, "Mark 200 files viewed as yours?");
      const items = card?.details?.items ?? [];
      assert.isAtMost(items.length, 50);
      for (const item of items) assert.isAtMost(item.body?.length ?? 0, 8_000);
      const named = items.flatMap((item) => (item.body ?? "").split("\n"));
      // Each path whole, after the pair of sides its mark is kept for.
      assert.deepStrictEqual(
        named,
        files.map((file) => `${file.pair}  ${file.path}`),
      );
      assert.lengthOf(yield* quark.call(reviewService.viewed, { threadId: id }), 200);
    }),
  );

  // Fails if a long path is shortened on the card while the mark keeps it whole.
  it.effect("a mark's card shows a long path whole", () =>
    Effect.gen(function* () {
      const { quark, id, repository } = yield* changed({ answer: () => "confirmed" });
      const path = `src/${"deep/".repeat(80)}a.ts`;
      yield* quark.agent.call(reviewAgentService.markReviewed, {
        threadId: id,
        mark: {
          _tag: "files",
          files: [{ repositoryId: repository.id, path, pair: "a:1>b:2" }],
          viewed: true,
        },
      });
      const card = quark.asked.at(-1)?.input;
      assert.strictEqual(card?.rows?.[0]?.value, path);
      assert.deepStrictEqual(
        (card?.details?.items ?? []).map((item) => item.body),
        [`a:1>b:2  ${path}`],
      );
    }),
  );

  // Fails if marks past what one card holds are shortened to fit, or asked at all.
  it.effect("marks no card can show whole are refused before any card", () =>
    Effect.gen(function* () {
      const { quark, id, repository } = yield* changed({ answer: () => "confirmed" });
      const files = Array.from({ length: 200 }, (_, at) => ({
        repositoryId: repository.id,
        path: `${String(at).padStart(3, "0")}/${"x".repeat(4000)}`,
        pair: "a:1>b:2",
      }));
      const asked = quark.asked.length;
      const refused = yield* Effect.flip(
        quark.agent.call(reviewAgentService.markReviewed, {
          threadId: id,
          mark: { _tag: "files", files, viewed: true },
        }),
      );
      assert.strictEqual(refused._tag, "MARKS_TOO_LARGE");
      assert.lengthOf(quark.asked, asked);
      assert.deepStrictEqual(yield* quark.call(reviewService.viewed, { threadId: id }), []);
    }),
  );

  it.effect("an agent's review marks become the person's only by their yes on Matter's card", () =>
    Effect.gen(function* () {
      let answer: "confirmed" | "cancelled" = "confirmed";
      const { quark, id, repository } = yield* changed({ answer: () => answer });
      const diff = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
      const file = diff._tag === "files" ? diff.repositories[0]?.files?.[0] : undefined;
      if (file === undefined) throw new Error("No file");
      const mark = { repositoryId: repository.id, path: file.path, pair: file.pair };
      const files = { _tag: "files", files: [mark], viewed: true } as const;
      const thread = (point: number | null) => ({
        threadId: id,
        mark: { _tag: "thread", point } as const,
      });
      const reviewed = () =>
        Effect.map(
          quark.call(reviewService.sinceReview, { threadId: id }),
          (since) => since.reviewed,
        );

      yield* quark.agent.call(reviewAgentService.markReviewed, { threadId: id, mark: files });
      assert.strictEqual(quark.asked[0]?.input.title, "Mark 1 file viewed as yours?");
      assert.include(JSON.stringify(quark.asked[0]?.input.rows), file.path);
      assert.deepStrictEqual(yield* quark.call(reviewService.viewed, { threadId: id }), [mark]);

      answer = "cancelled";
      const declined = yield* Effect.flip(
        quark.agent.call(reviewAgentService.markReviewed, thread(1)),
      );
      assert.strictEqual(declined._tag, "DECLINED");
      assert.isNull(yield* reviewed());

      answer = "confirmed";
      yield* quark.agent.call(reviewAgentService.markReviewed, thread(1));
      assert.strictEqual(
        quark.asked.at(-1)?.input.title,
        "Mark this thread reviewed up to Turn 1 as yours?",
      );
      assert.strictEqual(quark.asked.at(-1)?.input.rows?.[0]?.label, "Turn 1");
      assert.strictEqual((yield* reviewed())?.point, 1);
      yield* quark.agent.call(reviewAgentService.markReviewed, thread(null));
      assert.strictEqual(quark.asked.at(-1)?.input.title, "Clear your review mark on this thread?");
      assert.isNull(yield* reviewed());

      const asked = quark.asked.length;
      const unknown = yield* Effect.flip(
        quark.agent.call(reviewAgentService.markReviewed, thread(99)),
      );
      assert.strictEqual(unknown._tag, "GIT_INPUT_INVALID");
      yield* quark.permit("change-threads", false);
      const off = yield* Effect.flip(quark.agent.call(reviewAgentService.markReviewed, thread(1)));
      assert.strictEqual(off._tag, "PERMISSION_OFF");
      assert.lengthOf(quark.asked, asked);
      // The person's own tick still works with the action off.
      yield* quark.call(reviewService.markViewed, { threadId: id, ...mark, viewed: false });
      assert.deepStrictEqual(yield* quark.call(reviewService.viewed, { threadId: id }), []);
    }),
  );

  it.effect(
    "the person's comment, reply, Resolve, Viewed and review checkpoint work with agent actions off",
    () =>
      Effect.gen(function* () {
        const { quark, id, told, quarkTold, repository } = yield* changed();
        const [section] = yield* quark.call(reviewService.thread, { threadId: id });
        if (section?.shown._tag !== "compared") throw new Error("No comparison");
        const comparison = section.shown.comparison;
        const {
          files: [file],
        } = yield* quark.call(reviewService.files, {
          threadId: id,
          comparison,
          whitespace: "shown",
        });
        if (file === undefined) throw new Error("No file");
        yield* quark.permit("message-threads", false);
        yield* quark.permit("change-threads", false);
        const lineThread = newLineThreadId();
        const before = told.length;
        const notices = quarkTold.length;
        yield* quark.call(reviewService.comment, {
          threadId: id,
          comparison,
          lineThread,
          pair: file.pair,
          id: "person-comment",
          path: file.path,
          range: { side: "new", from: 1, to: 1 },
          text: "Why this line?",
        });
        yield* quark.call(reviewService.replyLine, {
          threadId: id,
          lineThread,
          id: "person-reply",
          text: "Keep it",
        });
        assert.deepStrictEqual(
          told.slice(before).map((message) => message.text),
          ["Why this line?", "Keep it"],
        );
        assert.lengthOf(quarkTold, notices);
        yield* quark.call(reviewService.resolveLine, { threadId: id, lineThread, resolved: true });
        const [line] = yield* quark.call(reviewService.lineThreads, { threadId: id });
        assert.isTrue(line?.resolved);
        assert.deepStrictEqual(
          line?.messages.map((message) => message.author),
          ["person", "person"],
        );
        const mark = { repositoryId: repository.id, path: file.path, pair: file.pair };
        yield* quark.call(reviewService.markViewed, { threadId: id, ...mark, viewed: true });
        assert.deepStrictEqual(yield* quark.call(reviewService.viewed, { threadId: id }), [mark]);
        yield* quark.call(reviewService.markReviewed, { threadId: id, point: 1 });
        assert.strictEqual(
          (yield* quark.call(reviewService.sinceReview, { threadId: id })).reviewed?.point,
          1,
        );
        assert.lengthOf(quark.asked, 0);
      }),
  );

  it.effect("pages whole line messages and Viewed marks and refuses a stale cursor", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey } = yield* changed({ permissions: { "message-threads": true } });
      const diff = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
      if (diff._tag !== "files") throw new Error("No diff");
      const repository = diff.repositories[0];
      const file = repository?.files?.[0];
      if (repository?.comparison == null || file === undefined) throw new Error("No comparison");
      const { lineThread } = yield* quark.agent.call(reviewAgentService.commentOnLines, {
        threadId: id,
        comparison: repository.comparison,
        pair: file.pair,
        path: file.path,
        range: { side: "new", from: 1, to: 1 },
        text: "Read every answer",
      });
      for (let n = 0; n < 8; n++)
        yield* quark.ownAgent(agentKey).call(reviewAgentService.replyOnLine, {
          lineThread,
          text:
            n === 7
              ? `${n}:${"\u0001".repeat(16_000)}`
              : `${n}:${"details ".repeat(1000).trimEnd()}`,
        });
      const entries = [];
      const first = yield* quark.agent.call(reviewService.readThreadComments, { threadId: id });
      assert.isNotNull(first.next);
      let page = first;
      for (;;) {
        assert.isBelow(Buffer.byteLength(JSON.stringify(page)), 64 * 1024);
        entries.push(...page.entries);
        if (page.next === null) break;
        page = yield* quark.agent.call(reviewService.readThreadComments, {
          threadId: id,
          cursor: page.next,
        });
      }
      const messages = entries.filter((entry) => entry._tag === "message");
      assert.lengthOf(messages, 9);
      assert.isTrue(messages.at(-1)?.truncated);
      yield* quark
        .ownAgent(agentKey)
        .call(reviewAgentService.replyOnLine, { lineThread, text: "Later" });
      const stale = yield* Effect.flip(
        quark.agent.call(reviewService.readThreadComments, {
          threadId: id,
          cursor: first.next ?? "",
        }),
      );
      assert.strictEqual(stale._tag, "PAGE_STALE");
      assert.isNotEmpty(stale.guidance);
    }),
  );

  it.effect(
    "every review tool refuses a supplied wrong id instead of acting on its own thread",
    () =>
      Effect.gen(function* () {
        const { quark, agentKey, repository } = yield* changed({
          permissions: { "message-threads": true },
        });
        const own = quark.ownAgent(agentKey);
        const cases = [
          ["read_thread_diff", {}],
          ["read_thread_history", {}],
          ["read_thread_comments", {}],
          [
            "comment_on_lines",
            {
              comparison: { repository: repository.id, from: "a".repeat(40), to: "b".repeat(40) },
              pair: "pair",
              path: "a.txt",
              range: { side: "new", from: 1, to: 1 },
              text: "Here",
            },
          ],
          ["reply_on_line", { lineThread: "l00000000000", text: "Here" }],
          ["resolve_line", { lineThread: "l00000000000", resolved: true }],
          ["mark_reviewed", { mark: { _tag: "thread", point: 1 } }],
          ["restore_files", { target: { kind: "thread", point: 1 } }],
          ["continue_after_turn", { point: 1, files: false }],
          ["open_in_editor", {}],
        ] as const;
        for (const [name, input] of cases) {
          const failure = yield* own.mcp(`matter_quark_${name}`, {
            ...input,
            threadId: "t00000000000",
          });
          assert.include(JSON.stringify(failure), "THREAD_NOT_FOUND", name);
          assert.include(JSON.stringify(failure), "guidance", name);
        }
        assert.lengthOf(quark.asked, 0);
      }),
  );

  it.effect(
    "restores exactly the approved file through the same card, and refuses changed files",
    () =>
      Effect.gen(function* () {
        let folder = "";
        let drift = false;
        const code = yield* changed({
          answer: () => {
            if (drift) writeFileSync(join(folder, "a.txt"), "person's edit\n");
            return "confirmed";
          },
        });
        folder = code.folder;
        const { quark, id, agentKey } = code;
        const input = { target: { kind: "thread", point: 1 } as const };
        yield* quark.permit("change-threads", false);
        assert.strictEqual(
          (yield* Effect.flip(
            quark.ownAgent(agentKey).call(reviewAgentService.restoreFiles, input),
          ))._tag,
          "PERMISSION_OFF",
        );
        assert.lengthOf(quark.asked, 0);
        yield* quark.permit("change-threads", true);
        yield* quark.ownAgent(agentKey).call(reviewAgentService.restoreFiles, input);
        assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), "turn 1\n");
        assert.include(JSON.stringify(quark.asked[0]?.input), "a.txt");
        writeFileSync(join(folder, "a.txt"), "turn 2\n");
        drift = true;
        assert.strictEqual(
          (yield* Effect.flip(
            quark.agent.call(reviewAgentService.restoreFiles, { threadId: id, ...input }),
          ))._tag,
          "THREAD_CHANGED",
        );
        assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), "person's edit\n");
      }),
  );

  it.effect("continues after an earlier turn only after the person's card and refuses drift", () =>
    Effect.gen(function* () {
      let folder = "";
      let drift = false;
      const {
        quark,
        id,
        folder: at,
        agentKey,
        forks,
      } = yield* changed({
        answer: () => {
          if (drift) writeFileSync(join(folder, "a.txt"), "person's edit\n");
          return "confirmed";
        },
      });
      folder = at;
      const input = { threadId: id, point: 1, files: true };
      yield* quark.permit("change-threads", false);
      assert.strictEqual(
        (yield* Effect.flip(quark.agent.call(reviewAgentService.continueAfterTurn, input)))._tag,
        "PERMISSION_OFF",
      );
      assert.lengthOf(quark.asked, 0);
      yield* quark.permit("change-threads", true);
      drift = true;
      assert.strictEqual(
        (yield* Effect.flip(quark.agent.call(reviewAgentService.continueAfterTurn, input)))._tag,
        "THREAD_CHANGED",
      );
      assert.lengthOf(forks, 0);
      drift = false;
      yield* quark.agent.call(reviewAgentService.continueAfterTurn, {
        threadId: id,
        point: 1,
        files: false,
      });
      assert.notStrictEqual(forks[0]?.key, agentKey);
      assert.strictEqual((yield* threadOf(quark, id)).agentKey, forks[0]?.key);
      assert.include(JSON.stringify(quark.asked.at(-1)?.input), "conversation");
    }),
  );

  // Fails if a repository with nothing to list answers a bare tag ("unchanged").
  it.effect("a repository with nothing to compare says why in a sentence", () =>
    Effect.gen(function* () {
      const { quark, id } = yield* changed();
      const { latest } = yield* quark.call(reviewService.sinceReview, { threadId: id });
      if (latest === null) throw new Error("No point");
      yield* quark.call(reviewService.markReviewed, { threadId: id, point: latest });
      const diff = yield* quark.agent.call(threadListService.readThreadDiff, {
        threadId: id,
        compare: { _tag: "sinceReview" },
      });
      if (diff._tag !== "files") throw new Error("No repositories");
      assert.strictEqual(diff.repositories[0]?.why, "Nothing changed in it.");
    }),
  );

  // Fails if the own agent's restore waits for its own turn to end (it calls
  // only inside one), or if another agent's restore stops waiting for it.
  it.effect(
    "the thread's own agent restores in its turn on the person's card; another agent waits for it",
    () =>
      Effect.gen(function* () {
        const { quark, id, folder, agentKey, turn } = yield* changed({ answer: () => "confirmed" });
        const target = { kind: "thread", point: 1 } as const;
        yield* turn(agentKey, true);
        const other = yield* Effect.flip(
          quark.agent.call(reviewAgentService.restoreFiles, { threadId: id, target }),
        );
        assert.strictEqual(other._tag, "AGENT_WORKING");
        assert.lengthOf(quark.asked, 0);
        yield* quark.ownAgent(agentKey).call(reviewAgentService.restoreFiles, { target });
        assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), "turn 1\n");
        assert.lengthOf(quark.asked, 1);
      }),
  );

  // Fails if the thread's own agent can rewind the conversation it speaks in.
  it.effect("continue after a turn is refused to the thread's own agent, with what to do", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, forks, turn } = yield* changed({ answer: () => "confirmed" });
      yield* turn(agentKey, true);
      const refused = yield* Effect.flip(
        quark.ownAgent(agentKey).call(reviewAgentService.continueAfterTurn, {
          point: 1,
          files: false,
        }),
      );
      assert.strictEqual(refused._tag, "NOT_FOR_OWN_AGENT");
      const told = yield* quark
        .ownAgent(agentKey)
        .mcp("matter_quark_continue_after_turn", { point: 1, files: false });
      assert.include(JSON.stringify(told), "restore_files");
      assert.lengthOf(quark.asked, 0);
      assert.lengthOf(forks, 0);
      assert.strictEqual((yield* threadOf(quark, id)).agentKey, agentKey);
    }),
  );

  it.effect(
    "the person's restore and continue controls remain available with agent actions off",
    () =>
      Effect.gen(function* () {
        const { quark, id, folder } = yield* changed({ answer: () => "confirmed" });
        yield* quark.permit("change-threads", false);
        yield* quark.call(reviewService.restore, {
          threadId: id,
          target: { kind: "thread", point: 1 },
        });
        assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), "turn 1\n");
        yield* quark.call(reviewService.editFrom, { threadId: id, point: 1, files: false });
        assert.lengthOf(quark.asked, 2);
      }),
  );
});
