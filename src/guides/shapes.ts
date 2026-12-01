// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/contracts/src/pullRequestReviewGuide.ts (the guide, its stops and its run) and packages/provider-core/src/server/textGenerationPrompts.ts (`buildReviewGuidePrompt`'s output schema, which the writer submits).
//
// A pull request's review guide as Code keeps it, the writer's submission it
// is made from, and a run's state. The submission is T3's output schema with
// Code's bounds on every string and list (schemas at every boundary are
// bounded); the kept stops are what `normalize.ts` leaves of it. The window
// and the declared service import this file: no Node here.
import { AgentEngine } from "@matter/sdk";
import * as Schema from "effect/Schema";

const text = (max: number) => Schema.String.check(Schema.isMaxCodePoints(max));
const list = <S extends Schema.Top>(item: S, max: number) =>
  Schema.Array(item).check(Schema.isMaxLength(max));
const Path = text(4096);

export const AttentionKind = Schema.Literals([
  "tradeoff",
  "contract",
  "product",
  "risk",
  "accessibility",
]);

/** T3's output schema, bounded: what `submit_pull_request_guide` takes. */
export const SubmittedStop = Schema.Struct({
  title: text(300),
  summary: text(4000),
  attention: Schema.NullOr(Schema.Struct({ kind: AttentionKind, note: text(2000) })),
  excerpts: list(
    Schema.Struct({
      path: Path,
      side: Schema.Literals(["new", "old"]),
      start: Schema.Int,
      end: Schema.Int,
      caption: text(300),
    }),
    50,
  ),
  files: list(Schema.Struct({ path: Path, note: text(500) }), 5000),
  notes: list(
    Schema.Struct({ path: Path, line: Schema.Int, title: text(300), body: text(4000) }),
    50,
  ),
  questions: list(text(500), 10),
});
export type SubmittedStop = typeof SubmittedStop.Type;
export const Submission = Schema.Struct({ stops: list(SubmittedStop, 50) });
export type Submission = typeof Submission.Type;

/** A stop as the normaliser leaves it: a file's note goes when it is blank. */
export const GuideStop = Schema.Struct({
  ...SubmittedStop.fields,
  files: list(Schema.Struct({ path: Path, note: Schema.optionalKey(text(500)) }), 20_000),
});
export type GuideStop = typeof GuideStop.Type;
export type GuideExcerpt = GuideStop["excerpts"][number];

/** A pull request's guide, against the head it was written at. */
export const Guide = Schema.Struct({
  /** The head the host reported when the run started: stale once it differs. */
  headSha: Schema.String,
  generatedAt: Schema.String,
  /** What the writer ran on, as Matter named it when it submitted. */
  writer: Schema.Struct({
    engine: Schema.NullOr(AgentEngine),
    model: Schema.NullOr(Schema.String),
  }),
  /** One more than submitted at most: "Other files". */
  stops: list(GuideStop, 51),
});
export type Guide = typeof Guide.Type;

/** A run, while it writes and once it failed; none once it wrote a guide. */
export const GuideRun = Schema.Union([
  Schema.TaggedStruct("Running", { headSha: Schema.String, startedAt: Schema.String }),
  Schema.TaggedStruct("Failed", {
    headSha: Schema.String,
    failedAt: Schema.String,
    detail: Schema.String,
  }),
]);
export type GuideRun = typeof GuideRun.Type;

/** What the Guide tab and `read_pull_request_guide` read: the kept guide,
 * the run, and the head the pull request has now (none while unread). */
export const GuideRead = Schema.Struct({
  guide: Schema.NullOr(Guide),
  run: Schema.NullOr(GuideRun),
  currentHeadSha: Schema.NullOr(Schema.String),
});
export type GuideRead = typeof GuideRead.Type;

/** T3's `stale`: the head moved after the guide was written. */
export const isStale = ({ guide, currentHeadSha }: GuideRead): boolean =>
  guide !== null && currentHeadSha !== null && guide.headSha !== currentHeadSha;

/** The person's settings for guides: the engine and model the writer runs
 * on (none: the person's default engine, its default model) and their
 * instructions, one for every repository. */
export const GuideSettings = Schema.Struct({
  writer: Schema.NullOr(
    Schema.Struct({ engine: AgentEngine, model: Schema.optionalKey(text(512)) }),
  ),
  instructions: text(20_000),
});
export type GuideSettings = typeof GuideSettings.Type;
export const NO_GUIDE_SETTINGS: GuideSettings = { writer: null, instructions: "" };
