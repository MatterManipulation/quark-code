// Conversations on lines: the person's comment starts one and goes to the
// agent with its id; the agent answers on it with its tool; the person
// writes again, resolves it or opens it again; a later turn that changes its
// lines makes it outdated.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { reviewAgentService, reviewService } from "../../src/review/service.ts";
import type { LineThreadId, ThreadId } from "../../src/stored/ids.ts";
import { STORE_FILE } from "../../src/stored/store.ts";
import {
  type Code,
  folderOf,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";

const checked = (quark: Code, id: ThreadId) =>
  Effect.map(quark.read(reviewService.checked), (all) => all[id] ?? 0);

/** A thread whose a.txt changed, and the person's comment on its lines 2–3. */
const commentedWith = (outside: Parameters<typeof withRepository>[2] = {}) =>
  Effect.gen(function* () {
    const code = yield* withRepository({ "a.txt": "one\ntwo\nthree\nfour\n" }, {}, outside);
    const { id, membership } = yield* startedThread(code.quark, code.repository.id);
    const folder = folderOf(code.quark, id, membership);
    writeFileSync(join(folder, "a.txt"), "one\nTWO\nthree\nfour\n");
    const [section] = yield* code.quark.call(reviewService.thread, { threadId: id });
    if (section?.shown._tag !== "compared") throw new Error("not compared");
    const lineThread = "lfirst000001" as LineThreadId;
    yield* code.quark.call(reviewService.comment, {
      threadId: id,
      comparison: section.shown.comparison,
      lineThread,
      pair: "p",
      id: "c1",
      path: "a.txt",
      range: { side: "new", from: 2, to: 3 },
      text: "Why upper case?",
    });
    const { agentKey } = yield* threadOf(code.quark, id);
    return { ...code, id, folder, lineThread, agentKey };
  });
const commented = commentedWith();

/** Writes rows into Code's store as if kept before: `count` messages on the
 * line thread, or line threads on the thread, beside what is there. */
const kept = (quark: Code, write: (db: Database.Database) => void) =>
  Effect.sync(() => {
    const db = new Database(join(quark.dataDir, STORE_FILE));
    try {
      db.transaction(() => write(db))();
    } finally {
      db.close();
    }
  });
const messagesUpTo = (quark: Code, lineThread: LineThreadId, count: number) =>
  kept(quark, (db) => {
    const insert = db.prepare(
      "INSERT INTO line_messages (line_thread_id, n, id, author, text, at) VALUES (?, ?, ?, 'person', 'Again', 1)",
    );
    // The comment is message 1.
    for (let n = 2; n <= count; n += 1) insert.run(lineThread, n, `m${n}`);
  });
const lineThreadsUpTo = (quark: Code, id: ThreadId, count: number) =>
  kept(quark, (db) => {
    const insert = db.prepare(
      `INSERT INTO line_threads (id, thread_id, repository_id, path, pair, side, from_line, to_line, quoted, at)
       SELECT ?, ?, repository_id, path, pair, side, from_line, to_line, quoted, at FROM line_threads LIMIT 1`,
    );
    // The comment's is the first.
    for (let n = 2; n <= count; n += 1) insert.run(`lkept${String(n).padStart(7, "0")}`, id);
  });

const shown = (quark: Code, id: ThreadId) =>
  quark.call(reviewService.lineThreads, { threadId: id });

describe("A conversation on lines", () => {
  it.effect("holds 200 messages, and refuses the 201st before it is sent or kept", () =>
    Effect.gen(function* () {
      const { quark, id, lineThread, agentKey, told } = yield* commented;
      yield* messagesUpTo(quark, lineThread, 199);
      // The 200th is the person's, and kept.
      yield* quark.call(reviewService.replyLine, {
        threadId: id,
        lineThread,
        id: "c200",
        text: "Last",
      });
      assert.lengthOf((yield* shown(quark, id))[0]?.messages ?? [], 200);
      const sent = told.length;
      const person = yield* Effect.flip(
        quark.call(reviewService.replyLine, { threadId: id, lineThread, id: "c201", text: "More" }),
      );
      assert.deepStrictEqual(
        [person._tag, person.message],
        ["LINE_THREAD_FULL", "This conversation holds as many messages as it can (200)."],
      );
      const agent = yield* Effect.flip(
        quark.ownAgent(agentKey).call(reviewAgentService.replyOnLine, { lineThread, text: "More" }),
      );
      assert.strictEqual(agent._tag, "LINE_THREAD_FULL");
      assert.strictEqual(told.length, sent);
      assert.lengthOf((yield* shown(quark, id))[0]?.messages ?? [], 200);
    }),
  );

  it.effect("of two replies sent together for its last room, the second is refused unsent", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const go = yield* Deferred.make<void>();
      let holds = false;
      const { quark, id, lineThread, told } = yield* commentedWith({
        // The first reply's agent is held opening, in the thread's lane.
        openWaits: () => {
          if (!holds) return undefined;
          holds = false;
          return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(go));
        },
      });
      yield* messagesUpTo(quark, lineThread, 199);
      const sent = told.length;
      const reply = (at: string) =>
        quark.call(reviewService.replyLine, { threadId: id, lineThread, id: at, text: at });
      holds = true;
      const first = yield* Effect.forkChild(reply("c200"));
      yield* Deferred.await(reached);
      const second = yield* Effect.forkChild(Effect.flip(reply("c201")));
      for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
      yield* Deferred.succeed(go, undefined);
      yield* Fiber.join(first);
      assert.strictEqual((yield* Fiber.join(second))._tag, "LINE_THREAD_FULL");
      assert.deepStrictEqual(
        told.slice(sent).map((each) => each.id),
        ["c200"],
      );
      assert.lengthOf((yield* shown(quark, id))[0]?.messages ?? [], 200);
    }),
  );

  it.effect("a thread holds 500 conversations, and refuses the 501st before it is sent", () =>
    Effect.gen(function* () {
      const { quark, id, told } = yield* commented;
      yield* lineThreadsUpTo(quark, id, 499);
      const [section] = yield* quark.call(reviewService.thread, { threadId: id });
      if (section?.shown._tag !== "compared") throw new Error("not compared");
      const { comparison } = section.shown;
      const comment = (lineThread: string, at: string) =>
        quark.call(reviewService.comment, {
          threadId: id,
          comparison,
          lineThread: lineThread as LineThreadId,
          pair: "p",
          id: at,
          path: "a.txt",
          range: { side: "new", from: 2, to: 2 },
          text: "Here too",
        });
      yield* comment("lfivehundred", "c500");
      assert.lengthOf(yield* shown(quark, id), 500);
      const sent = told.length;
      const refused = yield* Effect.flip(comment("lfiveoh00001", "c501"));
      assert.deepStrictEqual(
        [refused._tag, refused.message],
        ["LINE_THREADS_FULL", "This thread holds as many conversations on lines as it can (500)."],
      );
      assert.strictEqual(told.length, sent);
      assert.lengthOf(yield* shown(quark, id), 500);
    }),
  );

  it.effect("is kept on its lines: the agent answers there and the person writes again", () =>
    Effect.gen(function* () {
      const { quark, id, lineThread, agentKey, told } = yield* commented;
      const [started] = yield* shown(quark, id);
      assert.deepStrictEqual(started?.quoted, "TWO\nthree");
      assert.deepStrictEqual(
        started?.messages.map((each) => [each.author, each.text]),
        [["person", "Why upper case?"]],
      );

      const before = yield* checked(quark, id);
      const wrong = yield* Effect.flip(
        quark.ownAgent(agentKey).call(reviewAgentService.replyOnLine, {
          threadId: "t00000000000",
          lineThread,
          text: "Wrong thread",
        }),
      );
      assert.strictEqual(wrong._tag, "THREAD_NOT_FOUND");

      const replied = yield* quark.ownAgent(agentKey).call(reviewAgentService.replyOnLine, {
        threadId: id,
        lineThread,
        text: "It names a constant.",
      });
      assert.deepStrictEqual(replied, { at: "a.txt:2-3", sent: false });
      // A panel open reads again at the move; one opened later reads it fresh.
      assert.isAbove(yield* checked(quark, id), before);
      yield* quark.call(reviewService.replyLine, {
        threadId: id,
        lineThread,
        id: "c2",
        text: "Make it lower case.",
      });
      const [now] = yield* shown(quark, id);
      assert.deepStrictEqual(
        now?.messages.map((each) => [each.author, each.text]),
        [
          ["person", "Why upper case?"],
          ["agent", "It names a constant."],
          ["person", "Make it lower case."],
        ],
      );
      const again = told.at(-1);
      assert.strictEqual(again?.text, "Make it lower case.");
      assert.deepStrictEqual(again?.context?.at(-1), {
        kind: "text",
        title: "a.txt:2–3",
        text: "a.txt, lines 2–3\nTWO\nthree\n\nlfirst000001: answer on these lines with matter_code_reply_on_line.",
      });
    }),
  );

  it.effect("refuses another agent's reply if messaging turns off while its target opens", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const go = yield* Deferred.make<void>();
      let holds = false;
      const { quark, id, lineThread, told, quarkTold } = yield* commentedWith({
        openWaits: () => {
          if (!holds) return undefined;
          holds = false;
          return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(go));
        },
      });
      yield* quark.permit("message-threads", true);
      const before = yield* shown(quark, id);
      const sent = [told.length, quarkTold.length];
      holds = true;
      const reply = yield* Effect.forkChild(
        Effect.flip(
          quark.agent.call(reviewAgentService.replyOnLine, {
            threadId: id,
            lineThread,
            text: "Must not arrive",
          }),
        ),
      );
      yield* Deferred.await(reached);
      yield* quark.permit("message-threads", false);
      yield* Deferred.succeed(go, undefined);
      assert.strictEqual((yield* Fiber.join(reply))._tag, "PERMISSION_OFF");
      assert.deepStrictEqual(yield* shown(quark, id), before);
      assert.deepStrictEqual([told.length, quarkTold.length], sent);
    }),
  );

  it.effect("requires a thread id outside its own agent and refuses another thread's line id", () =>
    Effect.gen(function* () {
      const { quark, lineThread, agentKey, repository } = yield* commented;
      const refused = (key: string | null, at: LineThreadId) =>
        Effect.map(
          Effect.flip(
            key === null
              ? quark.agent.call(reviewAgentService.replyOnLine, { lineThread: at, text: "Hi" })
              : quark
                  .ownAgent(key)
                  .call(reviewAgentService.replyOnLine, { lineThread: at, text: "Hi" }),
          ),
          (failure) => failure._tag,
        );
      assert.strictEqual(
        yield* refused(agentKey, "lnothing0001" as LineThreadId),
        "LINE_THREAD_NOT_FOUND",
      );
      // Matter's own agent can't, while this is the only thread there is,
      // so nothing but the caller can tell the two apart.
      assert.strictEqual(yield* refused(null, lineThread), "THREAD_REQUIRED");
      // Nor can another thread's agent.
      const other = yield* startedThread(quark, repository.id, "Another task");
      const { agentKey: otherKey } = yield* threadOf(quark, other.id);
      assert.strictEqual(yield* refused(otherKey, lineThread), "LINE_THREAD_NOT_FOUND");
    }),
  );

  it.effect("is resolved by the person and opened again", () =>
    Effect.gen(function* () {
      const { quark, id, lineThread } = yield* commented;
      yield* quark.call(reviewService.resolveLine, { threadId: id, lineThread, resolved: true });
      assert.isTrue((yield* shown(quark, id))[0]?.resolved);
      yield* quark.call(reviewService.resolveLine, { threadId: id, lineThread, resolved: false });
      assert.isFalse((yield* shown(quark, id))[0]?.resolved);
    }),
  );

  it.effect("goes outdated once a later turn changes the lines it was written on", () =>
    Effect.gen(function* () {
      const { quark, id, folder, agentKey, turn } = yield* commented;
      const turnWriting = (files: Record<string, string>) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("2 seconds");
          const at = yield* checked(quark, id);
          yield* turn(agentKey, true);
          yield* quark.until(reviewService.checked, (all) => (all[id] ?? 0) > at);
          for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
          yield* turn(agentKey, false);
          yield* quark.until(reviewService.checked, (all) => (all[id] ?? 0) > at + 1);
        });
      // A turn that changes the file elsewhere: the lines are still there, as they were.
      yield* turnWriting({ "a.txt": "zero\none\nTWO\nthree\nfour\n" });
      assert.isFalse((yield* shown(quark, id))[0]?.outdated);
      yield* turnWriting({ "a.txt": "zero\none\ntwo\nthree\nfour\n" });
      const [outdated] = yield* shown(quark, id);
      assert.isTrue(outdated?.outdated);
      // It stays readable, with the lines it was written on.
      assert.strictEqual(outdated?.quoted, "TWO\nthree");
    }),
  );
});
