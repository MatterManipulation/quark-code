// Built-quark host tests grouped into one file so Vitest runs them in a single
// worker and `@matter/testing`'s in-process build cache builds Code once.
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { gitToolsService } from "../src/git/tools-service.ts";
import { threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import { threadsService } from "../src/threads/service.ts";
import { tempDir, write } from "./domain/testing.ts";
import { looked, threadIn } from "./git/git-testing.ts";
import { cloned, git, originRepo, start, threadOf } from "./threads-testing.ts";

const FOLDER = resolve(import.meta.dirname, "..");

const shownOf = (capture: { head: string; branch: string | null; tree: string }) => ({
  head: capture.head,
  branch: capture.branch,
  tree: capture.tree,
  files: ["a.txt"] as const,
});

describe("Built quark host integration", () => {
  it.live("lets the working thread's own agent read, commit and push with or without its id", () =>
    Effect.gen(function* () {
      const from = yield* originRepo({ "a.txt": "one\n" });
      const origin = join(yield* tempDir, "origin.git");
      git(from, "clone", "--quiet", "--bare", from, origin);
      const quark = yield* runQuark({
        folder: FOLDER,
        permissions: { git: true, "start-threads": true },
        answer: () => "confirmed",
      });
      const repository = yield* cloned(quark, origin);
      const clone = join(quark.dataDir, "c", repository.id);
      git(clone, "config", "user.name", "Pat");
      git(clone, "config", "user.email", "pat@example.invalid");
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, at.threadId);
      const caller = quark.ownAgent(agentKey);
      yield* quark.agents.working(agentKey);
      yield* quark.until(
        threadsService.agents,
        (all) => all[agentKey]?._tag === "open" && all[agentKey]?.running === true,
      );
      for (const explicit of [false, true]) {
        yield* write(worktree, { "a.txt": `${explicit}\n` });
        const identity: { threadId?: typeof at.threadId } = explicit
          ? { threadId: at.threadId }
          : {};
        const state = yield* caller.call(gitToolsService.readThreadGit, identity);
        const read = state.repositories[0];
        assert.strictEqual(read?.membershipId, at.membershipId);
        if (!read?.capture) throw new Error("No capture");
        assert.deepStrictEqual(read.capture, (yield* looked(quark, at)).look);
        const made = yield* caller.call(gitToolsService.commit, {
          ...identity,
          membershipId: at.membershipId,
          shown: shownOf(read.capture),
          message: "Agent commit",
        });
        yield* caller.call(gitToolsService.push, {
          ...identity,
          membershipId: at.membershipId,
          head: made.commit,
        });
        assert.strictEqual(git(origin, "rev-parse", `refs/heads/${made.branch}`), made.commit);
      }
    }).pipe(Effect.scoped),
  );

  it.live(
    "publishes each tool in two sentences and 240 bytes, with its fields' meaning on the fields",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder: FOLDER,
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

  it.effect("tells an agent waiting on a thread across Code's restart to wait again", () =>
    Effect.gen(function* () {
      // Armed just before the wait: its read of the agent's journal says the
      // call is in Code's handler, so the restart lands under it.
      let reading: Deferred.Deferred<void> | undefined;
      const quark = yield* runQuark({
        folder: FOLDER,
        permissions: { "start-threads": true },
        agentWaits: (request) =>
          request.op === "get" && reading
            ? Effect.asVoid(Deferred.succeed(reading, undefined))
            : undefined,
      });
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* quark.call(threadListService.thread, { threadId: id });
      if (!quark.agents.journal(agentKey).state.running) yield* quark.agents.working(agentKey);
      const before = yield* quark.call(threadListService.readThread, { threadId: id });
      const read = yield* Deferred.make<void>();
      reading = read;
      const wait = yield* quark.agent
        .call(threadListService.waitForThread, { threadId: id })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Deferred.await(read);
      reading = undefined;
      yield* quark.restart;
      const ended = (yield* Fiber.join(wait)) as {
        readonly code?: string;
        readonly message?: string;
        readonly detail?: unknown;
      };
      assert.strictEqual(ended.code, "QUARK_NOT_RUNNING");
      assert.strictEqual(
        ended.message,
        "Code was restarting before answering. That tool only reads, so call it again once it is ready.",
      );
      assert.deepInclude(ended.detail, { mayHaveRun: false });
      // The thread is still there, to read or wait on again.
      assert.strictEqual(
        (yield* quark.call(threadListService.readThread, { threadId: id })).folder,
        before.folder,
      );
    }),
  );
});
