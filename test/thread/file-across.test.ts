// A thread's place names one file, in Changes in its repository and in Files
// in the thread's folder: what it is as the panel goes from one to the other.
import { expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { fileAcross } from "../../ui/thread/file-across.ts";

const thread = (...folders: string[]) =>
  ({
    repositories: folders.map((folder) => ({ folder, repositoryId: `r-${folder}` })),
  }) as unknown as Thread;
const two = thread("rivers", "lakes");
const NONE = { file: undefined, line: undefined };

test.each([
  ["to Files", "files", { repository: "r-lakes", file: "README.md" }, { file: "lakes/README.md" }],
  ["to Files, by its only repository", "files", { file: "a/b.ts" }, { file: "rivers/a/b.ts" }],
  ["to Files, its repository gone", "files", { repository: "r-x", file: "README.md" }, NONE],
  [
    "from Files, whose path Changes has no use for",
    "changes",
    { panel: "files", file: "lakes/a.ts" },
    NONE,
  ],
  ["from Files to what is added", "add", { panel: "files", file: "lakes/a.ts" }, NONE],
  ["within Files", "files", { panel: "files", file: "lakes/b.ts" }, {}],
  ["within Changes", "changes", { repository: "r-lakes", file: "b.ts" }, {}],
  ["with none shown", "files", {}, {}],
] as const)("%s", (name, to, place, expected) => {
  const on = name.includes("only") ? thread("rivers") : two;
  expect(fileAcross(on, place as never, to)).toEqual(expected);
});

test("with several repositories, a file that names none goes nowhere", () => {
  expect(fileAcross(two, { file: "README.md" } as never, "files")).toEqual(NONE);
});

test("a thread on no repository has Files alone, whose files stay as they are", () => {
  expect(fileAcross(thread(), { file: "notes.md" } as never, "files")).toEqual({});
});
