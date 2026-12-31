// The light read of one Bitbucket repository's held pull requests: many by
// number in one request, each with a mark that moves when it changes.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { badgesOf } from "../../../src/domain/hosts/bitbucket-list.ts";
import { bitbucketCredential as credential, replay } from "../testing.ts";

const aui = { host: "bitbucket.org", owner: "atlassian", name: "aui" } as const;
const LIST = "https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests";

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
