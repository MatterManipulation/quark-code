import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { gluonKey, type MethodRef } from "@matter/sdk";
import Database from "better-sqlite3";
import * as Effect from "effect/Effect";
import { holdsService } from "../src/around/holds-service.ts";
import { openInService } from "../src/around/service.ts";
import { describedPath } from "../src/described-path.ts";
import { Comparison } from "../src/domain/diffs/shapes.ts";
import { gitToolsService } from "../src/git/tools-service.ts";
import { threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import { reviewAgentService } from "../src/review/service.ts";
import type { LineThreadId, MembershipId, RepositoryId, ThreadId } from "../src/stored/ids.ts";
import { STORE_FILE } from "../src/stored/store.ts";
import { threadsService } from "../src/threads/service.ts";
import { offScreen } from "./domain/testing.ts";
import { inStore, withCode } from "./threads-testing.ts";

const threadId = "tfirst000001" as ThreadId;
const otherId = "tother000001" as ThreadId;
const gone = "tmissing0001" as ThreadId;
const repositoryId = "rfirst000001" as RepositoryId;
const membershipId = "mfirst000001" as MembershipId;
const lineThread = "lfirst000001" as LineThreadId;
const head = "a".repeat(40);
const at = { threadId, membershipId };
const shown = {
  head,
  tree: head,
  branch: "code/login",
  files: ["src/login.ts", "test/login.ts", "README.md"] as const,
};
const gluon = {
  quark: {
    id: "projects",
    installation: "9b0c1d2e-0000-4000-8000-000000000002",
    title: "Projects",
  },
  kind: "project",
  id: "private-project-id",
  title: "Launch plan",
};
const namedItem = { quark: gluon.quark.id, kind: gluon.kind, id: gluon.id };
const comparison = new Comparison({ repository: repositoryId, from: head, to: head });
const comment = {
  threadId,
  comparison,
  pair: "pair",
  path: "src/login.ts",
  range: { side: "new" as const, from: 12, to: 14 },
  text: "PRIVATE FILE CONTENT",
};

/** A previous run's records, with no clones or hosts to consult. Each name
 * differs from its id. Settled threads keep the fixture's absent worktrees. */
const fixtureWith = (
  title = "Fix login",
  held = [gluon],
  prs = 1,
  worktree: "present" | "removed" = "present",
  samePr = false,
) =>
  Effect.gen(function* () {
    const code = yield* withCode(
      {
        permissions: {
          repositories: true,
          "start-threads": true,
          "message-threads": true,
          "change-threads": true,
          git: true,
        },
      },
      { poller: offScreen },
    );
    yield* code.quark.stop;
    const db = new Database(join(code.quark.dataDir, STORE_FILE));
    try {
      db.transaction(() => {
        db.prepare(
          "INSERT INTO repositories (id, title, trust) VALUES (?, 'api', 'untrusted')",
        ).run(repositoryId);
        const thread = db.prepare(
          "INSERT INTO threads (id, agent_key, title, place, position, active_at, settled_at, settled_reason) VALUES (?, ?, ?, 'settled', ?, 0, 0, 'byHand')",
        );
        thread.run(threadId, "first-agent", title, 1);
        thread.run(otherId, "other-agent", "Ship release", 2);
        db.prepare(
          "INSERT INTO thread_repositories (id, thread_id, repository_id, folder, worktree, branch, base, port) VALUES (?, ?, ?, 'api', ?, 'code/login', ?, ?)",
        ).run(
          membershipId,
          threadId,
          repositoryId,
          worktree,
          head,
          worktree === "present" ? 4173 : null,
        );
        db.prepare("INSERT INTO sends (thread_id, message) VALUES (?, ?)").run(
          threadId,
          JSON.stringify({ id: "first-message", text: "PRIVATE MESSAGE" }),
        );
        db.prepare(
          "INSERT INTO line_threads (id, thread_id, repository_id, path, pair, side, from_line, to_line, quoted, at) VALUES (?, ?, ?, 'src/login.ts', 'pair', 'new', 12, 14, 'PRIVATE FILE CONTENT', 0)",
        ).run(lineThread, threadId, repositoryId);
        db.prepare(
          "INSERT INTO pull_requests (thread_repository_id, host, owner, name, number, branch, summary) VALUES (?, 'github.com', 'fixture', 'api', 42, 'code/login', ?)",
        ).run(membershipId, JSON.stringify({ title: "Fix the login", base: "main", head }));
        for (const [position, item] of held.entries())
          db.prepare(
            "INSERT INTO thread_holds (thread_id, gluon_key, gluon, position) VALUES (?, ?, ?, ?)",
          ).run(threadId, gluonKey(item), JSON.stringify(item), position);
        for (let n = 1; n < prs; n++) {
          const repository = `rlist${String(n).padStart(7, "0")}`;
          const membership = `mlist${String(n).padStart(7, "0")}`;
          db.prepare("INSERT INTO repositories (id, title, trust) VALUES (?, ?, 'untrusted')").run(
            repository,
            `repo-${n}`,
          );
          db.prepare(
            "INSERT INTO thread_repositories (id, thread_id, repository_id, folder, worktree, branch, base, port) VALUES (?, ?, ?, ?, 'present', 'code/login', ?, ?)",
          ).run(membership, threadId, repository, `repo-${n}`, head, 4173 + n);
          db.prepare(
            "INSERT INTO pull_requests (thread_repository_id, host, owner, name, number, branch, summary) VALUES (?, 'github.com', 'fixture', ?, ?, 'code/login', ?)",
          ).run(
            membership,
            samePr ? "api" : `repo-${n}`,
            samePr ? 42 : 42 + n,
            JSON.stringify({ title: `Change ${n}`, base: "main", head }),
          );
        }
      })();
    } finally {
      db.close();
    }
    yield* code.quark.restart;
    return code;
  });
const fixture = fixtureWith();
type Code = Effect.Success<typeof fixture>;

const snapshot = (code: Code) =>
  JSON.stringify({
    store: inStore(code.quark, (db) =>
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .all()
        .map((row) => {
          const { name } = row as { name: string };
          return [name, db.prepare(`SELECT * FROM "${name}"`).all()];
        }),
    ),
    sent: code.sent,
    told: code.told,
    asked: code.quark.asked,
    notified: code.quark.notified,
    agents: code.quark.agents.opened,
  });

const check = <I, O, E>(
  code: Code,
  ref: MethodRef<I, O, E, string, string, true>,
  input: I,
  expected: string | undefined,
) =>
  Effect.gen(function* () {
    const before = snapshot(code);
    const line = yield* code.describe(ref, ...([input] as I extends void ? [] : [I]));
    assert.strictEqual(line, expected);
    if (line !== undefined) {
      assert.isAtMost([...line].length, 120);
      for (const hidden of [
        threadId,
        repositoryId,
        membershipId,
        lineThread,
        gluon.id,
        "PRIVATE",
        "secret-value",
      ])
        assert.notInclude(line, hidden);
    }
    if (
      typeof input === "object" &&
      input !== null &&
      "threadId" in input &&
      input.threadId === threadId
    ) {
      const { threadId: _threadId, ...implicit } = input;
      if (ref !== threadListService.answerThreadQuestion)
        assert.strictEqual(
          yield* code.quark
            .ownAgent("first-agent")
            .describe(ref, ...([implicit as I] as I extends void ? [] : [I])),
          expected,
          "the own agent may omit its thread",
        );
      assert.strictEqual(
        yield* code.quark
          .ownAgent("unrelated-agent")
          .describe(ref, ...([implicit as I] as I extends void ? [] : [I])),
        undefined,
        "an unrelated agent has no implicit thread",
      );
      assert.strictEqual(
        yield* code.quark
          .ownAgent("other-agent")
          .describe(ref, ...([input] as I extends void ? [] : [I])),
        expected,
        "the explicit thread wins over the asker",
      );
      if ("membershipId" in input)
        assert.isUndefined(
          yield* code.quark
            .ownAgent("other-agent")
            .describe(ref, ...([implicit as I] as I extends void ? [] : [I])),
          "a membership cannot redirect the asker's own thread",
        );
    }
    assert.strictEqual(
      snapshot(code),
      before,
      "describing must leave the store and outside world alone",
    );
  });

const cases = [
  {
    name: "create_repository",
    run: (c: Code) =>
      check(c, repositoriesService.createRepository, { title: "api" }, "Create repository api"),
  },
  {
    name: "cancel_repository_clone",
    run: (c: Code) =>
      check(
        c,
        repositoriesService.cancelRepositoryClone,
        { id: repositoryId },
        "Cancel cloning api",
      ),
    absent: (c: Code) =>
      check(c, repositoriesService.cancelRepositoryClone, { id: "rmissing0001" }, undefined),
  },
  {
    name: "send_now",
    run: (c: Code) =>
      check(c, threadsService.sendNow, { threadId }, "Send the held first message to Fix login"),
    absent: (c: Code) => check(c, threadsService.sendNow, { threadId: gone }, undefined),
  },
  {
    name: "set_up_worktree",
    run: (c: Code) =>
      check(c, threadsService.setUpWorktree, { membershipId }, "Set up api · code/login again"),
    absent: (c: Code) =>
      check(c, threadsService.setUpWorktree, { membershipId: "mmissing0001" }, undefined),
  },
  {
    name: "commit",
    run: (c: Code) =>
      check(
        c,
        gitToolsService.commit,
        { ...at, shown, message: "Fix the token refresh\n\nPRIVATE FILE CONTENT" },
        "Commit 3 files in api: Fix the token refresh",
      ),
    absent: (c: Code) => check(c, gitToolsService.commit, { ...at, shown }, undefined),
  },
  {
    name: "update_from_origin",
    run: (c: Code) =>
      check(
        c,
        gitToolsService.updateFromOrigin,
        { ...at, head, remote: head, branch: "code/login" },
        "Merge origin/code/login into api in Fix login",
      ),
    absent: (c: Code) =>
      check(
        c,
        gitToolsService.updateFromOrigin,
        { ...at, threadId: gone, head, remote: head, branch: "code/login" },
        undefined,
      ),
  },
  {
    name: "push",
    run: (c: Code) =>
      check(c, gitToolsService.push, { ...at, head }, "Push api to origin from Fix login"),
    absent: (c: Code) => check(c, gitToolsService.push, { ...at, threadId: gone, head }, undefined),
  },
  {
    name: "open_pull_request",
    run: (c: Code) =>
      Effect.andThen(
        check(
          c,
          gitToolsService.openPullRequest,
          { ...at, head, title: "Refresh the token" },
          // A kept pull request (#42 here) is never named: the host says, as
          // the call runs, whether one is opened or an open one taken up.
          "Open a pull request for api from Fix login: Refresh the token",
        ),
        check(
          c,
          gitToolsService.openPullRequest,
          { ...at, head, title: "Refresh the token", reviewers: ["ada", "acme/web"] },
          "Open a pull request for api from Fix login, asking ada, acme/web: Refresh the token",
        ),
      ),
    absent: (c: Code) =>
      check(c, gitToolsService.openPullRequest, { ...at, threadId: gone, head }, undefined),
  },
  {
    name: "mark_pull_request_ready",
    run: (c: Code) =>
      check(c, gitToolsService.markPullRequestReady, at, "Mark #42 Fix the login ready for review"),
    absent: (c: Code) =>
      check(c, gitToolsService.markPullRequestReady, { ...at, threadId: gone }, undefined),
  },
  {
    name: "watch_pull_requests",
    run: (c: Code) =>
      check(
        c,
        gitToolsService.watchPullRequests,
        { threadId, on: true },
        "Watch #42 Fix the login for Fix login",
      ),
    absent: (c: Code) =>
      check(c, gitToolsService.watchPullRequests, { threadId: gone, on: true }, undefined),
  },
  {
    name: "comment_on_lines",
    run: (c: Code) =>
      check(
        c,
        reviewAgentService.commentOnLines,
        comment,
        "Comment on api · src/login.ts:12–14 in Fix login",
      ),
    absent: (c: Code) =>
      check(c, reviewAgentService.commentOnLines, { ...comment, threadId: gone }, undefined),
  },
  {
    name: "resolve_line",
    run: (c: Code) =>
      check(
        c,
        reviewAgentService.resolveLine,
        { threadId, lineThread, resolved: true },
        "Resolve api · src/login.ts:12–14 in Fix login",
      ),
    absent: (c: Code) =>
      check(
        c,
        reviewAgentService.resolveLine,
        { threadId, lineThread: "lmissing0001", resolved: true },
        undefined,
      ),
  },
  {
    name: "reply_on_line",
    run: (c: Code) =>
      check(
        c,
        reviewAgentService.replyOnLine,
        { threadId, lineThread, text: "PRIVATE MESSAGE" },
        "Reply on api · src/login.ts:12–14 in Fix login",
      ),
    absent: (c: Code) =>
      check(
        c,
        reviewAgentService.replyOnLine,
        { threadId: otherId, lineThread, text: "PRIVATE MESSAGE" },
        undefined,
      ),
  },
  {
    name: "send_to_thread",
    run: (c: Code) =>
      check(
        c,
        threadListService.sendToThread,
        { threadId, text: "Now say bye" },
        "Message Fix login: Now say bye",
      ),
    absent: (c: Code) =>
      check(
        c,
        threadListService.sendToThread,
        { threadId: gone, text: "PRIVATE MESSAGE" },
        undefined,
      ),
  },
  {
    name: "answer_thread_question",
    run: (c: Code) =>
      check(
        c,
        threadListService.answerThreadQuestion,
        { threadId, question: "private-question-id", answers: { text: "secret-value" } },
        "Answer the question in Fix login",
      ),
    absent: (c: Code) =>
      check(
        c,
        threadListService.answerThreadQuestion,
        { threadId: gone, question: "private-question-id", answers: {} },
        undefined,
      ),
  },
  {
    name: "start_thread",
    run: (c: Code) =>
      check(
        c,
        threadListService.startThread,
        { repositoryId, message: "PRIVATE MESSAGE" },
        "Start a thread in api",
      ),
    absent: (c: Code) =>
      check(
        c,
        threadListService.startThread,
        { repositoryId: null, message: "PRIVATE MESSAGE" },
        undefined,
      ),
  },
  {
    name: "stop_thread",
    run: (c: Code) =>
      check(c, threadListService.stopThread, { threadId }, "Stop the turn in Fix login"),
    absent: (c: Code) => check(c, threadListService.stopThread, {}, undefined),
  },
  {
    name: "move_thread",
    run: (c: Code) =>
      check(
        c,
        threadListService.moveThread,
        { threadId, to: { _tag: "pinned", before: otherId } },
        "Move Fix login to Pinned before Ship release",
      ),
    absent: (c: Code) =>
      check(c, threadListService.moveThread, { threadId: gone, to: { _tag: "active" } }, undefined),
  },
  {
    name: "rename_thread",
    run: (c: Code) =>
      check(
        c,
        threadListService.renameThread,
        { threadId, title: "Login fix" },
        "Rename Fix login to Login fix",
      ),
    absent: (c: Code) =>
      check(c, threadListService.renameThread, { threadId: gone, title: "Login fix" }, undefined),
  },
  {
    name: "open_in_editor",
    run: (c: Code) =>
      check(
        c,
        openInService.openInEditor,
        { threadId, membershipId, path: "src/login.ts", line: 12, editor: "vscode" },
        "Open src/login.ts:12 in Visual Studio Code for api · code/login",
      ),
    absent: (c: Code) =>
      check(c, openInService.openInEditor, { threadId: gone, path: "src/login.ts" }, undefined),
  },
  {
    name: "show_beside_thread",
    run: (c: Code) =>
      check(
        c,
        holdsService.showBesideThread,
        { threadId, gluon: namedItem },
        "Show Launch plan beside Fix login",
      ),
    absent: (c: Code) =>
      check(
        c,
        holdsService.showBesideThread,
        { threadId, gluon: { ...namedItem, id: "not-held" } },
        undefined,
      ),
  },
  {
    name: "arrange_beside_thread",
    run: (c: Code) =>
      check(
        c,
        holdsService.arrangeBesideThread,
        { threadId, letGo: [namedItem] },
        "Let go of Launch plan beside Fix login",
      ),
    absent: (c: Code) =>
      check(
        c,
        holdsService.arrangeBesideThread,
        { threadId, keep: [{ ...namedItem, id: "not-held" }] },
        undefined,
      ),
  },
];

describe("Code's call lines", () => {
  for (const test of cases)
    it.effect(`${test.name}: names from the store, fallback and no changes`, () =>
      Effect.gen(function* () {
        const code = yield* fixture;
        yield* test.run(code);
        if (test.absent !== undefined) yield* test.absent(code);
      }),
    );

  it.effect("keeps URL secrets and home paths out, and names both ways of an action", () =>
    Effect.gen(function* () {
      const code = yield* fixture;
      yield* check(
        code,
        holdsService.showBesideThread,
        {
          threadId,
          address:
            "https://user:secret-value@example.test/private/secret-value?token=secret-value#secret-value",
        },
        "Open example.test beside Fix login",
      );
      yield* check(
        code,
        holdsService.showBesideThread,
        { threadId, address: "localhost:4173" },
        "Open localhost:4173 beside Fix login",
      );
      yield* check(
        code,
        openInService.openInEditor,
        {
          threadId,
          membershipId,
          path: join(code.quark.dataDir, "t", threadId, "api", "src/login.ts"),
          line: 12,
        },
        "Open src/login.ts:12 in the editor for api · code/login",
      );
      yield* check(
        code,
        openInService.openInEditor,
        { threadId, path: "/home/private/outside.txt" },
        undefined,
      );
      yield* check(
        code,
        openInService.openInEditor,
        { threadId, membershipId },
        "Open api · code/login in the editor",
      );
      yield* check(
        code,
        gitToolsService.watchPullRequests,
        { threadId, on: false },
        "Stop watching #42 Fix the login for Fix login",
      );
      yield* check(
        code,
        reviewAgentService.resolveLine,
        { threadId, lineThread, resolved: false },
        "Reopen api · src/login.ts:12–14 in Fix login",
      );
      yield* check(
        code,
        holdsService.arrangeBesideThread,
        { threadId, keep: [namedItem] },
        "Put Launch plan first beside Fix login",
      );
      yield* check(code, holdsService.arrangeBesideThread, { threadId }, undefined);
      yield* check(
        code,
        threadListService.moveThread,
        { threadId, to: { _tag: "settled" } },
        "Settle Fix login",
      );
      yield* check(
        code,
        threadListService.startThread,
        {
          repositoryId,
          message: "PRIVATE MESSAGE",
          targets: [{ engine: "opencode" }, { engine: "pi" }],
        },
        "Start 2 threads in api",
      );
      yield* check(code, threadsService.sendNow, {}, undefined);
      yield* check(code, threadListService.renameThread, { title: "Login fix" }, undefined);
      yield* check(code, gitToolsService.push, { membershipId, head }, undefined);
    }),
  );

  it.effect("long and multiline names keep the clause after them through Matter's cleaner", () =>
    Effect.gen(function* () {
      const code = yield* fixtureWith("T".repeat(200));
      const line = yield* code.describe(holdsService.showBesideThread, {
        threadId,
        address: "localhost:4173",
      });
      assert.match(line ?? "", /^Open localhost:4173 beside T+…$/u);
      assert.isAtMost([...(line ?? "")].length, 120);
      const rename = yield* code.describe(threadListService.renameThread, {
        threadId,
        title: "Login fix",
      });
      assert.match(rename ?? "", / to Login fix$/u);
      const place = yield* code.describe(openInService.openInEditor, {
        threadId,
        membershipId,
        path: `${"p".repeat(200)}.ts`,
        line: 12,
        column: 3,
        editor: "vscode",
      });
      assert.match(place ?? "", /:12:3 in Visual Studio Code for api · code\/login$/u);
      assert.isAtMost([...(place ?? "")].length, 120);
      const multiline = yield* fixtureWith("Fix\nlogin");
      yield* check(
        multiline,
        holdsService.showBesideThread,
        { threadId, address: "localhost:4173" },
        "Open localhost:4173 beside Fix login",
      );
    }),
  );

  it.effect("a message's approval previews multiline text and marks a long preview as cut", () =>
    Effect.gen(function* () {
      const code = yield* fixture;
      yield* check(
        code,
        threadListService.sendToThread,
        { threadId, text: "First line\nSecond line" },
        "Message Fix login: First line Second line",
      );
      const line = yield* code.describe(threadListService.sendToThread, {
        threadId,
        text: `First line\n${"More words ".repeat(50).trimEnd()}`,
      });
      assert.match(line ?? "", /^Message Fix login: First line More words .*…$/u);
      assert.isAtMost([...(line ?? "")].length, 120);
    }),
  );

  it.effect(
    "rename keeps both name starts and marks a shortened destination through Matter's cleaner",
    () =>
      Effect.gen(function* () {
        const code = yield* fixtureWith("A".repeat(64));
        for (const end of ["Test", "Prod"]) {
          const line = yield* code.describe(threadListService.renameThread, {
            threadId,
            title: "R".repeat(60) + end,
          });
          assert.match(line ?? "", /^Rename A+… to R+…$/u);
          assert.isAtMost([...(line ?? "")].length, 120);
        }
      }),
  );

  it.effect("lists name at most three held items or pull requests and count the rest", () =>
    Effect.gen(function* () {
      const held = ["One", "Two", "Three", "Four", "Five"].map((title, n) => ({
        ...gluon,
        id: `item-${n}`,
        title,
      }));
      const code = yield* fixtureWith("Fix login", held, 5);
      const named = held.map((item) => ({ quark: item.quark.id, kind: item.kind, id: item.id }));
      yield* check(
        code,
        holdsService.arrangeBesideThread,
        { threadId, letGo: named },
        "Let go of One, Two, Three and 2 more beside Fix login",
      );
      yield* check(
        code,
        holdsService.arrangeBesideThread,
        { threadId, keep: named },
        "Put One, Two, Three and 2 more first beside Fix login",
      );
      yield* check(
        code,
        holdsService.arrangeBesideThread,
        { threadId, letGo: named.slice(0, 3), keep: named.slice(3) },
        "Let go of One, Two, Three and put Four, Five first beside Fix login",
      );
      yield* check(
        code,
        gitToolsService.watchPullRequests,
        { threadId, on: true },
        "Watch #42 Fix the login, #43 Change 1, #44 Change 2 and 2 more for Fix login",
      );
    }),
  );

  it.effect("each arrange list names three items and counts its own remainder", () =>
    Effect.gen(function* () {
      const held = [
        "One",
        "Two",
        "Three",
        "Four",
        "Five",
        "Six",
        "Seven",
        "Eight",
        "Nine",
        "Ten",
      ].map((title, n) => ({ ...gluon, id: `item-${n}`, title }));
      const code = yield* fixtureWith("Fix login", held);
      const names = held.map((item) => ({ quark: item.quark.id, kind: item.kind, id: item.id }));
      yield* check(
        code,
        holdsService.arrangeBesideThread,
        { threadId, letGo: names.slice(0, 5), keep: names.slice(5) },
        "Let go of One, Two, Three and 2 more and put Six, Seven, Eight and 2 more first beside Fix login",
      );
    }),
  );

  it.effect(
    "duplicate held references count once while equal titles keep their distinct identities",
    () =>
      Effect.gen(function* () {
        const held = [
          { ...gluon, id: "one-a", title: "One" },
          { ...gluon, id: "one-b", title: "One" },
          { ...gluon, id: "three", title: "Three" },
        ];
        const code = yield* fixtureWith("Fix login", held);
        const [a, b, c] = held.map((item) => ({
          quark: item.quark.id,
          kind: item.kind,
          id: item.id,
        }));
        if (!a || !b || !c) throw new Error("The fixture needs three held identities");
        yield* check(
          code,
          holdsService.arrangeBesideThread,
          { threadId, keep: [a, a, a, a, a] },
          "Put One first beside Fix login",
        );
        yield* check(
          code,
          holdsService.arrangeBesideThread,
          { threadId, keep: [c, b, a, b, a] },
          "Put Three, One, One first beside Fix login",
        );
        yield* check(
          code,
          holdsService.arrangeBesideThread,
          { threadId, letGo: [a, a, a, a, a] },
          "Let go of One beside Fix login",
        );
        const arranged = yield* code.quark.agent.call(holdsService.arrangeBesideThread, {
          threadId,
          keep: [c, b, a, b, a],
        });
        assert.deepStrictEqual(
          arranged.holds.map((item) => item.id),
          [c.id, b.id, a.id],
        );
      }),
  );

  it.effect("duplicate pull request keys count once and keep the first membership's name", () =>
    Effect.gen(function* () {
      const code = yield* fixtureWith("Fix login", [gluon], 5, "present", true);
      yield* check(
        code,
        gitToolsService.watchPullRequests,
        { threadId, on: true },
        "Watch #42 Fix the login for Fix login",
      );
      yield* check(
        code,
        gitToolsService.watchPullRequests,
        { threadId, on: false },
        "Stop watching #42 Fix the login for Fix login",
      );
    }),
  );

  it.effect("an unheld keep is refused with no line or change", () =>
    Effect.gen(function* () {
      const code = yield* fixture;
      const input = { threadId, keep: [{ ...namedItem, id: "not-held" }] };
      yield* check(code, holdsService.arrangeBesideThread, input, undefined);
      const before = snapshot(code);
      const failure = yield* Effect.flip(
        code.quark.agent.call(holdsService.arrangeBesideThread, input),
      );
      assert.strictEqual(failure._tag, "NOT_BESIDE");
      assert.strictEqual(snapshot(code), before);
    }),
  );

  it.effect("editor keeps the repository and branch of a removed worktree in its line", () =>
    Effect.gen(function* () {
      const code = yield* fixtureWith("Fix login", [gluon], 1, "removed");
      yield* check(
        code,
        openInService.openInEditor,
        { threadId, membershipId, path: "src/login.ts", line: 12, editor: "vscode" },
        "Open src/login.ts:12 in Visual Studio Code for api · code/login",
      );
    }),
  );

  it("shortens only paths inside the named folder on each platform", () => {
    assert.strictEqual(
      describedPath("C:\\Users\\Private\\api\\src\\login.ts", "C:\\Users\\Private\\api"),
      "src/login.ts",
    );
    assert.strictEqual(describedPath("D:\\outside.ts", "C:\\Users\\Private\\api"), undefined);
    assert.strictEqual(
      describedPath("/Users/Private/api/src/login.ts", "/Users/Private/api"),
      "src/login.ts",
    );
    for (const path of [
      "/home/private/file",
      "C:\\Users\\Private\\file",
      "../private",
      "~/private",
    ])
      assert.strictEqual(describedPath(path), undefined);
  });
});
