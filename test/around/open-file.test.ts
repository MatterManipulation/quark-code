// A file opened at a line in the editor the person chose in Code's settings,
// from a thread's diff or an agent's answer; and Windows' editors found by
// their App Paths entry and install folders.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { openInService } from "../../src/around/service.ts";
import { tempDir } from "../domain/testing.ts";
import type { Outside } from "../harness.ts";
import { folderOf, start, startedThread, threadOf, withRepository } from "../threads-testing.ts";

/** A Linux computer with Zed on PATH, its launches recorded. */
const linux = Effect.gen(function* () {
  const home = yield* tempDir;
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "zed"), "#!/bin/sh\n", { mode: 0o755 });
  const launched: (readonly string[])[] = [];
  const settings = new Map<string, unknown>();
  const outside: Outside = {
    settings,
    desktop: {
      platform: "linux",
      env: { PATH: bin, DISPLAY: ":1" },
      home,
      user: "me",
      hostname: "box",
    },
    programs: (file, args) => {
      if (file !== "systemd-run") return undefined;
      if (args[0] === "--version") return { stdout: "systemd 255 (test)\n", code: 0 };
      launched.push(args.slice(args.indexOf("--") + 1));
      return { stdout: "", code: 0 };
    },
  };
  return { outside, launched, settings, zed: join(bin, "zed") };
});

describe("A file at a line", () => {
  it.effect("an agent opens the chosen editor with its exact folder or file and line", () =>
    Effect.gen(function* () {
      const { outside, launched, settings, zed } = yield* linux;
      const { quark, repository } = yield* withRepository({ "a.txt": "x" }, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, id);
      settings.set("editor", "zed");
      yield* quark.agent.call(openInService.openInEditor, {
        threadId: id,
        membershipId: membership.id,
      });
      yield* quark
        .ownAgent(agentKey)
        .call(openInService.openInEditor, { membershipId: membership.id, path: "a.txt", line: 7 });
      assert.deepStrictEqual(launched, [
        [zed, folderOf(quark, id, membership)],
        [zed, `${join(folderOf(quark, id, membership), "a.txt")}:7`],
      ]);
      assert.strictEqual(
        (yield* Effect.flip(
          quark.ownAgent(agentKey).call(openInService.openInEditor, { threadId: "t00000000000" }),
        ))._tag,
        "THREAD_NOT_FOUND",
      );
      assert.strictEqual(
        (yield* Effect.flip(
          quark.ownAgent(agentKey).call(openInService.openInEditor, {
            path: "../elsewhere.txt",
            membershipId: membership.id,
          }),
        ))._tag,
        "FILE_OUTSIDE",
      );
      assert.lengthOf(launched, 2);
    }),
  );

  it.effect("an explicitly selected missing worktree opens no substitute folder", () =>
    Effect.gen(function* () {
      const { outside, launched, settings } = yield* linux;
      const { quark, repository } = yield* withRepository({}, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      rmSync(folderOf(quark, id, membership), { recursive: true, force: true });
      settings.set("editor", "zed");
      const failure = yield* Effect.flip(
        quark.agent.call(openInService.openInEditor, { threadId: id, membershipId: membership.id }),
      );
      assert.strictEqual(failure._tag, "FOLDER_GONE");
      assert.isNotEmpty(failure.guidance);
      assert.lengthOf(launched, 0);
    }),
  );

  it.effect(
    "asked for Files alone, opens no editor though one is chosen, and answers the file's place",
    () =>
      Effect.gen(function* () {
        const { outside, launched, settings } = yield* linux;
        const { quark, repository } = yield* withRepository({ "src/a.ts": "x\n" }, {}, outside);
        const { id, membership } = yield* startedThread(quark, repository.id);
        settings.set("editor", "zed");
        const answer = yield* quark.call(openInService.openFile, {
          threadId: id,
          membershipId: membership.id,
          path: "src/a.ts",
          line: 2,
          inFiles: true,
        });
        assert.deepStrictEqual(
          { opened: answer.opened, place: answer.place },
          { opened: false, place: "src/a.ts" },
        );
        assert.lengthOf(launched, 0);
      }),
  );

  it.effect("opens a worktree's file in the chosen editor, or answers its path with none", () =>
    Effect.gen(function* () {
      const { outside, launched, settings, zed } = yield* linux;
      const { quark, repository } = yield* withRepository({ "src/a.ts": "x\n" }, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      const at = { threadId: id, membershipId: membership.id };
      const file = join(folderOf(quark, id, membership), "src", "a.ts");
      // None chosen: the window opens it in the system's app.
      assert.deepStrictEqual(
        yield* quark.call(openInService.openFile, { ...at, path: "src/a.ts", line: 3 }),
        { opened: false, path: file, place: "src/a.ts" },
      );
      settings.set("editor", "zed");
      assert.deepStrictEqual(
        yield* quark.call(openInService.openFile, { ...at, path: "src/a.ts", line: 3, column: 2 }),
        { opened: true, path: file, place: "src/a.ts" },
      );
      assert.deepStrictEqual(launched, [[zed, `${file}:3:2`]]);
      const folder = folderOf(quark, id, membership);
      assert.deepStrictEqual(
        yield* quark.call(openInService.openFile, {
          ...at,
          path: ".matter/code.json",
          openFolderIfMissing: true,
        }),
        { opened: true, path: folder, place: "", create: true },
      );
      assert.deepStrictEqual(launched.at(-1), [zed, folder]);
      // Nothing outside the worktree.
      const outsideIt = yield* Effect.flip(
        quark.call(openInService.openFile, { ...at, path: "../../c/secret.txt" }),
      );
      assert.strictEqual(outsideIt._tag, "FILE_OUTSIDE");
    }),
  );

  it.effect("opens a path an agent's answer names, from its folder or in full, never outside", () =>
    Effect.gen(function* () {
      const { outside } = yield* linux;
      const { quark, repository } = yield* withRepository({ "src/a.ts": "x\n" }, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      // The agent works in the thread's folder; its worktrees are inside it.
      const at = { threadId: id, membershipId: null };
      const file = join(folderOf(quark, id, membership), "src", "a.ts");
      const relative = `${membership.folder}/src/a.ts`;
      assert.deepStrictEqual(
        yield* quark.call(openInService.openFile, { ...at, path: relative, line: 3 }),
        { opened: false, path: file, place: relative },
      );
      assert.deepStrictEqual(
        yield* quark.call(openInService.openFile, { ...at, path: file, line: 3 }),
        { opened: false, path: file, place: relative },
      );
      // A file the answer named that isn't there any more says so, by the
      // path the answer wrote: the thread's folder is still there.
      const gone = yield* Effect.flip(
        quark.call(openInService.openFile, { ...at, path: `${membership.folder}/src/gone.ts` }),
      );
      assert.deepStrictEqual(
        { tag: gone._tag, message: gone.message },
        {
          tag: "FILE_GONE",
          message: `${membership.folder}/src/gone.ts isn't in the thread's folder any more.`,
        },
      );
      const elsewhere = yield* tempDir;
      writeFileSync(join(elsewhere, "secret.txt"), "not the thread's\n");
      const refused = yield* Effect.flip(
        quark.call(openInService.openFile, { ...at, path: join(elsewhere, "secret.txt") }),
      );
      assert.strictEqual(refused._tag, "FILE_OUTSIDE");
    }),
  );
});

it.effect(
  "opens a scratch thread's file from its folder, and nothing a link leads outside it",
  () =>
    Effect.gen(function* () {
      const { outside, launched, settings, zed } = yield* linux;
      const { quark } = yield* withRepository({}, {}, outside);
      const id = yield* start(quark, null, "Notes");
      const folder = join(quark.dataDir, "t", id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "notes.md"), "# Notes\n");
      const secret = join(yield* tempDir, "secret.txt");
      writeFileSync(secret, "no\n");
      symlinkSync(secret, join(folder, "secret.md"));
      settings.set("editor", "zed");
      const at = { threadId: id, membershipId: null };
      assert.deepStrictEqual(
        yield* quark.call(openInService.openFile, { ...at, path: "notes.md" }),
        { opened: true, path: join(folder, "notes.md"), place: "notes.md" },
      );
      assert.deepStrictEqual(launched, [[zed, join(folder, "notes.md")]]);
      const led = yield* Effect.flip(
        quark.call(openInService.openFile, { ...at, path: "secret.md" }),
      );
      assert.strictEqual(led._tag, "FILE_OUTSIDE");
      assert.lengthOf(launched, 1);
    }),
);

describe("Windows' editors", () => {
  it.effect(
    "are found by App Paths and install folders, each there, and say why they don't open",
    () =>
      Effect.gen(function* () {
        const root = yield* tempDir;
        const local = join(root, "Local");
        const programFiles = join(root, "Program Files");
        const touch = (...path: string[]) => {
          mkdirSync(join(...path.slice(0, -1)), { recursive: true });
          writeFileSync(join(...path), "");
          return join(...path);
        };
        touch(local, "Programs", "Microsoft VS Code", "Code.exe");
        touch(programFiles, "JetBrains", "IntelliJ IDEA 2026.2", "bin", "idea64.exe");
        const cursor = touch(root, "Elsewhere", "Cursor.exe");
        const appPaths: Record<string, string> = {
          "Cursor.exe": `    (Default)    REG_SZ    ${cursor}\r\n`,
          // An entry for a program that isn't there any more.
          "Zed.exe": `    (Default)    REG_SZ    ${join(root, "gone", "Zed.exe")}\r\n`,
        };
        const outside: Outside = {
          desktop: {
            platform: "win32",
            env: { LOCALAPPDATA: local, ProgramFiles: programFiles },
            home: root,
            user: "me",
            hostname: "box",
          },
          programs: (file, args) => {
            if (file !== "reg") return undefined;
            const exe = (args[1] ?? "").split("\\").at(-1) ?? "";
            return args[1]?.startsWith("HKCU") && appPaths[exe] !== undefined
              ? { stdout: appPaths[exe], code: 0 }
              : { stdout: "", code: 1 };
          },
        };
        const { quark, repository } = yield* withRepository({}, {}, outside);
        const { id, membership } = yield* startedThread(quark, repository.id);
        const at = { threadId: id, membershipId: membership.id };
        const names = (yield* quark.call(openInService.targets, at)).editors.map(
          (each) => each.name,
        );
        assert.deepStrictEqual(names, ["Visual Studio Code", "Cursor", "IntelliJ IDEA"]);
        const refused = yield* Effect.flip(
          quark.call(openInService.openInEditor, { ...at, editor: "vscode" }),
        );
        assert.strictEqual(refused._tag, "OPEN_UNAVAILABLE");
      }),
  );
});
