// What the Files panel says beside a name, and where an entry is.
import { assert, describe, it } from "@effect/vitest";
import { entryWords, pathIn, sizeWords } from "../../ui/files/shown.ts";

describe("The Files panel's words", () => {
  it("say a link and what isn't a file, and nothing beside a file or a folder", () => {
    assert.isNull(entryWords({ name: "a", kind: "file", size: 512 }));
    assert.strictEqual(sizeWords(2048), "2.0 KB");
    assert.strictEqual(sizeWords(3 * 1024 * 1024), "3.0 MB");
    assert.strictEqual(entryWords({ name: "l", kind: "link", size: 0 }), "link");
    assert.strictEqual(entryWords({ name: "p", kind: "other", size: 0 }), "not a file");
    assert.isNull(entryWords({ name: "src", kind: "folder", size: 0 }));
  });

  it("put an entry under its folder, the thread's folder being none", () => {
    assert.strictEqual(pathIn("", "notes.md"), "notes.md");
    assert.strictEqual(pathIn("src/lib", "a.ts"), "src/lib/a.ts");
  });
});
