// Bitbucket's viewed marks as Code keeps them in `pr_viewed`: each viewer's
// on one pull request's files, with the revision ticked, gone with the
// repository. The store is opened as Code opens it, in a folder of the test's.
import { assert, describe, it } from "@effect/vitest";
import { Quark } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { viewedMarkStore, viewedOf } from "../../src/prs/viewed-marks.ts";
import { Repositories } from "../../src/repositories/repositories.ts";
import { Store } from "../../src/stored/store.ts";
import { tempDir } from "../domain/testing.ts";

const ref = { repo: { host: "bitbucket.org", owner: "acme", name: "app" }, number: 7 } as const;
const repository = {
  id: "rapp00000001",
  source: { _tag: "remote", url: "https://bitbucket.org/acme/app.git" },
};

/** The marks' owner over Code's store in a fresh folder, with one repository Code has. */
const opened = Effect.gen(function* () {
  const dataDir = yield* tempDir;
  const layer = Store.layer.pipe(
    Layer.provide(Layer.succeed(Quark, { dataDir } as Quark["Service"])),
  );
  const context = yield* Layer.build(layer);
  const store = Context.get(context, Store);
  yield* store.write((db) =>
    db.run(
      store.prepare<[string]>(
        "INSERT INTO repositories (id, title, source, trust) VALUES (?, 'App', 'https://bitbucket.org/acme/app.git', 'untrusted')",
      ),
      repository.id,
    ),
  );
  const marks = yield* viewedMarkStore.pipe(
    Effect.provideService(Store, store),
    Effect.provideService(Repositories, {
      all: Effect.succeed([repository]),
    } as unknown as Repositories["Service"]),
  );
  return { store, marks };
});

describe("Bitbucket's viewed marks in the store", () => {
  it.effect("keep each viewer's ticks with their revision, drop on untick, and read Changed", () =>
    Effect.gen(function* () {
      const { marks } = yield* opened;
      yield* marks.press(ref, "me", [
        { path: "a.ts", viewed: true, revision: "111" },
        { path: "b.ts", viewed: true, revision: null },
      ]);
      yield* marks.press(ref, "you", [{ path: "a.ts", viewed: true, revision: "111" }]);
      // Ticked again at a new revision, and one taken back.
      yield* marks.press(ref, "me", [
        { path: "a.ts", viewed: true, revision: "222" },
        { path: "b.ts", viewed: false, revision: null },
      ]);
      const mine = yield* marks.read(ref, "me");
      assert.deepStrictEqual(mine, [{ path: "a.ts", revision: "222" }]);
      assert.deepStrictEqual(yield* marks.read(ref, "you"), [{ path: "a.ts", revision: "111" }]);
      assert.lengthOf(yield* marks.read({ ...ref, number: 8 }, "me"), 0);
      // Pushed to since: Changed; without the head's revisions, viewed.
      assert.deepStrictEqual(viewedOf(mine, new Map([["a.ts", "333"]])).files, [
        { path: "a.ts", state: "dismissed" },
      ]);
      assert.strictEqual(viewedOf(mine, null).files[0]?.state, "viewed");
    }).pipe(Effect.scoped),
  );

  it.effect("go with their repository", () =>
    Effect.gen(function* () {
      const { store, marks } = yield* opened;
      yield* marks.press(ref, "me", [{ path: "a.ts", viewed: true, revision: "1" }]);
      yield* store.write((db) =>
        db.run(store.prepare<[string]>("DELETE FROM repositories WHERE id = ?"), repository.id),
      );
      const left = yield* store.read((db) =>
        db.all(store.prepare<[], { n: number }>("SELECT count(*) AS n FROM pr_viewed")),
      );
      assert.strictEqual(left[0]?.n, 0);
    }).pipe(Effect.scoped),
  );
});
