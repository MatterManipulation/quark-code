import { assert, it } from "@effect/vitest";
import * as Option from "effect/Option";
import type { PrRead } from "../../src/domain/prs/lane.ts";
import type { PrStatus } from "../../src/domain/prs/model.ts";
import type { PrLive } from "../../src/git/service.ts";
import { liveOf } from "../../src/prs/statuses.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { prItemsOf } from "../../ui/list/sidebar-logic.ts";

const ref = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 1 } as const;
const badge = { title: "Light", state: "open" } as const;
const status = { title: "Read", state: "closed" } as PrStatus;

it("shows a light read's badge only until a status is read", () => {
  const id = "m1" as MembershipId;
  const worktree = { _tag: "present", branch: "fix" };
  const thread = { repositories: [{ id, worktree }] } as unknown as Thread;
  const kept = { [id]: { ref, branch: "fix", mergedAt: null } };
  const shown = (live: Partial<PrLive>) => {
    const read: PrLive = { status: null, readAt: null, failure: null, ...live };
    const [item] = prItemsOf(thread, kept, { "github.com/acme/app#1": read });
    return [item?.tone, item?.title];
  };
  assert.deepStrictEqual(shown({}), ["pending", null]);
  assert.deepStrictEqual(shown({ badge }), ["open", "Light"]);
  assert.deepStrictEqual(shown({ badge, status }), ["closed", "Read"]);
});

it("counts a light read's badge as news only while no status is read", () => {
  const unread: PrRead = {
    ref,
    status: Option.none(),
    readAt: null,
    failure: Option.none(),
    askedAt: null,
    failures: 0,
    retryAt: 0,
  };
  const read: PrRead = { ...unread, status: Option.some(status) };
  assert.deepStrictEqual(liveOf({ ...unread, badge }).badge, badge);
  assert.deepStrictEqual(liveOf({ ...read, badge }), liveOf(read));
});
