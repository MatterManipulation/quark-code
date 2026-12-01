// A stand-in for Browser beside Code in a test: `browser.v1`'s `open` makes
// a tab that is only its address, and each tab is a gluon of kind `tab`, as
// Browser serves them. Its contract is a copy of Browser's own (`public/`),
// so a clone of Code alone runs the tests that hold Browser's tabs.
import { defineQuark, Gluons, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { browser } from "../public/browser.ts";

const TabGluon = Gluons.of("tab");

interface Tab {
  readonly id: string;
  readonly url: string;
}

export default defineQuark({
  services: [browser.v1, TabGluon],
  start: Effect.gen(function* () {
    const tabs = yield* Ref.make<readonly Tab[]>([]);
    return [
      implement(browser.v1, {
        open: ({ url }) =>
          Effect.gen(function* () {
            const tab = { id: crypto.randomUUID(), url };
            yield* Ref.update(tabs, (all) => [...all, tab]);
            return { tab: tab.id };
          }),
      }),
      implement(TabGluon, {
        find: ({ query, limit }) =>
          Effect.map(Ref.get(tabs), (all) => {
            const found = all.filter((tab) => query === undefined || tab.url.includes(query));
            return {
              items: found.slice(0, limit).map((tab) => ({ id: tab.id, title: tab.url })),
              more: found.length > limit,
            };
          }),
        describe: ({ id }) =>
          Effect.map(Ref.get(tabs), (all) => {
            const tab = all.find((each) => each.id === id);
            return tab === undefined ? { gone: true as const } : { title: tab.url };
          }),
      }),
    ];
  }),
});
