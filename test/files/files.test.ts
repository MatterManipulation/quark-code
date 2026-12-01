// A scratch thread's Files: its folder listed a folder at a time and a file
// read for the panel, read-only and bounded, nothing outside the thread's
// folder by real path, no link followed in a listing, no special file opened.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { QUARK_LIMITS } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { FOLDER_SHOWN, filesService, IMAGE_SHOWN, TEXT_SHOWN } from "../../src/files/service.ts";
import { realInside } from "../../src/threads/folder.ts";
import { tempDir } from "../domain/testing.ts";
import { start, withCode } from "../threads-testing.ts";

const scratch = Effect.gen(function* () {
  const { quark } = yield* withCode();
  const threadId = yield* start(quark, null, "Notes");
  const folder = join(quark.dataDir, "t", threadId);
  mkdirSync(folder, { recursive: true });
  return { quark, threadId, folder };
});

describe("A scratch thread's Files", () => {
  it.effect("list a folder: folders first, then files by name, hidden ones when asked", () =>
    Effect.gen(function* () {
      const { quark, threadId, folder } = yield* scratch;
      mkdirSync(join(folder, "src"));
      writeFileSync(join(folder, "b.md"), "bee\n");
      writeFileSync(join(folder, "a.md"), "a\n");
      writeFileSync(join(folder, ".env"), "SECRET=1\n");
      symlinkSync("a.md", join(folder, "to-a"));
      const listed = yield* quark.call(filesService.folder, { threadId, path: "", hidden: false });
      assert.deepStrictEqual(listed, {
        entries: [
          { name: "src", kind: "folder", size: 0 },
          { name: "a.md", kind: "file", size: 2 },
          { name: "b.md", kind: "file", size: 4 },
          { name: "to-a", kind: "link", size: 0 },
        ],
        more: 0,
      });
      const all = yield* quark.call(filesService.folder, { threadId, path: "", hidden: true });
      assert.deepStrictEqual(
        all.entries.map((each) => each.name),
        ["src", ".env", "a.md", "b.md", "to-a"],
      );
    }),
  );

  it.effect("show a folder's first entries and say how many more it holds", () =>
    Effect.gen(function* () {
      const { quark, threadId, folder } = yield* scratch;
      for (let n = 0; n < FOLDER_SHOWN + 3; n += 1)
        writeFileSync(join(folder, `f${String(n).padStart(4, "0")}`), "");
      const listed = yield* quark.call(filesService.folder, { threadId, path: "", hidden: false });
      assert.lengthOf(listed.entries, FOLDER_SHOWN);
      assert.strictEqual(listed.more, 3);
    }),
  );

  it.effect("read a text file, cut past what the panel shows, and say what else a file is", () =>
    Effect.gen(function* () {
      const { quark, threadId, folder } = yield* scratch;
      writeFileSync(join(folder, "notes.md"), "# Notes\n");
      writeFileSync(join(folder, "big.txt"), "x".repeat(TEXT_SHOWN + 10));
      writeFileSync(join(folder, "data.bin"), Buffer.from([1, 0, 2, 3]));
      // No NUL in it, but bytes UTF-8 can't read: binary all the same.
      writeFileSync(join(folder, "noise.bin"), Buffer.from([0xff, 0xfe, 0x41, 0xc3, 0x28]));
      writeFileSync(join(folder, "dot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const read = (path: string) => quark.call(filesService.file, { threadId, path });
      assert.deepStrictEqual(yield* read("notes.md"), {
        _tag: "text",
        text: "# Notes\n",
        size: 8,
        cut: false,
      });
      const big = yield* read("big.txt");
      assert.deepInclude(big, { _tag: "text", cut: true, size: TEXT_SHOWN + 10 });
      assert.strictEqual(big._tag === "text" ? big.text.length : 0, TEXT_SHOWN);
      assert.deepStrictEqual(yield* read("data.bin"), {
        _tag: "other",
        kind: "binary file",
        size: 4,
      });
      assert.deepStrictEqual(yield* read("noise.bin"), {
        _tag: "other",
        kind: "binary file",
        size: 5,
      });
      assert.deepStrictEqual(yield* read("dot.png"), {
        _tag: "image",
        mediaType: "image/png",
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
        size: 4,
      });
    }),
  );

  it.effect("draw an image only as large as fits a call's answer, with room", () =>
    Effect.gen(function* () {
      const { quark, threadId, folder } = yield* scratch;
      writeFileSync(join(folder, "fits.png"), Buffer.alloc(IMAGE_SHOWN, 1));
      writeFileSync(join(folder, "big.png"), Buffer.alloc(3 * 1024 * 1024, 1));
      const fits = yield* quark.call(filesService.file, { threadId, path: "fits.png" });
      assert.strictEqual(fits._tag, "image");
      assert.isBelow(Buffer.byteLength(JSON.stringify(fits)), QUARK_LIMITS.resultBytes);
      assert.deepStrictEqual(yield* quark.call(filesService.file, { threadId, path: "big.png" }), {
        _tag: "other",
        kind: "image too large to show",
        size: 3 * 1024 * 1024,
      });
    }),
  );

  it.effect("read valid UTF-8 as text where a character spans the sniff's cut", () =>
    Effect.gen(function* () {
      const { quark, threadId, folder } = yield* scratch;
      // 7,996 ASCII bytes, then é across the window that tells text from binary.
      const text = `${"a".repeat(7_996)}é${"b".repeat(100)}`;
      writeFileSync(join(folder, "long.txt"), text);
      const shown = yield* quark.call(filesService.file, { threadId, path: "long.txt" });
      assert.deepInclude(shown, { _tag: "text", text, cut: false });
    }),
  );

  it.effect("refuse anything that leads outside the thread's folder, naming it", () =>
    Effect.gen(function* () {
      const { quark, threadId, folder } = yield* scratch;
      const elsewhere = yield* tempDir;
      writeFileSync(join(elsewhere, "secret.txt"), "not the thread's\n");
      symlinkSync(join(elsewhere, "secret.txt"), join(folder, "secret"));
      symlinkSync(elsewhere, join(folder, "out"));
      assert.deepInclude(
        yield* Effect.flip(quark.call(filesService.file, { threadId, path: "secret" })),
        { _tag: "FILE_OUTSIDE", path: "secret" },
      );
      assert.deepInclude(
        yield* Effect.flip(
          quark.call(filesService.folder, { threadId, path: "out", hidden: false }),
        ),
        { _tag: "FILE_OUTSIDE", path: "out" },
      );
      assert.deepInclude(
        yield* Effect.flip(quark.call(filesService.file, { threadId, path: "../x" })),
        { _tag: "FILE_OUTSIDE", path: "../x" },
      );
    }),
  );

  it.effect.skipIf(process.platform === "win32")("never open a FIFO: it is named by its kind", () =>
    Effect.gen(function* () {
      const { quark, threadId, folder } = yield* scratch;
      execFileSync("mkfifo", [join(folder, "pipe")]);
      assert.deepStrictEqual(yield* quark.call(filesService.file, { threadId, path: "pipe" }), {
        _tag: "other",
        kind: "fifo",
        size: 0,
      });
    }),
  );

  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "say plainly when a folder can't be read",
    () =>
      Effect.gen(function* () {
        const { quark, threadId, folder } = yield* scratch;
        const locked = join(folder, "locked");
        mkdirSync(locked);
        chmodSync(locked, 0o111);
        const failure = yield* Effect.flip(
          quark.call(filesService.folder, { threadId, path: "locked", hidden: false }),
        ).pipe(Effect.ensuring(Effect.sync(() => chmodSync(locked, 0o755))));
        assert.deepInclude(failure, { _tag: "FILE_UNREADABLE", path: "locked", reason: "EACCES" });
      }),
  );
});

describe("The one inside-the-folder rule", () => {
  it.effect.skipIf(process.platform === "win32")(
    "looks again after the read: a parent swapped for a link outside refuses what was read",
    () =>
      Effect.gen(function* () {
        const root = yield* tempDir;
        const elsewhere = yield* tempDir;
        mkdirSync(join(root, "sub"));
        writeFileSync(join(root, "sub", "a.txt"), "the thread's\n");
        writeFileSync(join(elsewhere, "a.txt"), "not the thread's\n");
        const read = yield* realInside(root, "sub/a.txt", (real) =>
          Effect.sync(() => {
            // Between the real-path check and the read, as the probe swaps it.
            renameSync(join(root, "sub"), join(root, "sub-was"));
            symlinkSync(elsewhere, join(root, "sub"));
            return readFileSync(real, "utf8");
          }),
        );
        assert.strictEqual(read, "outside");
      }),
  );

  it.effect("hands back what was read when nothing moved", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      mkdirSync(join(root, "sub"));
      writeFileSync(join(root, "sub", "a.txt"), "the thread's\n");
      const read = yield* realInside(root, "sub/a.txt", (real) =>
        Effect.sync(() => readFileSync(real, "utf8")),
      );
      assert.deepInclude(read, { value: "the thread's\n" });
    }),
  );
});
