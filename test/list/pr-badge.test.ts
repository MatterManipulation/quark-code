import { assert, it } from "@effect/vitest";
import type { PrStatus } from "../../src/domain/prs/model.ts";
import type { PrLive } from "../../src/git/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { prItemsOf } from "../../ui/list/sidebar-logic.ts";

it("shows a light read's badge only until a status is read", () => {
  const id = "m1" as MembershipId;
  const worktree = { _tag: "present", branch: "fix" };
  const thread = { repositories: [{ id, worktree }] } as unknown as Thread;
  const ref = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 1 } as const;
  const kept = { [id]: { ref, branch: "fix", mergedAt: null } };
  const shown = (live: Partial<PrLive>) => {
    const read: PrLive = { status: null, readAt: null, failure: null, ...live };
    const [item] = prItemsOf(thread, kept, { "github.com/acme/app#1": read });
    return [item?.tone, item?.title];
  };
  const badge = { title: "Light", state: "open" } as const;
  assert.deepStrictEqual(shown({}), ["pending", null]);
  assert.deepStrictEqual(shown({ badge }), ["open", "Light"]);
  const status = { title: "Read", state: "closed" } as PrStatus;
  assert.deepStrictEqual(shown({ badge, status }), ["closed", "Read"]);
});
