// The Pull requests page's list on Bitbucket: one read of a repository for
// both groups, its `q=` naming the viewer by uuid, read from Bitbucket's
// real answers (atlassian/aui, public, recorded 2026-11-18 with no token):
// list items with no `participants`, and the same pull request answered
// once per reviewer.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { badgesOf, listPrs, predicatesOf } from "../../../src/domain/hosts/bitbucket-list.ts";
import type { ListAsk, ListCursor } from "../../../src/domain/prs/list.ts";
import { bitbucketCredential as credential, fixture, replay } from "../testing.ts";

const aui = { host: "bitbucket.org", owner: "atlassian", name: "aui" } as const;
/** An author and reviewer of the recorded answers. */
const SAM = { id: "{e9c176b0-d88f-4e03-ab3c-fd7472391e5a}", name: "Sam Example" };
const ask = (over: Partial<ListAsk> = {}): ListAsk => ({
  state: "open",
  involvement: "all",
  text: "",
  filters: {},
  ...over,
});
const LIST = "https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests";
const urlOf = (asked: ListAsk, cursor?: ListCursor) =>
  `${LIST}?pagelen=50&sort=-updated_on&fields=%2Bvalues.reviewers&q=${encodeURIComponent(predicatesOf(aui, SAM, asked, cursor).join(" AND "))}`;

/** Sam's list of aui, but for what a test changes. */
const listing = (over: Partial<Parameters<typeof listPrs>[1]> = {}) =>
  listPrs(credential, {
    repo: aui,
    viewer: SAM,
    ask: ask(),
    cursor: undefined,
    limit: 5,
    keep: () => true,
    ...over,
  });

describe("Bitbucket's read of a repository for the list", () => {
  it("names the viewer as author or reviewer, with the state in q", () => {
    const me = `"${SAM.id}"`;
    assert.deepStrictEqual(predicatesOf(aui, SAM, ask(), undefined), [
      `(author.uuid=${me} OR reviewers.uuid=${me})`,
      'state="OPEN"',
    ]);
    assert.deepStrictEqual(
      predicatesOf(
        aui,
        SAM,
        ask({
          state: "closed",
          involvement: "reviewing",
          text: 'say "hi"',
          filters: { author: "@me", draft: "only" },
        }),
        { updatedBefore: "2026-11-17T17:26:14.218023+00:00", seen: ["atlassian/aui#5511"] },
      ),
      [
        `reviewers.uuid=${me}`,
        '(state="DECLINED" OR state="SUPERSEDED")',
        '(title ~ "say \\"hi\\"" OR description ~ "say \\"hi\\"")',
        '(author.nickname = "Sam Example" OR author.display_name = "Sam Example")',
        "draft = true",
        "updated_on < 2026-11-17T17:26:14.219Z",
        "id != 5511",
      ],
    );
  });

  it.effect("puts the viewer's own in Authored and the rest in Review requested", () =>
    Effect.gen(function* () {
      const { layer, sent } = replay({ [urlOf(ask())]: "bitbucket/pulls-involving-open.json" });
      const read = yield* listing({ limit: 99 }).pipe(Effect.provide(layer));
      assert.lengthOf(sent, 1);
      assert.isNull(read.next);
      const recorded = JSON.parse(fixture("bitbucket/pulls-involving-open.json")) as {
        values: { id: number; author: { uuid: string } }[];
      };
      const own = recorded.values
        .filter((each) => each.author.uuid === SAM.id)
        .map((each) => each.id);
      assert.deepStrictEqual(
        read.authored.map((entry) => entry.ref.number),
        own,
      );
      assert.strictEqual(read.authored.length + read.reviewRequested.length, 27);
      const [first] = read.reviewRequested;
      assert.strictEqual(first?.ref.number, 5489);
      assert.strictEqual(first?.state, "open");
      assert.strictEqual(first?.mergeability, "unknown");
      assert.isUndefined(first?.checks);
    }),
  );

  it.effect("takes a pull request Bitbucket answers once per reviewer only once", () =>
    Effect.gen(function* () {
      const merged = ask({ state: "merged" });
      const { layer } = replay({ [urlOf(merged)]: "bitbucket/pulls-involving-merged.json" });
      // Fewer than the first page holds once each is taken once.
      const read = yield* listing({ ask: merged, limit: 30 }).pipe(Effect.provide(layer));
      const numbers = [...read.authored, ...read.reviewRequested].map((entry) => entry.ref.number);
      assert.lengthOf(numbers, 30);
      assert.lengthOf(new Set(numbers), 30);
      assert.include(numbers, 5554);
      assert.isNotNull(read.next);
    }),
  );

  it.effect("goes on from the last row it took, the rows it gave left out by id", () =>
    Effect.gen(function* () {
      const cursor = {
        updatedBefore: "2026-11-17T17:26:14.218023+00:00",
        seen: ["atlassian/aui#5511"],
      };
      const { layer } = replay({
        [urlOf(ask())]: "bitbucket/pulls-involving-open.json",
        [urlOf(ask(), cursor)]: "bitbucket/pulls-involving-open-next.json",
      });
      const read = (from?: ListCursor) => listing({ cursor: from }).pipe(Effect.provide(layer));
      const first = yield* read();
      assert.deepStrictEqual(first.next, cursor);
      const second = yield* read(first.next ?? undefined);
      const numbers = [...second.authored, ...second.reviewRequested]
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((entry) => entry.ref.number);
      assert.deepStrictEqual(numbers, [5508, 5506, 5504, 5503, 5500]);
    }),
  );

  it.effect("reads nothing from a boundary that isn't an instant", () =>
    Effect.gen(function* () {
      const { layer, sent } = replay({});
      const read = yield* listing({
        cursor: { updatedBefore: '2026-11-17" OR state="MERGED', seen: [] },
      }).pipe(Effect.provide(layer));
      assert.lengthOf(sent, 0);
      assert.lengthOf(read.reviewRequested, 0);
    }),
  );

  it.effect("keeps an author Bitbucket matched by nickname", () =>
    Effect.gen(function* () {
      // The recorded answer, one author's nickname changed: built, as no
      // recorded author's nickname differs from their display name.
      const recorded = JSON.parse(fixture("bitbucket/pulls-involving-open.json")) as {
        values: { id: number; author: Record<string, unknown> }[];
      };
      const [one] = recorded.values;
      const built = {
        ...recorded,
        values: [{ ...one, author: { ...one?.author, nickname: "renovate" } }],
      };
      const asked = ask({ filters: { author: "renovate" } });
      const { layer } = replay({ [urlOf(asked)]: { body: JSON.stringify(built) } });
      const read = yield* listing({ ask: asked }).pipe(Effect.provide(layer));
      assert.deepStrictEqual(
        [...read.authored, ...read.reviewRequested].map((entry) => entry.ref.number),
        [one?.id],
      );
    }),
  );
});

describe("Bitbucket's light read of a repository's held pull requests", () => {
  const FIELDS = "values.id,values.title,values.state,values.draft,values.updated_on";
  const item = (id: number, state: string, updated = "2026-11-18T10:00:00.1+00:00") => ({
    id,
    title: `#${id}`,
    state,
    draft: id === 2,
    updated_on: updated,
  });
  const light = (numbers: readonly number[], values: readonly object[]) => {
    const q = encodeURIComponent(numbers.map((number) => `id=${number}`).join(" OR "));
    const { layer, sent } = replay({
      [`${LIST}?pagelen=50&fields=${FIELDS}&q=${q}`]: { body: JSON.stringify({ values }) },
    });
    return Effect.map(
      badgesOf(
        credential,
        numbers.map((number) => ({ repo: aui, number })),
      ).pipe(Effect.provide(layer)),
      (badges) => ({ badges, sent }),
    );
  };

  it.effect("answers each at its place in one request, merged ones too, null for one gone", () =>
    Effect.gen(function* () {
      const { badges, sent } = yield* light(
        [1, 2, 3, 4, 5],
        [item(5, "SUPERSEDED"), item(3, "MERGED"), item(2, "OPEN"), item(1, "OPEN")],
      );
      assert.deepStrictEqual(
        badges.map((said) => said && [said.title, said.state]),
        [["#1", "open"], ["#2", "draft"], ["#3", "merged"], null, ["#5", "closed"]],
      );
      assert.lengthOf(sent, 1);
    }),
  );

  it.effect("marks a change by its state and the time it was updated", () =>
    Effect.gen(function* () {
      const markOf = (...given: Parameters<typeof item>) =>
        Effect.map(light([given[0]], [item(...given)]), ({ badges }) => badges[0]?.mark);
      const before = yield* markOf(1, "OPEN");
      assert.strictEqual(yield* markOf(1, "OPEN"), before);
      assert.notStrictEqual(yield* markOf(1, "MERGED"), before);
      assert.notStrictEqual(yield* markOf(1, "OPEN", "2026-11-18T10:00:00.2+00:00"), before);
    }),
  );

  it.effect("keeps a full page's address short", () =>
    Effect.gen(function* () {
      const { sent } = yield* light(
        Array.from({ length: 50 }, (_, at) => 100_000 + at),
        [],
      );
      assert.isBelow(sent[0]?.url.length ?? Number.POSITIVE_INFINITY, 2_000);
    }),
  );
});
