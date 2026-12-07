import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { gluonKey, type MethodRef } from "@matter/sdk";
import Database from "better-sqlite3";
import * as Effect from "effect/Effect";
import { holdsService } from "../src/around/holds-service.ts";
import { openInService } from "../src/around/service.ts";
import { gitToolsService } from "../src/git/tools-service.ts";
import { threadListService } from "../src/list/service.ts";
import { reviewAgentService } from "../src/review/service.ts";
import type { LineThreadId, MembershipId, RepositoryId, ThreadId } from "../src/stored/ids.ts";
import { STORE_FILE } from "../src/stored/store.ts";
import { threadsService } from "../src/threads/service.ts";
import { offScreen } from "./domain/testing.ts";
import { inStore, withCode } from "./threads-testing.ts";

const threadId = "tfirst000001" as ThreadId;
const otherId = "tother000001" as ThreadId;
const repositoryId = "rfirst000001" as RepositoryId;
const membershipId = "mfirst000001" as MembershipId;
const lineThread = "lfirst000001" as LineThreadId;
const head = "a".repeat(40);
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

/** A previous run's records, with no clones or hosts to consult. Each name
 * differs from its id. Settled threads keep the fixture's absent worktrees. */
const fixture = Effect.gen(function* () {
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
      db.prepare("INSERT INTO repositories (id, title, trust) VALUES (?, 'api', 'untrusted')").run(
        repositoryId,
      );
      const thread = db.prepare(
        "INSERT INTO threads (id, agent_key, title, place, position, active_at, settled_at, settled_reason) VALUES (?, ?, ?, 'settled', ?, 0, 0, 'byHand')",
      );
      thread.run(threadId, "first-agent", "Fix login", 1);
      thread.run(otherId, "other-agent", "Ship release", 2);
      db.prepare(
        "INSERT INTO thread_repositories (id, thread_id, repository_id, folder, worktree, branch, base, port) VALUES (?, ?, ?, 'api', 'present', 'code/login', ?, 4173)",
      ).run(membershipId, threadId, repositoryId, head);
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
      db.prepare(
        "INSERT INTO thread_holds (thread_id, gluon_key, gluon, position) VALUES (?, ?, ?, 0)",
      ).run(threadId, gluonKey(gluon), JSON.stringify(gluon));
    })();
  } finally {
    db.close();
  }
  yield* code.quark.restart;
  return code;
});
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

describe("Tool-call lines", () => {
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
});
