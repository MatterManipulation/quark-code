// A membership's pull request, as its host made it: one a membership, for
// the branch it is from, and when its host said it merged. Written in the
// step that has the host's answer, and gone with the membership's row. The
// window imports this file: no Node here.
import * as Schema from "effect/Schema";
import { Host } from "../domain/hosts/repo.ts";
import { PrRef } from "../domain/prs/model.ts";
import { MembershipId } from "./ids.ts";
import { rowJson } from "./json.ts";

export const PRS_SQL = `
CREATE TABLE pull_requests (
  thread_repository_id TEXT PRIMARY KEY REFERENCES thread_repositories(id) ON DELETE CASCADE,
  host TEXT NOT NULL CHECK (host IN ('github.com', 'bitbucket.org')),
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  branch TEXT NOT NULL,
  -- When its host said it merged, in epoch milliseconds; NULL until then.
  merged_at INTEGER,
  summary TEXT
) STRICT;
-- Viewed marks Code keeps where the host keeps none (Bitbucket), each a
-- viewer's on one pull request's file, gone with its repository.
CREATE TABLE pr_viewed (
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  viewer TEXT NOT NULL,
  path TEXT NOT NULL,
  -- The file's revision when it was ticked; NULL where nothing named one.
  revision TEXT,
  PRIMARY KEY (repository_id, number, viewer, path)
) STRICT;
`;

const Summary = Schema.Struct({ title: Schema.String, base: Schema.String, head: Schema.String });
const readSummary = rowJson(Summary).decode;
export const KeptPr = Schema.Struct({
  ref: PrRef,
  branch: Schema.String,
  mergedAt: Schema.NullOr(Schema.Finite),
  summary: Schema.optionalKey(Summary),
});
export type KeptPr = typeof KeptPr.Type;

/** The pull request as a line names it: its number, then its title where Code keeps one. */
export const prTitled = (pr: KeptPr) =>
  `#${pr.ref.number}${pr.summary === undefined ? "" : ` ${pr.summary.title}`}`;

/** The membership's pull request while its worktree is on its branch: one
 * kept for another branch (an agent checked another out) shows and acts on
 * nothing, and the branch's own is looked for instead. */
export const onBranch = (
  kept: KeptPr | null | undefined,
  worktree: { readonly _tag: string; readonly branch?: string },
): KeptPr | null =>
  kept != null && worktree._tag !== "planned" && kept.branch === worktree.branch ? kept : null;

/** Every membership's pull request, as the windows read them. */
export const KeptPrs = Schema.Record(MembershipId, KeptPr);
export type KeptPrs = typeof KeptPrs.Type;

/** Its row, as SQLite gives it. */
export interface PrRow {
  readonly thread_repository_id: MembershipId;
  readonly host: string;
  readonly owner: string;
  readonly name: string;
  readonly number: number;
  readonly branch: string;
  readonly merged_at: number | null;
  readonly summary: string | null;
}

/** A row read back: its table's CHECKs hold it to a host Code knows. */
export const keptOf = (row: PrRow): KeptPr => {
  if (!Schema.is(Host)(row.host))
    throw new Error("A row of Code's records broke its table's CHECK");
  return {
    ref: { repo: { host: row.host, owner: row.owner, name: row.name }, number: row.number },
    branch: row.branch,
    mergedAt: row.merged_at,
    ...(row.summary === null
      ? {}
      : {
          summary: readSummary(row.summary),
        }),
  };
};
