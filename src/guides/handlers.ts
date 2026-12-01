// Serves `service.ts`: the window's guide and its Write guide, the person's
// settings for guides, and the agent's three tools, over `Guides`.
import { Call, implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { hostName, repoSlug } from "../domain/hosts/repo.ts";
import { prPage } from "../domain/prs/model.ts";
import { Guides } from "./guides.ts";
import { guidesService } from "./service.ts";
import { type GuideRead, type GuideStop, isStale } from "./shapes.ts";
import type { Located, Target } from "./target.ts";

/** What of an answer the stops may take, under Matter's 64 KB. */
const ANSWER_BYTES = 56 * 1024;
const answerText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const named = ({ ref }: Located) => ({
  host: hostName(ref.repo.host),
  repository: repoSlug(ref.repo),
  number: ref.number,
  page: prPage(ref),
});

/** The stops with each one's files cut to `files` at most, saying how many more. */
const stopsWith = (stops: readonly GuideStop[], files: number) =>
  stops.map((stop) => ({
    ...stop,
    files: stop.files.slice(0, files),
    moreFiles: Math.max(0, stop.files.length - files),
  }));

/** The stops whole, or their files cut until the answer fits. */
const fitted = (stops: readonly GuideStop[]) => {
  let files = Math.max(0, ...stops.map((stop) => stop.files.length));
  let answered = stopsWith(stops, files);
  while (files > 0 && Buffer.byteLength(answerText(answered)) > ANSWER_BYTES) {
    files = Math.floor(files / 2);
    answered = stopsWith(stops, files);
  }
  return answered;
};

/** The one act a guide's read leads to. */
const nextStepOf = (read: GuideRead): string | null => {
  if (read.run?._tag === "Running")
    return "Its run is writing; Code tells the person once it ends. Read again later rather than waiting on it.";
  if (read.run?._tag === "Failed") return "write_pull_request_guides tries again.";
  if (read.guide === null) return "write_pull_request_guides writes one.";
  if (isStale(read))
    return "Written before the latest push: write_pull_request_guides writes it again for the new head.";
  return null;
};

export const guidesHandlers = Effect.gen(function* () {
  const guides = yield* Guides;
  /** The agent of Code's that called directly, if one did. */
  const own = Effect.gen(function* () {
    const call = yield* Call;
    return call.caller.kind === "agent" ? call.ownAgent : undefined;
  });
  const locate = (target: Target) => Effect.flatMap(own, (agent) => guides.locate(target, agent));

  return implement(guidesService, {
    settings: guides.settings,
    setSettings: ({ settings }) => guides.settings.set(settings).pipe(Effect.orDie),
    guide: Effect.fn(function* ({ pr, seen }) {
      const located = yield* guides.inCode(pr);
      const state = yield* State.memory(guidesService.guide, null);
      const work = Stream.runForEach(guides.shown(located, seen), (read) => state.set(read));
      return { state, work };
    }),
    ask: Effect.fn(function* ({ threadId, pr, stop, question, suggested }) {
      return yield* guides.ask(threadId, yield* guides.inCode(pr), stop, question, suggested);
    }),
    write: Effect.fn(function* ({ pr }) {
      return yield* guides.write(yield* guides.inCode(pr));
    }),

    writePullRequestGuides: Effect.fn(function* ({ pullRequests }) {
      const targets: readonly Target[] = pullRequests ?? [{}];
      // A thread's own agent naming none: its thread's one pull request, or why not.
      if (pullRequests === undefined) yield* locate({});
      const outcomes = yield* Effect.forEach(
        targets,
        (target) =>
          locate(target).pipe(
            Effect.flatMap((located) =>
              guides.write(located).pipe(
                Effect.map((result) => ({
                  pullRequest: named(located),
                  outcome: result.started ? ("started" as const) : ("running" as const),
                  detail: null,
                })),
                Effect.catch((failure) =>
                  Effect.succeed({
                    pullRequest: named(located),
                    outcome: "failed" as const,
                    detail: failure.message,
                  }),
                ),
              ),
            ),
            Effect.catch((failure) =>
              Effect.succeed({
                pullRequest: null,
                outcome: "failed" as const,
                detail: failure.message,
              }),
            ),
          ),
        { concurrency: 4 },
      );
      return {
        guides: outcomes,
        nextStep:
          "Each run takes minutes; Code tells the person when one ends. read_pull_request_guide reads one then; end your turn rather than waiting.",
      };
    }),
    readPullRequestGuide: Effect.fn(function* (target) {
      const located = yield* locate(target);
      const read = yield* guides.read(located);
      return {
        pullRequest: named(located),
        guide:
          read.guide === null
            ? null
            : {
                headSha: read.guide.headSha,
                generatedAt: read.guide.generatedAt,
                writer: read.guide.writer,
                untrusted: { stops: fitted(read.guide.stops) },
              },
        run: read.run,
        currentHeadSha: read.currentHeadSha,
        stale: isStale(read),
        nextStep: nextStepOf(read),
      };
    }),
    submitPullRequestGuide: Effect.fn(function* (submission) {
      yield* guides.submit(yield* own, submission);
      return { nextStep: "Code keeps the guide. End your turn." };
    }),
  });
});
