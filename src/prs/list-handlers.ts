// The Pull requests page's list, served to the window (its state while
// shown, Load more, Refresh, the rows' diff stats) and to agents
// (`list_pull_requests`) over the same reads (`lists.ts`).
import { implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { askOf, type ListSort } from "../domain/prs/list.ts";
import { prKey } from "../domain/prs/model.ts";
import { PageStale } from "../list/page-error.ts";
import { digestOf } from "../list/pages.ts";
import { showAgain } from "../stored/store.ts";
import { answerOf } from "./list-answers.ts";
import { type ListScope, listService } from "./list-service.ts";
import { PrLists } from "./lists.ts";

/** The list an agent asks for, as a continuation names it. */
const listOf = (scope: ListScope, sort: string) => digestOf([JSON.stringify(scope), sort]);

/** The sorts whose order needs the rows' sizes: T3 reads every row's stat for them. */
const SIZED: ReadonlySet<ListSort> = new Set(["ready", "largest", "smallest"]);

export const listHandlers = Effect.gen(function* () {
  const lists = yield* PrLists;
  return [
    implement(listService, {
      // Shown from its first reader to its last, read at the list's pace.
      list: Effect.fn(function* (scope) {
        const state = yield* State.memory(listService.list, null);
        const work = Stream.unwrap(Effect.as(lists.show(scope), lists.shown(scope))).pipe(
          Stream.runForEach((list) => showAgain(state, list)),
        );
        return { state, work };
      }),
      more: (scope) => lists.more(scope),
      refresh: (scope) => lists.refresh(scope),
      stats: ({ refs }) => lists.stats(refs),
      options: ({ kind, query, ...scope }) => lists.options(kind, query, scope),
      listPullRequests: Effect.fn(function* (input) {
        const scope: ListScope = {
          state: input.state ?? "open",
          involvement: input.involvement ?? "all",
          query: input.query ?? "",
          filters: {},
          ...(input.host === undefined ? {} : { host: input.host }),
          ...(input.repositoryId === undefined ? {} : { repositoryId: input.repositoryId }),
        };
        const sort = input.sort ?? "ready";
        const of = listOf(scope, sort);
        const start = input.after === undefined ? null : yield* lists.take(input.after);
        // A handle that is gone, or for another list, starts again.
        if (input.after !== undefined && (start === undefined || start?.of !== of))
          return yield* new PageStale();
        const pages = yield* lists.read(scope, start?.cursors ?? null);
        const refs = pages.flatMap((page) =>
          [...(page.read?.authored ?? []), ...(page.read?.reviewRequested ?? [])].map(
            (entry) => entry.ref,
          ),
        );
        const sized = SIZED.has(sort) ? yield* lists.stats(refs) : { stats: [], failure: null };
        const sizes = new Map(
          sized.stats.map(
            (each) =>
              [prKey(each.ref), { additions: each.additions, deletions: each.deletions }] as const,
          ),
        );
        const { answer, next } = answerOf({
          of,
          pages,
          start: start ?? null,
          sort,
          text: askOf(scope).text,
          sizes,
          unsized: sized.failure,
        });
        return { ...answer, next: next === null ? null : yield* lists.keep(next) };
      }),
    }),
  ] as const;
});
