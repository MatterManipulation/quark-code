// The Code tab's reads and the review's acts, for the window and agents
// alike: a pull request's diff page by page, one file the host withheld,
// unchanged lines unfolded, the viewer's viewed marks and their ticks, a
// review, a reply in a thread and a thread's further comments, and what `@`
// and `#` complete. Each read is the lane's, at T3's paces: a diff a minute
// (ten for one commit), viewed marks every 15 s. Each write checks the host
// and the viewer as the PR tab's other acts do, and answers once the host
// took it, reading again after.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { Guard } from "../allowed.ts";
import { lineCut, linesCut, type Whitespace } from "../domain/diffs/shapes.ts";
import type { HostFailure } from "../domain/hosts/failures.ts";
import type { HostDiff } from "../domain/hosts/github.ts";
import type { Hosts } from "../domain/hosts/hosts.ts";
import type { PrActivity, PrDetail, PrVerdict } from "../domain/prs/detail.ts";
import { capabilitiesOf, type PrAct } from "../domain/prs/detail.ts";
import {
  anchorOf,
  headNamed,
  hunkOf,
  type PrDiffFile,
  type PrDiffPage,
  type PrFilesViewed,
  type PrPostedComment,
  type PrReviewComment,
  type PrReviewPosted,
  type PrViewedPress,
} from "../domain/prs/diff.ts";
import {
  githubOnly,
  PrHeadMoved,
  type PrHostCannot,
  type PrNotAllowed,
  PrReviewCut,
} from "../domain/prs/failures.ts";
import {
  MERGED_GAP,
  type Part,
  type PrLane,
  READ_GAP,
  samePart,
  shownName,
} from "../domain/prs/lane.ts";
import { type GitHubPrRef, type PrRef, prKey, type ReadHead } from "../domain/prs/model.ts";
import { withoutWhitespace } from "../domain/prs/patch.ts";
import { failureAt } from "../failure.ts";
import {
  PrCommentNotFound,
  PrFileNotInDiff,
  PrLineNotInDiff,
  PrReviewEmpty,
  PrVerdictNotAllowed,
} from "./service.ts";
import type { ViewedMarkStore } from "./viewed-marks.ts";
import { viewedOf } from "./viewed-marks.ts";

/** A commit's diff never changes: T3's `COMMIT_DIFF_CACHE_TTL`. */
export const COMMIT_DIFF_GAP = MERGED_GAP;
/** Viewed marks: T3's `FILES_VIEWED_CACHE_TTL`. */
export const VIEWED_GAP = Duration.seconds(15);
/** Files a page of the window's diff holds at most. */
export const PAGE_FILES = 100;
/** Characters of lines a page carries at most, past its first file: a whole
 * 8 MB diff reaches the window in pieces, as it scrolls near. */
export const PAGE_CHARACTERS = 1_000_000;
/** Pages of GitHub's file list read to find one file: 3,000 files. */
const FIND_PAGES = 30;

/** Where a page of the window's diff starts: the host's page (0 for its
 * first read), and the file in it. */
export const cursorOf = (cursor: string | null): { page: number | null; offset: number } => {
  const match = cursor === null ? null : /^(\d+):(\d+)$/.exec(cursor);
  if (match === null) return { page: null, offset: 0 };
  const page = Number(match[1]);
  return { page: page === 0 ? null : page, offset: Number(match[2]) };
};

const charactersOf = (file: PrDiffFile) =>
  file.lines.kind === "text"
    ? file.lines.hunks.reduce(
        (sum, hunk) => sum + hunk.lines.reduce((count, line) => count + line.text.length + 1, 0),
        0,
      )
    : 0;

/** A file with its whitespace changes hidden: its lines and counts as `git diff -w` has them. */
export const hiddenWhitespace = (file: PrDiffFile): PrDiffFile => {
  if (file.lines.kind !== "text" || file.withheld || file.lines.hunks.length === 0) return file;
  const hunks = withoutWhitespace(file.lines.hunks);
  if (hunks.length === 0)
    return { ...file, additions: 0, deletions: 0, lines: { kind: "whitespace" } };
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks)
    for (const line of hunk.lines) {
      if (line.kind === "add") additions += 1;
      else if (line.kind === "del") deletions += 1;
    }
  return { ...file, additions, deletions, lines: { kind: "text", hunks } };
};

/** One page of the window's diff, cut from a read of the host's. */
export const pageOf = (
  diff: HostDiff,
  hostPage: number | null,
  offset: number,
  whitespace: Whitespace,
): PrDiffPage => {
  const files: PrDiffFile[] = [];
  let characters = 0;
  let at = offset;
  while (at < diff.files.length && files.length < PAGE_FILES) {
    const file = diff.files[at] as PrDiffFile;
    const size = charactersOf(file);
    if (files.length > 0 && characters + size > PAGE_CHARACTERS) break;
    const shown = whitespace === "hidden" ? hiddenWhitespace(file) : file;
    files.push({ ...shown, lines: linesCut(shown.lines) });
    characters += size;
    at += 1;
  }
  return {
    files,
    next:
      at < diff.files.length
        ? `${hostPage ?? 0}:${at}`
        : diff.next === null
          ? null
          : `${diff.next}:0`,
    withheldPart: files.some((file) => file.withheld || file.kind === "binary"),
    withheldReadable: diff.withheldReadable,
  };
};

/** Whether `line` on `side` is a line of a file's hunks: where a comment can go. */
export const onDiff = (file: PrDiffFile, line: number, side: "left" | "right"): boolean =>
  hunkOf(file.lines, line, side) !== null;

/** The lane's key for a read of the host's diff: the head the tab shows, so
 * a push reads a new one. */
const diffKey = (ref: PrRef, head: string, commit: string | null, page: number | null) =>
  `${prKey(ref)}|${head}|${commit ?? ""}|${page ?? ""}`;

/** A part as the window has it. */
const shownPart = <A, B>(part: Part<A> | undefined, map: (value: A) => B) => ({
  value: part?.held == null ? null : map(part.held.value),
  readAt: part?.held?.readAt ?? null,
  failure: part?.failure == null ? null : failureAt(part.failure.failure, part.failure.at),
});

export interface CodeDeps {
  readonly hosts: typeof Hosts.Service;
  readonly prLane: typeof PrLane.Service;
  readonly marks: ViewedMarkStore;
  readonly runScope: Scope.Scope;
  readonly detailOf: (ref: PrRef, asked?: "paced" | "now") => Effect.Effect<PrDetail, HostFailure>;
  readonly activityOf: (
    ref: PrRef,
    asked: "paced" | "now",
  ) => Effect.Effect<PrActivity, HostFailure>;
  readonly support: (ref: PrRef, act: PrAct) => Effect.Effect<void, PrHostCannot>;
  readonly checked: (
    ref: PrRef,
    act: PrAct,
    may: (detail: PrDetail) => boolean,
  ) => Effect.Effect<{ readonly detail: PrDetail }, HostFailure | PrHostCannot | PrNotAllowed>;
  readonly reread: (
    ref: PrRef,
    parts: readonly ("detail" | "activity" | "breakdown")[],
    status?: boolean,
  ) => Effect.Effect<void>;
}

export const codeActs = (deps: CodeDeps) => {
  const { hosts, prLane, marks, runScope } = deps;

  /** One read of the host's diff, kept for its pace. */
  const hostDiff = (
    ref: PrRef,
    head: string,
    commit: string | null,
    page: number | null,
    asked: "paced" | "now" = "paced",
  ) =>
    prLane
      .kept(
        "diff",
        diffKey(ref, head, commit, page),
        ref.repo.host,
        hosts.diff(ref, { commit, page }),
        asked,
        () => (commit === null ? READ_GAP : COMMIT_DIFF_GAP),
      )
      .pipe(Effect.map(({ value }) => value));

  /** A changed file by its path, page after page of the host's diff until found. */
  const fileInDiff = Effect.fn("PullRequests.fileInDiff")(function* (
    ref: PrRef,
    head: string,
    commit: string | null,
    path: string,
  ) {
    let page: number | null = null;
    for (let read = 0; read < FIND_PAGES; read += 1) {
      const diff: HostDiff = yield* hostDiff(ref, head, commit, page);
      const file = diff.files.find((each) => each.path === path);
      if (file !== undefined) return { file, diff };
      if (diff.next === null) break;
      page = diff.next;
    }
    return yield* new PrFileNotInDiff({ path });
  });

  /** Every file of the diff at `head`, page after page: what a review's lines are checked against. */
  const allFiles = Effect.fn("PullRequests.allFiles")(function* (ref: PrRef, head: string) {
    const files: PrDiffFile[] = [];
    let page: number | null = null;
    for (let read = 0; read < FIND_PAGES; read += 1) {
      const diff: HostDiff = yield* hostDiff(ref, head, null, page);
      files.push(...diff.files);
      if (diff.next === null) break;
      page = diff.next;
    }
    return files;
  });

  /** The window's page of the diff while it shows it, held on the lane. */
  const diffShown = (input: {
    readonly ref: PrRef;
    readonly head: string;
    readonly commit: string | null;
    readonly cursor: string | null;
    readonly whitespace: Whitespace;
  }) => {
    const { page, offset } = cursorOf(input.cursor);
    const shown = {
      kind: "diff",
      key: diffKey(input.ref, input.head, input.commit, page),
      ref: input.ref,
      read: hosts.diff(input.ref, { commit: input.commit, page }),
      pace: () => (input.commit === null ? READ_GAP : COMMIT_DIFF_GAP),
    };
    const name = shownName(shown);
    return Stream.unwrap(
      Effect.as(
        prLane.showRead(shown),
        prLane.shownReads.pipe(
          Stream.map((all) => all.get(name)),
          Stream.filter((part) => part !== undefined),
          Stream.changesWith(samePart),
          Stream.map((part) =>
            shownPart(part as Part<HostDiff>, (diff) =>
              pageOf(diff, page, offset, input.whitespace),
            ),
          ),
        ),
      ),
    );
  };

  /** The viewer's viewed marks: the host's on GitHub, Code's on Bitbucket,
   * read against the revisions the head has now. */
  const viewedRead = (ref: PrRef): Effect.Effect<PrFilesViewed, HostFailure> =>
    ref.repo.host === "github.com"
      ? hosts.filesViewed(ref as GitHubPrRef)
      : Effect.gen(function* () {
          const viewer = yield* hosts.viewer(ref.repo.host);
          // A store that can't be read shows no marks: the read is the host's lane's.
          const kept = yield* marks.read(ref, viewer.id).pipe(Effect.orElseSucceed(() => []));
          if (kept.length === 0) return { files: [], truncated: false };
          const revisions = yield* deps.detailOf(ref).pipe(
            Effect.flatMap((detail) => hostDiff(ref, detail.head, null, null)),
            Effect.map(
              (diff) =>
                new Map<string, string | null>(
                  diff.files.map((file) => [file.path, file.revision]),
                ),
            ),
            // Without what the head has of them, each mark reads viewed, as T3's.
            Effect.orElseSucceed(() => null),
          );
          return viewedOf(kept, revisions);
        });

  const viewedShown = (ref: PrRef) => {
    const shown = {
      kind: "viewed",
      key: prKey(ref),
      ref,
      read: viewedRead(ref),
      pace: () => VIEWED_GAP,
    };
    const name = shownName(shown);
    return Stream.unwrap(
      Effect.as(
        prLane.showRead(shown),
        prLane.shownReads.pipe(
          Stream.map((all) => all.get(name)),
          Stream.filter((part) => part !== undefined),
          Stream.changesWith(samePart),
          Stream.map((part) => shownPart(part as Part<PrFilesViewed>, (value) => value)),
        ),
      ),
    );
  };

  /** Ticks or unticks files: GitHub's own marks, or Code's with the revision
   * the tab or card showed (null for a deleted file), else the head's now.
   * Only the viewed marks are read again. */
  const markViewed = Effect.fn("PullRequests.markViewed")(function* (
    ref: PrRef,
    presses: readonly PrViewedPress[],
    guard: Guard,
  ) {
    yield* deps.support(ref, "viewed");
    if (ref.repo.host === "github.com")
      yield* guard(hosts.setFilesViewed(ref as GitHubPrRef, presses));
    else {
      const viewer = yield* hosts.viewer(ref.repo.host);
      const unknown = presses.filter((press) => press.viewed && press.revision === undefined);
      const revisions =
        unknown.length === 0
          ? new Map<string, string | null>()
          : yield* deps.detailOf(ref, "now").pipe(
              Effect.flatMap((detail) => hostDiff(ref, detail.head, null, null)),
              Effect.map((diff) => new Map(diff.files.map((file) => [file.path, file.revision]))),
            );
      yield* guard(
        marks.press(
          ref,
          viewer.id,
          presses.map((press) => ({
            ...press,
            revision:
              press.revision === undefined ? (revisions.get(press.path) ?? null) : press.revision,
          })),
        ),
      );
    }
    yield* prLane.written(ref, ["viewed"]);
    yield* prLane.refreshShown(ref, "viewed").pipe(Effect.forkIn(runScope));
  });

  /** One file GitHub withheld, read alone. */
  const diffFile = Effect.fn("PullRequests.diffFile")(function* (
    ref: PrRef,
    head: string,
    commit: string | null,
    path: string,
  ) {
    const gh = yield* githubOnly(ref, "line-comment");
    const { file } = yield* fileInDiff(ref, head, commit, path);
    if (!file.withheld) return file;
    return (yield* prLane.kept(
      "diff-file",
      `${diffKey(ref, head, commit, null)}|${path}`,
      ref.repo.host,
      hosts.diffFile(gh, commit, path),
      "paced",
      () => (commit === null ? READ_GAP : COMMIT_DIFF_GAP),
    )).value;
  });

  /** A changed file's lines `from` to `to` as the head (or the commit) has
   * them: only a file of the diff is read, never another of the repository. */
  const unfold = Effect.fn("PullRequests.unfold")(function* (input: {
    readonly ref: PrRef;
    readonly head: string;
    readonly commit: string | null;
    readonly path: string;
    readonly from: number;
    readonly to: number;
  }) {
    const { file } = yield* fileInDiff(input.ref, input.head, input.commit, input.path);
    const revision = input.commit ?? input.head;
    const text = (yield* prLane.kept(
      "file",
      `${prKey(input.ref)}|${revision}|${file.path}`,
      input.ref.repo.host,
      hosts.fileText(input.ref, revision, file.path),
      "paced",
      () => COMMIT_DIFF_GAP,
    )).value;
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines.slice(input.from - 1, Math.max(input.from - 1, input.to)).map(lineCut);
  });

  /** Refused unless the host takes `verdict` and the viewer may give it, as
   * the host says now: before a card asks the person for a yes to it. */
  const mayGive = Effect.fn("PullRequests.mayGive")(function* (ref: PrRef, verdict: PrVerdict) {
    const { detail } = yield* deps.checked(ref, "review", () => true);
    if (
      !detail.capabilities.review.verdicts.includes(verdict) ||
      !detail.viewer.permissions.verdicts.includes(verdict)
    )
      return yield* new PrVerdictNotAllowed({ verdict });
  });

  /** A review on the head the person read: a verdict they may give, words or
   * a line comment unless it approves, and line comments only where the host
   * takes them (a range only on GitHub). */
  const review = Effect.fn("PullRequests.review")(function* (
    input: {
      readonly ref: PrRef;
      readonly head: string;
      readonly verdict: PrVerdict;
      readonly body: string;
      readonly comments: readonly PrReviewComment[];
    },
    guard: Guard,
    /** The head its card's act read, compared and checked it may review at
     * just before: no reads of its own then. */
    checkedAt?: ReadHead,
  ) {
    if (input.verdict !== "approve" && input.body.trim() === "" && input.comments.length === 0)
      return yield* new PrReviewEmpty();
    if (input.comments.length > 0) {
      yield* deps.support(input.ref, "line-comment");
      if (input.comments.some((comment) => comment.start !== undefined))
        yield* deps.support(input.ref, "range-comment");
    }
    if (checkedAt === undefined) {
      const { detail } = yield* deps.checked(
        input.ref,
        "review",
        (detail) => detail.viewer.permissions.comment || input.comments.length === 0,
      );
      if (
        !detail.capabilities.review.verdicts.includes(input.verdict) ||
        !detail.viewer.permissions.verdicts.includes(input.verdict)
      )
        return yield* new PrVerdictNotAllowed({ verdict: input.verdict });
    }
    // The head reviewed is the head now, as the host says: GitHub binds the
    // review to it, and Bitbucket asks again before each of its requests.
    const head = checkedAt ?? headNamed((yield* deps.detailOf(input.ref, "now")).head, input.head);
    if (head === null) return yield* new PrHeadMoved();
    const posted = yield* guard(
      hosts.submitReview(input.ref, {
        verdict: input.verdict,
        body: input.body,
        comments: input.comments,
        head,
      }),
    ).pipe(
      // Bitbucket's review is several requests, each at the head: a push
      // between them stops it, and the answer says what was posted.
      Effect.mapError((failure) =>
        failure._tag === "HOST_REFUSED" && failure.status === 409
          ? new PrReviewCut({ posted: failure.said })
          : failure,
      ),
      Effect.onError(() => deps.reread(input.ref, ["detail", "activity"], true)),
    );
    yield* deps.reread(input.ref, ["detail", "activity"], true);
    return posted;
  });

  /** A posted review's line comments by id: as Bitbucket answered them, or
   * read from GitHub after the review was taken, outside its write. That read
   * names no lines (diff positions instead), and lists them in the order sent,
   * so each takes its line from what was sent. None when the read fails: the
   * review stands posted. */
  const postedComments = (
    ref: PrRef,
    posted: PrReviewPosted,
    sent: readonly PrReviewComment[],
  ): Effect.Effect<readonly PrPostedComment[] | null> =>
    posted.reviewNumber === undefined || ref.repo.host !== "github.com"
      ? Effect.succeed(posted.comments)
      : prLane
          .kept(
            "review-comments",
            `${prKey(ref)}|${posted.reviewNumber}`,
            ref.repo.host,
            hosts.reviewComments(ref as GitHubPrRef, posted.reviewNumber),
            "now",
            () => READ_GAP,
          )
          .pipe(
            Effect.map(({ value }) =>
              value.map((each, index) => {
                const one = sent[index];
                return {
                  id: each.id,
                  path: each.path,
                  line: each.line ?? (one?.path === each.path ? anchorOf(one.position).line : null),
                };
              }),
            ),
            Effect.orElseSucceed(() => null),
          );

  /** Each line comment checked against the diff at `head`: on a line of a hunk, on its side, a range in one hunk. */
  const onLines = Effect.fn("PullRequests.onLines")(function* (
    ref: PrRef,
    head: string,
    comments: readonly PrReviewComment[],
  ) {
    if (comments.length === 0) return;
    const files = yield* allFiles(ref, head);
    for (const comment of comments) {
      const file = files.find((each) => each.path === comment.path);
      const hunks = [comment.position, ...(comment.start === undefined ? [] : [comment.start])].map(
        (position) => {
          const { line, side } = anchorOf(position);
          return { line, hunk: file === undefined ? null : hunkOf(file.lines, line, side) };
        },
      );
      const off = hunks.find((each) => each.hunk === null);
      if (off !== undefined)
        return yield* new PrLineNotInDiff({ path: comment.path, line: off.line });
      // A range from one hunk into another names lines the host can't hold together.
      if (hunks.length === 2 && hunks[0]?.hunk !== hunks[1]?.hunk)
        return yield* new PrLineNotInDiff({ path: comment.path, line: hunks[1]?.line ?? 0 });
    }
  });

  /** The thread `id` names on the pull request: in the activity as held, else as read now. */
  const threadOf = Effect.fn("PullRequests.threadOf")(function* (ref: PrRef, id: string) {
    const held = (yield* deps.activityOf(ref, "paced")).threads.find((each) => each.id === id);
    if (held !== undefined) return held;
    const now = (yield* deps.activityOf(ref, "now")).threads.find((each) => each.id === id);
    if (now === undefined) return yield* new PrCommentNotFound();
    return now;
  });

  const reply = Effect.fn("PullRequests.reply")(function* (
    input: { readonly ref: PrRef; readonly threadId: string; readonly body: string },
    guard: Guard,
  ) {
    yield* deps.checked(input.ref, "reply", (detail) => detail.viewer.permissions.comment);
    yield* threadOf(input.ref, input.threadId);
    const id = yield* guard(hosts.replyToThread(input.ref, input.threadId, input.body));
    yield* deps.reread(input.ref, ["activity"]);
    return id;
  });

  const threadComments = Effect.fn("PullRequests.threadComments")(function* (
    ref: PrRef,
    threadId: string,
    cursor: string,
  ) {
    const gh = yield* githubOnly(ref, "reply");
    yield* threadOf(ref, threadId);
    return (yield* prLane.kept(
      "thread-comments",
      `${prKey(ref)}|${threadId}|${cursor}`,
      ref.repo.host,
      hosts.threadComments(gh, threadId, cursor),
      "paced",
      () => READ_GAP,
    )).value;
  });

  /** Who `@` completes, or what `#` does, kept for its minute by what was typed. */
  const completions = <A>(
    kind: "mentions" | "references",
    ref: PrRef,
    search: string | null,
    read: (ref: GitHubPrRef, search: string | null) => Effect.Effect<readonly A[], HostFailure>,
  ) =>
    Effect.gen(function* () {
      const gh = yield* githubOnly(ref, "comment");
      const capabilities = capabilitiesOf(ref.repo.host);
      if (
        kind === "mentions"
          ? capabilities.mentions !== true
          : (capabilities.referenceSigils?.length ?? 0) === 0
      )
        return [] as readonly A[];
      return (yield* prLane.kept(
        kind,
        `${ref.repo.host}/${ref.repo.owner}/${ref.repo.name}|${search ?? ""}`.toLowerCase(),
        ref.repo.host,
        read(gh, search),
        "paced",
        () => READ_GAP,
      )).value;
    });

  return {
    hostDiff,
    allFiles,
    diffShown,
    viewedShown,
    viewedRead,
    markViewed,
    diffFile,
    unfold,
    review,
    postedComments,
    onLines,
    mayGive,
    reply,
    threadOf,
    threadComments,
    mentions: (ref: PrRef, search: string | null) =>
      completions("mentions", ref, search, hosts.mentions),
    references: (ref: PrRef, search: string | null) =>
      completions("references", ref, search, hosts.references),
  };
};

/** Bytes of patches one agent's answer carries at most: Matter's answer is 64 KB. */
export const AGENT_PATCH_BYTES = 48_000;

/** A file's hunks as an agent reads them: each hunk's place, then each line
 * with its old and new numbers, its sign and its text, so a comment's line
 * is read off it, not counted. */
export const patchText = (file: PrDiffFile): string => {
  if (file.lines.kind !== "text") return "";
  const rows: string[] = [];
  for (const hunk of file.lines.hunks) {
    const olds = hunk.lines.filter((line) => line.old !== null);
    const news = hunk.lines.filter((line) => line.new !== null);
    rows.push(`@@ -${olds[0]?.old ?? 0},${olds.length} +${news[0]?.new ?? 0},${news.length} @@`);
    for (const line of hunk.lines)
      rows.push(
        `${line.old ?? ""}\t${line.new ?? ""}\t${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`,
      );
  }
  return rows.join("\n");
};

/** A page of files for an agent, from `offset` of a read of the host's
 * diff, within `AGENT_PATCH_BYTES`: a file too large alone is cut, saying so. */
export const agentPage = (
  diff: HostDiff,
  hostPage: number | null,
  offset: number,
  viewed: ReadonlyMap<string, PrFilesViewed["files"][number]["state"]> | null,
) => {
  const files: {
    path: string;
    from: string | null;
    status: string;
    additions: number;
    deletions: number;
    patch: string;
    cut?: true;
    viewed: boolean | null;
    changed?: true;
  }[] = [];
  let bytes = 0;
  let at = offset;
  while (at < diff.files.length) {
    const file = diff.files[at] as PrDiffFile;
    let patch = patchText(file);
    const size = Buffer.byteLength(patch) + Buffer.byteLength(file.path) + 200;
    if (files.length > 0 && bytes + size > AGENT_PATCH_BYTES) break;
    const room = AGENT_PATCH_BYTES - bytes - Buffer.byteLength(file.path) - 200;
    const cut = file.withheld || file.kind !== "text" || Buffer.byteLength(patch) > room;
    if (Buffer.byteLength(patch) > room)
      patch = `${Buffer.from(patch)
        .subarray(0, Math.max(0, room))
        .toString("utf8")
        .replace(/[^\n]*$/, "")}… cut here: read the rest on the pull request's page.`;
    const mark = viewed?.get(file.path);
    files.push({
      path: file.path,
      from: file.from,
      status: file.kind === "text" ? file.status : `${file.status}, ${file.kind}`,
      additions: file.additions,
      deletions: file.deletions,
      patch,
      ...(cut ? { cut: true as const } : {}),
      viewed: viewed === null ? null : mark === "viewed",
      ...(mark === "dismissed" ? { changed: true as const } : {}),
    });
    bytes += Buffer.byteLength(patch) + Buffer.byteLength(file.path) + 200;
    at += 1;
  }
  return {
    files,
    next:
      at < diff.files.length
        ? `${hostPage ?? 0}:${at}`
        : diff.next === null
          ? null
          : `${diff.next}:0`,
  };
};
