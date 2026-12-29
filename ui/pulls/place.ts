// The Pull requests page's place, kept as Matter keeps a window's place in
// place of T3's URL and `localStorage` (Matter windows have no URL): its
// filters and sort, the words searched for, and the pull requests opened
// beside the list. A value left out is its default, never written. The
// views' declaration imports this file: schemas alone.
import * as Schema from "effect/Schema";
import { Host } from "../../src/domain/hosts/repo.ts";
import { Involvement, ListFilters, ListSort, ListState } from "../../src/domain/prs/list.ts";
import { RepositoryId } from "../../src/stored/ids.ts";

/** A pull request opened beside the list, by its page's address. */
const Opened = Schema.String.check(Schema.isMaxCodePoints(2048));

export const PullsParams = Schema.Struct({
  /** Left out: open. */
  state: Schema.optionalKey(ListState),
  /** Left out: all. */
  involvement: Schema.optionalKey(Involvement),
  /** The search box as typed: words, and T3's qualifiers over the menus. */
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(200))),
  /** Left out: merge readiness. */
  sort: Schema.optionalKey(ListSort),
  draft: Schema.optionalKey(ListFilters.fields.draft),
  review: Schema.optionalKey(ListFilters.fields.review),
  checks: Schema.optionalKey(ListFilters.fields.checks),
  author: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(200))),
  /** Each its own group: every one must match, as T3's menu sets them. */
  labels: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxCodePoints(200))).check(Schema.isMaxLength(10)),
  ),
  host: Schema.optionalKey(Host),
  repositoryId: Schema.optionalKey(RepositoryId),
  /** The pull requests opened, in the strip's order. */
  opened: Schema.optionalKey(Schema.Array(Opened).check(Schema.isMaxLength(20))),
  /** The one shown of them; left out, none is, and the list shows. */
  active: Schema.optionalKey(Opened),
  /** The detail's tab and commit, as the thread's PR tab keeps its own. */
  tab: Schema.optionalKey(Schema.Literals(["guide", "timeline", "code"])),
  commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/))),
  /** The detail takes the whole page: on a desktop, where the person keeps
   * pull requests beside the list, while the Guide shows. A phone opens a
   * pull request as a page of its own (`pull`). */
  maximised: Schema.optionalKey(Schema.Literal(true)),
});
export type PullsParams = typeof PullsParams.Type;
export type Change = (patch: Partial<PullsParams>) => void;

/** A pull request opened on a phone, a page of its own whose parent is the
 * list: its page's address, and its tab and commit as the list's had them. */
export const PullParams = Schema.Struct({
  page: Opened,
  tab: Schema.optionalKey(Schema.Literals(["guide", "timeline", "code"])),
  commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/))),
});
export type PullParams = typeof PullParams.Type;
