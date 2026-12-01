// `list_pull_requests`'s pages: cut where rows stop fitting in Matter's
// reply, going on from where the last one stopped, refused once the read
// they were cut from has changed, on to the hosts' next reads past its last
// row; T3's ranking for words searched for, and sizes for the size sorts.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { ListEntry, ListSort } from "../../src/domain/prs/list.ts";
import { REPLY_BYTES } from "../../src/git/pr-pages.ts";
import { answerOf } from "../../src/prs/list-answers.ts";
import { type Continuation, cappedAll, type HostPage } from "../../src/prs/lists.ts";

const repo = { host: "github.com", owner: "acme", name: "app" } as const;
const entry = (number: number, over: Partial<ListEntry> = {}): ListEntry => ({
  ref: { repo, number },
  // Long titles, so the rows fill more than one reply.
  title: `${"Make the login form say why it refused ".repeat(25)}#${number}`,
  author: { id: "1", name: "octocat" },
  headBranch: `code/change-${number}`,
  baseBranch: "main",
  state: "open",
  draft: false,
  mergeability: "mergeable",
  labels: [],
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: new Date(Date.UTC(2026, 10, 18) - number * 60_000).toISOString(),
  ...over,
});
const GOES_ON = { authored: { updatedBefore: "2026-11-17T00:00:00Z", seen: [] } };
const pageOf = (entries: readonly ListEntry[], more: boolean): HostPage => ({
  host: "github.com",
  read: {
    authored: entries.slice(0, 60),
    reviewRequested: entries.slice(60),
    failures: [],
    next: more ? GOES_ON : {},
  },
  readAt: 0,
  failure: null,
});
const rows = Array.from({ length: 99 }, (_, at) => entry(at + 1));
const page = (
  pages: readonly HostPage[],
  start: Continuation | null = null,
  sort: ListSort = "updated",
  text = "",
  sizes: ReadonlyMap<string, { additions: number; deletions: number }> = new Map(),
) => Effect.sync(() => answerOf({ of: "list", pages, start, sort, text, sizes }));
const urls = (answer: {
  untrusted: { authored: { url: string }[]; reviewRequested: { url: string }[] };
}) => [
  ...answer.untrusted.authored.map((row) => row.url),
  ...answer.untrusted.reviewRequested.map((row) => row.url),
];

describe("list_pull_requests's pages", () => {
  it.effect("fit in one reply each and go on, each row once, then to the hosts' next reads", () =>
    Effect.gen(function* () {
      const pages = [pageOf(rows, true)];
      const seen: string[] = [];
      let start: Continuation | null = null;
      let count = 0;
      for (;;) {
        const answered: Effect.Success<ReturnType<typeof page>> = yield* page(pages, start);
        const { answer, next } = answered;
        assert.isAtMost(
          Buffer.byteLength(JSON.stringify({ ...answer, next: "x".repeat(36) })),
          REPLY_BYTES,
        );
        seen.push(...urls(answer));
        count += 1;
        assert.isNotNull(next);
        if (next?.skip === 0) {
          // Past the read's last row: on to where the host goes on.
          assert.deepStrictEqual(next.cursors, { "github.com": GOES_ON });
          break;
        }
        start = next;
      }
      assert.isAbove(count, 1);
      assert.strictEqual(seen.length, 99);
      assert.strictEqual(new Set(seen).size, 99);
    }),
  );

  it.effect("end with no next once every row was given and no host has more", () =>
    Effect.gen(function* () {
      const { answer, next } = yield* page([pageOf(rows.slice(0, 3), false)]);
      assert.lengthOf(urls(answer), 3);
      assert.isNull(next);
    }),
  );

  it.effect("say when a read found nothing to give yet but the hosts have more", () =>
    Effect.gen(function* () {
      const { answer, next } = yield* page([pageOf([], true)]);
      assert.isNotNull(next);
      assert.match(answer.nextStep, /hosts have more/);
      const done = yield* page([pageOf([], false)]);
      assert.match(done.answer.nextStep, /Nothing involves/);
    }),
  );
});

describe("list_pull_requests's order", () => {
  it.effect("ranks an exact title above a newer row the host found by its body", () =>
    Effect.gen(function* () {
      const body = entry(1, { title: "Stage 4 host acts fixture" });
      const exact = entry(2, { title: "Greet people by name" });
      const { answer } = yield* page(
        [pageOf([body, exact], false)],
        null,
        "ready",
        "greet people by name",
      );
      assert.deepStrictEqual(urls(answer), [
        "https://github.com/acme/app/pull/2",
        "https://github.com/acme/app/pull/1",
      ]);
    }),
  );

  it.effect("sorts the largest first by the sizes read, and says them", () =>
    Effect.gen(function* () {
      const key = (number: number) => `github.com/acme/app#${number}`;
      const sizes = new Map([
        [key(3), { additions: 40, deletions: 2 }],
        [key(1), { additions: 7, deletions: 0 }],
      ]);
      const { answer } = yield* page(
        [pageOf([entry(1), entry(2), entry(3)], false)],
        null,
        "largest",
        "",
        sizes,
      );
      assert.deepStrictEqual(
        urls(answer).map((url) => url.split("/").at(-1)),
        ["3", "1", "2"],
      );
      const [largest, , unread] = answer.untrusted.authored;
      assert.deepStrictEqual([largest?.additions, largest?.deletions], [40, 2]);
      // A row whose size wasn't read says none.
      assert.isUndefined(unread?.additions);
    }),
  );
});

describe("The window's list", () => {
  it("holds 500 rows across both hosts, the newest, and says past them there is more", () => {
    const hostOf = (host: "github.com" | "bitbucket.org", from: number, more: boolean) => ({
      host,
      list: {
        authored: Array.from({ length: 300 }, (_, at) =>
          entry(from + at * 2, { ref: { repo: { ...repo, host }, number: from + at * 2 } }),
        ),
        reviewRequested: [],
        failures: [],
        more,
        capped: false,
      },
      readAt: 0,
      failure: null,
    });
    const [github, bitbucket] = cappedAll([
      hostOf("github.com", 1, true),
      hostOf("bitbucket.org", 2, false),
    ]);
    const rows = [...(github?.list?.authored ?? []), ...(bitbucket?.list?.authored ?? [])];
    assert.lengthOf(rows, 500);
    // The newest are the lowest numbers here: none past 500 stays.
    assert.isTrue(rows.every((each) => each.ref.number <= 500));
    assert.deepStrictEqual(
      [github?.list?.more, github?.list?.capped, bitbucket?.list?.more, bitbucket?.list?.capped],
      [false, true, false, true],
    );
  });
});
