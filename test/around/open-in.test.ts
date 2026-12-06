// Open in on a computer of the test's own: an editor on PATH and one only as
// a desktop entry are offered, one not installed isn't, and the folder an
// editor is handed comes from Code's paths for the thread.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { openInService } from "../../src/around/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { tempDir } from "../domain/testing.ts";
import type { Outside } from "../harness.ts";
import {
  cloned,
  folderOf,
  originRepo,
  setupEnded,
  startedThread,
  withRepository,
} from "../threads-testing.ts";

/** A Linux computer: Zed on PATH, Sublime Text only as a desktop entry, and
 * systemd `release`, whose launches end with `code`. */
const linux = (release: number, code = 0) =>
  Effect.gen(function* () {
    const home = yield* tempDir;
    const bin = join(home, "bin");
    const apps = join(home, "share", "applications");
    mkdirSync(bin, { recursive: true });
    mkdirSync(apps, { recursive: true });
    writeFileSync(join(bin, "zed"), "#!/bin/sh\n");
    chmodSync(join(bin, "zed"), 0o755);
    writeFileSync(
      join(apps, "sublime_text.desktop"),
      "[Desktop Entry]\nName=Sublime Text\nExec=/opt/sublime_text/sublime_text %F\n",
    );
    const launched: (readonly string[])[] = [];
    const outside: Outside = {
      desktop: {
        platform: "linux",
        env: {
          PATH: bin,
          XDG_DATA_HOME: join(home, "share"),
          XDG_DATA_DIRS: join(home, "none"),
          DISPLAY: ":1",
        },
        home,
        user: "me",
        hostname: "box.lan",
      },
      programs: (file, args) => {
        if (file !== "systemd-run") return undefined;
        if (args[0] === "--version")
          return {
            stdout: release === 0 ? "" : `systemd ${release} (test)\n`,
            code: release === 0 ? 1 : 0,
          };
        launched.push(args.slice(args.indexOf("--") + 1));
        return { stdout: "", code };
      },
    };
    return { outside, launched };
  });

describe("Open in", () => {
  it.effect("offers the editors found, and opens a thread's worktree in one", () =>
    Effect.gen(function* () {
      const { outside, launched } = yield* linux(255);
      const { quark, repository } = yield* withRepository({}, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      const at = { threadId: id, membershipId: membership.id };
      const targets = yield* quark.call(openInService.targets, at);
      const names = targets.editors.map((editor) => editor.name);
      assert.includeMembers(names, ["Zed", "Sublime Text"]);
      assert.notInclude(names, "Cursor");
      assert.strictEqual(targets.folder, folderOf(quark, id, membership));
      assert.strictEqual(targets.files, "File manager");
      // A clone of a folder is on no host: no page.
      assert.deepStrictEqual(targets.pages, []);
      yield* quark.call(openInService.openInEditor, { ...at, editor: "zed" });
      yield* quark.call(openInService.openInEditor, { ...at, editor: "sublime" });
      const zed = join(outside.desktop?.env.PATH ?? "", "zed");
      assert.deepStrictEqual(launched, [
        [zed, folderOf(quark, id, membership)],
        ["/opt/sublime_text/sublime_text", folderOf(quark, id, membership)],
      ]);
    }),
  );

  it.effect("says where another computer's editor reaches it: its tailnet name, else .local", () =>
    Effect.gen(function* () {
      const { outside } = yield* linux(255);
      const { quark, repository } = yield* withRepository({}, {}, outside);
      const { id } = yield* startedThread(quark, repository.id);
      const at = { threadId: id, membershipId: null };
      // No Tailscale here: its host name's first label, under .local.
      const local = yield* quark.call(openInService.targets, at);
      assert.deepStrictEqual(local.reached, { host: "box.local", user: "me" });
    }),
  );

  it.effect("names it by its tailnet name while Tailscale runs", () =>
    Effect.gen(function* () {
      const { outside } = yield* linux(255);
      const bin = outside.desktop?.env.PATH ?? "";
      writeFileSync(join(bin, "tailscale"), "#!/bin/sh\n");
      chmodSync(join(bin, "tailscale"), 0o755);
      const asked: (readonly string[])[] = [];
      const withTailscale: Outside = {
        ...outside,
        programs: (file, args) => {
          if (file !== join(bin, "tailscale")) return outside.programs?.(file, args);
          asked.push(args);
          return {
            stdout: JSON.stringify({
              BackendState: "Running",
              Self: { DNSName: "spark-f2d3.tail1234.ts.net." },
            }),
            code: 0,
          };
        },
      };
      const { quark, repository } = yield* withRepository({}, {}, withTailscale);
      const { id } = yield* startedThread(quark, repository.id);
      const targets = yield* quark.call(openInService.targets, {
        threadId: id,
        membershipId: null,
      });
      assert.deepStrictEqual(targets.reached, { host: "spark-f2d3.tail1234.ts.net", user: "me" });
      assert.deepStrictEqual(asked, [["status", "--json"]]);
    }),
  );

  it.effect("opens a scratch thread's folder", () =>
    Effect.gen(function* () {
      const { outside, launched } = yield* linux(255);
      const { quark } = yield* withRepository({}, {}, outside);
      yield* quark.permit("start-threads", true);
      const [started] = yield* quark.call(threadListService.startThread, {
        repositoryId: null,
        message: "Notes",
      });
      const id = started?._tag === "started" ? started.threadId : undefined;
      if (id === undefined) throw new Error("the thread didn't start");
      yield* quark.call(openInService.openInEditor, {
        threadId: id,
        membershipId: null,
        editor: "zed",
      });
      assert.strictEqual(launched[0]?.at(-1), join(quark.dataDir, "t", id));
    }),
  );

  it.effect("says why when an editor isn't there, systemd can't launch, or the app fails", () =>
    Effect.gen(function* () {
      const old = yield* linux(249);
      const { quark, repository } = yield* withRepository({}, {}, old.outside);
      const { id } = yield* startedThread(quark, repository.id);
      const absent = yield* Effect.flip(
        quark.call(openInService.openInEditor, {
          threadId: id,
          membershipId: null,
          editor: "cursor",
        }),
      );
      assert.deepInclude(absent, { _tag: "APP_UNAVAILABLE", app: "Cursor" });
      const unavailable = yield* Effect.flip(
        quark.call(openInService.openInEditor, { threadId: id, membershipId: null, editor: "zed" }),
      );
      assert.strictEqual(unavailable._tag, "OPEN_UNAVAILABLE");
      assert.deepStrictEqual(old.launched, []);
    }),
  );

  it.effect("says so when the launch fails", () =>
    Effect.gen(function* () {
      const { outside } = yield* linux(255, 1);
      const { quark, repository } = yield* withRepository({}, {}, outside);
      const { id } = yield* startedThread(quark, repository.id);
      const failed = yield* Effect.flip(
        quark.call(openInService.openInEditor, { threadId: id, membershipId: null, editor: "zed" }),
      );
      assert.deepInclude(failed, { _tag: "OPEN_FAILED", app: "Zed" });
    }),
  );

  it.effect(
    "opens the worktree the header names, of the thread's several, and no other thread's",
    () =>
      Effect.gen(function* () {
        const { outside, launched } = yield* linux(255);
        const { quark, repository } = yield* withRepository({}, {}, outside);
        const lib = yield* cloned(quark, yield* originRepo({ "LIB.md": "lib\n" }));
        const { id, membership: first } = yield* startedThread(quark, repository.id);
        const second = yield* quark.call(threadsService.addRepository, {
          threadId: id,
          repositoryId: lib.id,
        });
        yield* setupEnded(quark, id, second.id);
        yield* quark.call(openInService.openInEditor, {
          threadId: id,
          membershipId: second.id,
          editor: "zed",
        });
        yield* quark.call(openInService.openInEditor, {
          threadId: id,
          membershipId: first.id,
          editor: "zed",
        });
        assert.deepStrictEqual(
          launched.map((args) => args.at(-1)),
          [folderOf(quark, id, second), folderOf(quark, id, first)],
        );
        const other = yield* startedThread(quark, lib.id, "Elsewhere");
        const refused = yield* Effect.flip(
          quark.call(openInService.openInEditor, {
            threadId: id,
            membershipId: other.membership.id,
            editor: "zed",
          }),
        );
        assert.strictEqual(refused._tag, "MEMBERSHIP_NOT_FOUND");
      }),
  );

  it.effect(
    "offers the worktree's preview page once the person trusts the repository's commands",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository(
          { ".matter/code.json": JSON.stringify({ preview: "http://localhost:$PORT/docs" }) },
          { answer: () => "confirmed" },
        );
        const { id, membership } = yield* startedThread(quark, repository.id);
        const at = { threadId: id, membershipId: membership.id };
        // Untrusted, the file names nothing Code offers.
        assert.isNull((yield* quark.call(openInService.targets, at)).preview);
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        const port = (yield* quark.read(threadsService.threads))
          .find((each) => each.id === id)
          ?.repositories.find((each) => each.id === membership.id)?.worktree;
        assert.strictEqual(port?._tag, "present");
        assert.strictEqual(
          (yield* quark.call(openInService.targets, at)).preview,
          `http://localhost:${port?._tag === "present" ? port.port : 0}/docs`,
        );
      }),
  );
});
