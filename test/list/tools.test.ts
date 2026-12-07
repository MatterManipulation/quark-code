// What an agent outside a thread asks Code: its threads, one thread's state,
// and a new thread, which acts as the person and so waits for its allowed
// action. Calls go as an agent's, through the tools' own names.
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { statusLine, ThreadGluon } from "../../src/list/gluons.ts";
import { threadListService } from "../../src/list/service.ts";
import { STORE_FILE } from "../../src/stored/store.ts";
import { threadsService } from "../../src/threads/service.ts";
import { write } from "../domain/testing.ts";
import {
  folderOf,
  start,
  startedIn,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

describe("An agent's tools", () => {
  it.effect("list the threads not settled with their status, or the settled ones", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const working = yield* startedThread(quark, repository.id, "Fix the login");
      const scratch = yield* start(quark, null, "Notes");
      yield* quark.call(threadListService.settle, { threadId: scratch });
      const { engines, ...listed } = yield* quark.call(threadListService.listThreads, {});
      assert.isDefined(engines);
      assert.deepStrictEqual(listed, {
        threads: [
          {
            id: working.id,
            title: "Fix the login",
            place: "active",
            status: null,
            repositories: [repository.title],
          },
        ],
        repositories: [{ id: repository.id, title: repository.title }],
        next: null,
        more: 0,
      });
      const settled = yield* quark.call(threadListService.listThreads, { settled: true });
      assert.deepStrictEqual(
        settled.threads.map((each) => [each.id, each.place, each.repositories]),
        [[scratch, "settled", []]],
      );
    }),
  );

  it.effect("read a thread's worktrees, and a scratch thread's folder with no Git", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login");
      const read = yield* quark.call(threadListService.readThread, { threadId: id });
      assert.deepStrictEqual(read, {
        title: "Fix the login",
        place: "active",
        status: null,
        problem: null,
        waitingFor: [],
        needed: null,
        devServers: { servers: [], looked: false },
        pullRequests: [],
        folder: join(quark.dataDir, "t", id),
        firstMessage: null,
        worktrees: [
          {
            membershipId: membership.id,
            repositoryId: repository.id,
            port: membership.worktree._tag === "present" ? membership.worktree.port : null,
            start: null,
            setupStep: null,
            setupCommand: "none",
            setupOutput: "",
            setupOutputTruncated: false,
            setupNotes: [],
            repository: repository.title,
            branch: "code/fix-the-login",
            path: folderOf(quark, id, membership),
            setup: "done",
            setupFailure: null,
          },
        ],
      });
      const scratch = yield* start(quark, null, "Notes");
      const notes = yield* quark.call(threadListService.readThread, { threadId: scratch });
      assert.deepStrictEqual(
        [notes.folder, notes.worktrees],
        [join(quark.dataDir, "t", scratch), []],
      );
    }),
  );

  it.effect("start a thread whose first message reaches its agent as the person's", () =>
    Effect.gen(function* () {
      const { quark, repository, told, sentTimes } = yield* withRepository();
      yield* quark.permit("start-threads", true);
      const started = yield* quark.agent.call(threadListService.startThread, {
        repositoryId: repository.id,
        message: "Fix the login",
      });
      const [id] = startedIn(started);
      if (id === undefined) throw new Error("the thread didn't start");
      yield* sentTimes(1);
      const { agentKey } = yield* threadOf(quark, id);
      assert.deepStrictEqual(
        told.map((each) => [each.key, each.text]),
        [[agentKey, "Fix the login"]],
      );
      // The same thread the window would have started: listed for the person.
      assert.isTrue((yield* quark.read(threadsService.threads)).some((thread) => thread.id === id));
    }),
  );
});

describe("An agent reading a thread's diff and messaging it", () => {
  it.effect("reads a file's changes past the first page of the thread's files", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Many files");
      const files: Record<string, string> = {};
      for (let n = 0; n < 201; n += 1) files[`f${String(n).padStart(3, "0")}.txt`] = `line ${n}\n`;
      yield* write(folderOf(quark, id, membership), files);
      const last = yield* quark.call(threadListService.readThreadDiff, {
        threadId: id,
        repositoryId: repository.id,
        path: "f200.txt",
      });
      assert.include(last._tag === "file" ? last.diff : "", "+line 200");
    }),
  );

  it.effect(
    "reads each repository's changed files, one file's changes, and a scratch thread's lack of Git",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository();
        const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login");
        yield* write(folderOf(quark, id, membership), { "README.md": "hello again\n" });
        const files = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
        assert.strictEqual(files._tag, "files");
        if (files._tag !== "files") throw new Error("no files");
        const listed = files.repositories[0];
        assert.strictEqual(listed?.repositoryId, repository.id);
        assert.deepStrictEqual(
          listed?.files?.map(({ path, status, additions, deletions }) => ({
            path,
            status,
            additions,
            deletions,
          })),
          [{ path: "README.md", status: "modified", additions: 1, deletions: 1 }],
        );
        assert.isNotNull(listed?.comparison);
        assert.isNotEmpty(listed?.files?.[0]?.pair);
        const one = yield* quark.agent.call(threadListService.readThreadDiff, {
          threadId: id,
          repositoryId: repository.id,
          path: "README.md",
        });
        assert.strictEqual(one._tag, "file");
        assert.include(one._tag === "file" ? one.diff : "", "-hello\n+hello again");
        const scratch = yield* start(quark, null, "Notes");
        assert.deepStrictEqual(
          yield* quark.call(threadListService.readThreadDiff, { threadId: scratch }),
          { _tag: "noGit", folder: join(quark.dataDir, "t", scratch) },
        );
      }),
  );

  it.effect(
    "reads a repository's changed files past one answer, after the last path read, to the last",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository();
        const { id, membership } = yield* startedThread(quark, repository.id, "Many files");
        const names = Array.from(
          { length: 205 },
          (_, at) => `folder-${"n".repeat(60)}/f${String(at).padStart(3, "0")}.txt`,
        );
        yield* write(
          folderOf(quark, id, membership),
          Object.fromEntries(names.map((name) => [name, "x\n"])),
        );
        const first = yield* quark.call(threadListService.readThreadDiff, { threadId: id });
        const page = first._tag === "files" ? first.repositories[0] : undefined;
        const read = [...(page?.files ?? []).map((file) => file.path)];
        assert.isAbove(page?.more ?? 0, 0);
        let more = page?.more ?? 0;
        while (more > 0) {
          const rest = yield* quark.call(threadListService.readThreadDiff, {
            threadId: id,
            repositoryId: repository.id,
            after: read.at(-1) ?? "",
          });
          const next = rest._tag === "files" ? rest.repositories[0] : undefined;
          read.push(...(next?.files ?? []).map((file) => file.path));
          assert.strictEqual(next?.more, names.length - read.length);
          more = next?.more ?? 0;
        }
        assert.deepStrictEqual(read, names);
      }),
  );

  // Fails if Code names the writer in its own text, or doesn't pass it on as
  // `from`: Matter names it to the person and the thread's agent.
  it.effect(
    "messages a thread's agent with the caller's words alone, its writer passed on, a settled thread too",
    () =>
      Effect.gen(function* () {
        const { quark, quarkTold } = yield* withCode({});
        const id = yield* start(quark, null, "Notes");
        const other = yield* start(quark, null, "Tests");
        yield* quark.permit("message-threads", true);
        const { agentKey } = yield* threadOf(quark, id);
        // An agent outside Matter, then another thread's agent (a quark's).
        yield* quark.agent.call(threadListService.sendToThread, {
          threadId: id,
          text: "The build is red on main.",
        });
        yield* quark
          .ownAgent((yield* threadOf(quark, other)).agentKey)
          .call(threadListService.sendToThread, { threadId: id, text: "Look at the tests." });
        const told = quarkTold.filter((each) => each.key === agentKey);
        assert.deepStrictEqual(
          told.map(({ text, from }) => [text, from?.kind, from?.name]),
          [
            ["The build is red on main.", "outside", "Test client"],
            // The runner names a quark's agent by its key.
            ["Look at the tests.", "quark", (yield* threadOf(quark, other)).agentKey],
          ],
        );
        // As the person's box does: it reaches the agent, and the thread stays settled.
        yield* quark.call(threadListService.settle, { threadId: id });
        assert.deepStrictEqual(
          yield* quark.agent.call(threadListService.sendToThread, { threadId: id, text: "Again" }),
          { place: "settled" },
        );
        assert.strictEqual(quarkTold.filter((each) => each.key === agentKey).at(-1)?.text, "Again");
        assert.strictEqual((yield* threadOf(quark, id)).place._tag, "settled");
      }),
  );
});

describe("A message to a thread settled meanwhile", () => {
  it.effect("reaches the agent, and says the thread is settled, as the person's box would", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let armed = false;
      const { quark, quarkTold } = yield* withCode(
        {},
        {
          openWaits: () =>
            armed
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
              : undefined,
        },
      );
      const id = yield* start(quark, null, "Notes");
      const before = quarkTold.length;
      armed = true;
      yield* quark.permit("message-threads", true);
      const sending = yield* Effect.forkChild(
        quark.call(threadListService.sendToThread, { threadId: id, text: "Hi" }),
      );
      yield* Deferred.await(reached);
      armed = false;
      // Settled by a way that doesn't wait for the thread's lane.
      const db = new Database(join(quark.dataDir, STORE_FILE));
      try {
        db.prepare(
          "UPDATE threads SET place = 'settled', settled_at = 1, settled_reason = 'byHand' WHERE id = ?",
        ).run(id);
      } finally {
        db.close();
      }
      yield* Deferred.succeed(release, undefined);
      assert.deepStrictEqual(yield* Fiber.join(sending), { place: "settled" });
      assert.strictEqual(
        quarkTold
          .slice(before)
          .map((each) => each.text)
          .join(),
        "Hi",
      );
    }),
  );
});

describe("A thread held as a gluon", () => {
  it.effect("is found, and described by its title and its row's status, or gone", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Fix the login");
      const found = yield* quark.call(ThreadGluon.find, { limit: 10 });
      assert.deepStrictEqual(found, { items: [{ id, title: "Fix the login" }], more: false });
      const byQuery = yield* quark.call(ThreadGluon.find, { query: "login", limit: 10 });
      assert.deepStrictEqual(byQuery.items, [{ id, title: "Fix the login" }]);
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
      });
      yield* quark.call(threadListService.settle, { threadId: id });
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
        status: "Settled",
      });
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id: "t00000000000" }), {
        gone: true,
      });
    }),
  );

  it("cuts only where it works to fit a status, so its state stays whole", () => {
    const where = ["a", "b", "c"].map((letter) => letter.repeat(80)).join(", ");
    const line = statusLine(where, "Working");
    assert.strictEqual([...line].length, 200);
    assert.isTrue(line.endsWith("… · Working"));
    assert.strictEqual(statusLine("particles", "Done"), "particles · Done");
    assert.strictEqual(statusLine("", "Done"), "Done");
    assert.strictEqual(statusLine("particles", null), "particles");
  });

  it.effect("says where it works before its state, so two threads of one name tell apart", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id, "Fix the login");
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
        status: repository.title,
      });
      yield* quark.call(threadListService.settle, { threadId: id });
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
        status: `${repository.title} · Settled`,
      });
    }),
  );
});

describe("Code's tools as an agent first meets them", () => {
  it.live(
    "each says what it is for in two sentences and 240 bytes, its fields' meaning on the fields",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder: resolve(import.meta.dirname, "../.."),
          generate: () => Effect.succeed({ title: "Review", branch: "review" }),
        });
        // The hosted kit has no Matter tools. Its tools/list and the live
        // matter_quark_operations share toolDefinition (testing/dist/index.mjs).
        // The catalog keeps every field, shortens the name and wraps the array.
        const prefix = "matter_code_";
        const tools = (yield* quark.tools)
          .filter(({ name }) => name.startsWith(prefix))
          .map((tool) => ({ ...tool, name: tool.name.slice(prefix.length) }));
        // jsonContent and contextBytes count the catalog text, its text part
        // without the text, and the result's other fields.
        const bytes =
          Buffer.byteLength(JSON.stringify({ operations: tools })) +
          Buffer.byteLength(JSON.stringify({ type: "text", text: "" })) +
          Buffer.byteLength(JSON.stringify({}));
        assert.isAtMost(bytes, 56 * 1024, "Code's Matter operation catalog in bytes");
        // submit_pull_request_guide is offered to Code's own agents alone.
        assert.lengthOf(tools, 74);
        for (const tool of tools) {
          const description = tool.description ?? "";
          assert.isAtMost(Buffer.byteLength(description, "utf8"), 240, tool.name);
          assert.isAtMost(
            description.split(/[.!?](?:\s|$)/).filter((each) => each.trim()).length,
            2,
            tool.name,
          );
        }
        const field = (name: string, key: string) => {
          const schema = tools.find((tool) => tool.name === name)?.inputSchema as
            | { properties?: Record<string, { description?: string }> }
            | undefined;
          return schema?.properties?.[key]?.description ?? "";
        };
        // An agent calling a pull request tool first, without the skill,
        // names it right: these hints stay, whatever later cuts the catalog.
        const prTools = tools.filter(
          (tool) =>
            (tool.inputSchema as { properties?: Record<string, unknown> }).properties
              ?.membershipId !== undefined &&
            (tool.inputSchema as { properties?: Record<string, unknown> }).properties?.url !==
              undefined &&
            tool.name.includes("pull_request"),
        );
        assert.isAtLeast(prTools.length, 15);
        for (const tool of prTools)
          assert.include(
            field(tool.name, "url"),
            "Code PR URL, or membershipId from read_thread_git; omit both for the thread's only PR.",
            tool.name,
          );
        const line = (name: string, key: string) =>
          (
            tools.find((tool) => tool.name === name)?.inputSchema as {
              properties?: {
                comments?: { items?: { properties?: Record<string, { description?: string }> } };
              };
            }
          )?.properties?.comments?.items?.properties?.[key]?.description ?? "";
        for (const name of ["review_pull_request", "comment_on_pull_request_lines"]) {
          assert.include(field(name, "head"), "read_pull_request_diff; 7+ characters", name);
          assert.include(line(name, "path"), "read_pull_request_diff", name);
          assert.include(line(name, "side"), "right: new line (default); left: old", name);
          assert.include(line(name, "startLine"), "range's first line", name);
        }
        assert.include(field("mark_pull_request_files_viewed", "head"), "7+ characters");
        for (const name of [
          "merge_pull_request",
          "enable_pull_request_auto_merge",
          "update_pull_request_branch",
          "delete_pull_request_branch",
          "approve_pull_request_workflows",
        ])
          assert.include(field(name, "head"), "From read_pull_request; 7+ characters", name);
        assert.include(
          field("review_pull_request", "summary"),
          "request-changes needs it or a comment",
        );
        // A thread's own agent may leave its thread out: said where that agent
        // calls first in its thread, as no quark-level text reaches it beside
        // the tools, and nowhere else, as the catalog carries it per tool.
        const OWN_FIRST = [
          "read_thread",
          "read_thread_git",
          "read_thread_diff",
          "commit",
          "push",
          "open_pull_request",
        ];
        for (const name of OWN_FIRST)
          assert.strictEqual(field(name, "threadId"), "Omit for own thread.", name);
        assert.strictEqual(
          tools.filter((tool) => field(tool.name, "threadId") === "Omit for own thread.").length,
          OWN_FIRST.length,
        );
        // What left a description is on its field.
        assert.include(field("read_thread_diff", "after"), "Last path");
        const description = (name: string) => tools.find((tool) => tool.name === name)?.description;
        assert.match(
          description("read_thread_diff") ?? "",
          /pair.*line comment.*comparison.*restore/,
        );
        assert.include(field("continue_after_turn", "point"), "edit in read_thread_history");
        assert.match(field("continue_after_turn", "files"), /true.*restore.*end of that turn/);
        assert.include(description("continue_after_turn"), "send_to_thread");
        assert.match(
          description("set_pull_request_state") ?? "",
          /read_pull_request.*mark_pull_request_ready/,
        );
        assert.include(field("list_threads", "settled").toLowerCase(), "settled");
        assert.include(field("start_thread", "repositoryId"), "null");
        assert.include(field("start_thread", "targets"), "engine");
        assert.include(field("reply_on_line", "lineThread"), "comment");
        // Unread/seen state is the person's alone; core thread/repo/connection tools are published.
        const names = tools.map((tool) => tool.name);
        assert.isFalse(names.some((name) => /unread|seen/.test(name)));
        assert.includeMembers(names, [
          "list_threads",
          "read_thread",
          "start_thread",
          "read_thread_diff",
          "send_to_thread",
          "add",
          "list_repositories",
          "add_to_thread",
          "create_repository",
          "remove_repository",
          "read_connections",
          "connect_host",
          "disconnect_host",
        ]);
        const toolOf = (name: string) => tools.find((tool) => tool.name === name);
        assert.strictEqual(toolOf("connect_host")?._meta?.["matter/asksThePerson"], true);
        assert.strictEqual(toolOf("disconnect_host")?._meta?.["matter/asksThePerson"], true);
        assert.isTrue(toolOf("disconnect_host")?.annotations?.destructiveHint);
        // Actions default to off: calling thread, repository, or review writes is refused with PERMISSION_OFF.
        const refused = yield* quark.agent.mcp("matter_code_start_thread", {
          repositoryId: null,
          message: "Write notes",
        });
        assert.include(JSON.stringify(refused), "PERMISSION_OFF");
        const messaged = yield* quark.agent.mcp("matter_code_send_to_thread", {
          threadId: "t00000000000",
          text: "Hello",
        });
        assert.include(JSON.stringify(messaged), "PERMISSION_OFF");
        const added = yield* quark.agent.mcp("matter_code_add", {
          sources: ["/local/repository"],
        });
        assert.include(JSON.stringify(added), "PERMISSION_OFF");
        assert.notInclude(JSON.stringify(added), "SOURCE_MISSING");
        const restored = yield* quark.agent.mcp("matter_code_restore_files", {
          threadId: "t00000000000",
          target: { kind: "thread", point: 1 },
        });
        assert.include(JSON.stringify(restored), "PERMISSION_OFF");
        assert.isNotEmpty(quark.asked);
        for (const card of quark.asked) assert.match(card.input.title, /^Turn on “.+” for Code\?$/);
        // A token is never accepted as a connect_host tool argument even once repositories is permitted.
        yield* quark.permit("repositories", true);
        const tokenArg = yield* quark.agent.mcp("matter_code_connect_host", {
          way: "github-token",
          token: "not-an-input",
        });
        assert.include(JSON.stringify(tokenArg), "INVALID_INPUT");
        // Real endpoint gluon delivery on a read tool.
        yield* quark.permit("start-threads", true);
        const [started] = yield* quark.agent.call(threadListService.startThread, {
          repositoryId: null,
          message: "Gluon check",
        });
        if (started?._tag !== "started") throw new Error("No thread");
        const comments = yield* quark.agent.mcp("matter_code_read_thread_comments", {
          threadId: started.threadId,
        });
        assert.include(JSON.stringify(comments._meta), started.threadId);
        const listed = yield* quark.agent.mcp("matter_code_list_threads", {});
        assert.notInclude(JSON.stringify(listed), "Write notes");
      }).pipe(Effect.scoped),
  );
});
