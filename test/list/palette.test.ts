// Code's threads in Matter's ⌘K: threads not settled first in the list's
// order, then settled ones, the last settled first; each found by its title,
// its repositories and its branches. Matter fits the text and the count.
import { describe, expect, test } from "vitest";
import { paletteOf } from "../../src/list/palette.ts";
import type { Repository } from "../../src/stored/repositories.ts";
import type { Thread } from "../../src/stored/threads.ts";

const repository = { id: "rweb00000001", title: "web" } as unknown as Repository;
const thread = (id: string, title: string, place: Thread["place"], branch?: string) =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place,
    order: 0,
    held: null,
    repositories:
      branch === undefined
        ? []
        : [
            {
              id: `m${id.slice(1)}`,
              repositoryId: repository.id,
              worktree: { _tag: "present", branch, base: "b", port: 4100 },
            },
          ],
  }) as unknown as Thread;

describe("The ⌘K index", () => {
  test("lists threads not settled first, then the last settled first, by title, repository and branch", () => {
    const entries = paletteOf(
      [
        thread("tolder000001", "Old one", { _tag: "settled", at: 1, reason: "byHand" }),
        thread("tactive00001", "Fix the login", { _tag: "active" }, "code/fix-login"),
        thread("tnewer000001", "New one", { _tag: "settled", at: 2, reason: "idle" }),
        thread("tscratch0001", "Notes", { _tag: "pinned" }),
      ],
      [repository],
    );
    expect(
      entries.map(({ id, title, kind, detail, keywords }) => [id, title, kind, detail, keywords]),
    ).toEqual([
      ["thread:tactive00001", "Fix the login", "Thread", "web", ["code/fix-login"]],
      ["thread:tscratch0001", "Notes", "Thread", "No repository", undefined],
      ["thread:tnewer000001", "New one", "Settled thread", "No repository", undefined],
      ["thread:tolder000001", "Old one", "Settled thread", "No repository", undefined],
    ]);
  });
});
