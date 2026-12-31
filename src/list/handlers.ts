// The thread list's service, served: settle and unsettle through `Settling`,
// and delete, asked of the person with what goes as Git says it is now and
// carried out bound to exactly that.
import { rm } from "node:fs/promises";
import { Agents, Call, callLine, implement, type Palette, Quark } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { type Guard, whenAllowed } from "../allowed.ts";
import { Drawers } from "../around/drawers.ts";
import { Servers } from "../around/servers.ts";
import type { Checkpoints } from "../domain/checkpoints/checkpoints.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import type { Comparison, DiffFile, Hunk } from "../domain/diffs/shapes.ts";
import { Git } from "../domain/git/git.ts";
import type { Worktree } from "../domain/thread.ts";
import { GitInputInvalid } from "../domain/thread.ts";
import { type WorktreeFacts, Worktrees } from "../domain/worktrees/worktrees.ts";
import { readStanding } from "../git/standing.ts";
import { pathsNamed } from "../paths-named.ts";
import { PullRequests } from "../prs/prs.ts";
import { Repositories } from "../repositories/repositories.ts";
import { reviewThread } from "../review/caller.ts";
import { forgetPoints, Points, type Present, pointsKept } from "../review/points.ts";
import { reviewReads } from "../review/reading.ts";
import { atRest } from "../review/restoring.ts";
import type { Section } from "../review/service.ts";
import type { RepositoryId, ThreadId } from "../stored/ids.ts";
import { Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Thread } from "../stored/threads.ts";
import { AgentWaitsOnPerson } from "../threads/activity-errors.ts";
import { Acts, type Reviewed } from "../threads/acts.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { readConversation, waitForThread, waitingForOf } from "../threads/conversation.ts";
import { Copies } from "../threads/copies.ts";
import { nameAgain, threadWords } from "../threads/naming.ts";
import { ProjectScripts } from "../threads/project-scripts.ts";
import {
  FirstMessageWaiting,
  ThreadNotFound,
  targetChoices,
  WorktreeNotRestored,
} from "../threads/service.ts";
import { Setups } from "../threads/setups.ts";
import { Starts } from "../threads/starts.ts";
import { boundedText, endOf } from "../threads/text.ts";
import { type PlaceWhere, Threads } from "../threads/threads.ts";
import { attachThreads, threadForDescription, toolThread } from "../threads/tool-thread.ts";
import { looseWords, count as plural } from "../threads/worktree-words.ts";
import { cursorOf, digestOf, fitting, linesFitting, startOf } from "./pages.ts";
import { publishThreads } from "./palette.ts";
import { checkedChoices, runOn, runsOnLine } from "./runs-on.ts";
import { Search } from "./search.ts";
import {
  DIFF_PAGE_BYTES,
  LIST_PAGE_BYTES,
  OwnThreadQuestion,
  ThreadNotDeleted,
  ThreadSettled,
  ThreadsNotDeleted,
  threadListService,
} from "./service.ts";
import { Settling } from "./settling.ts";
import { canSnooze, placeShown, type Status, statusOf } from "./status.ts";
import { toldOf } from "./told.ts";
import { Turns } from "./turns.ts";

/** What a worktree holds, as the person reads it before deleting it. */
export const changesWords = ({
  changed,
  untracked,
  loose,
}: Pick<WorktreeFacts, "changed" | "untracked" | "loose">) =>
  changed + untracked + loose === 0
    ? "Nothing uncommitted"
    : [
        changed > 0 ? `${changed} changed` : "",
        untracked > 0 ? `${untracked} untracked` : "",
        loose > 0 ? looseWords(loose) : "",
      ]
        .filter(Boolean)
        .join(", ");

/** Files a card's row names before it says how many more. */
const NAMED = 4;

/** The card's row for what goes besides the worktrees: the rest of the
 * thread's folder, each file by its path there, a worktree made again by
 * hand under its repository's name. */
const restRows = ({ worktrees, rest }: Reviewed) => {
  if (rest === null || rest.files.length === 0) return [];
  const titles = new Map(worktrees.map(({ membership, title }) => [membership.id, title]));
  const named = rest.files.map(({ path }) => {
    const [first, ...more] = path.split("/");
    const title = first === undefined ? undefined : titles.get(first as never);
    return title === undefined ? path : [title, ...more].join("/");
  });
  return [{ label: "Its folder", value: pathsNamed(named, NAMED), warn: true as const }];
};

/** Subagents' worktrees a card names, those with something to lose first,
 * before it says how many more: a card takes fifty rows. */
const COPIES_NAMED = 20;

/** What its subagents' own worktrees hold, and their folders beside them, a
 * line each: those with something to lose first, then how many more. */
const copyLosses = ({ copies, copyRests }: Reviewed) => {
  const lines = [
    ...copies.flatMap(({ row, title, looked }) =>
      looked === null
        ? []
        : [
            {
              name: row.name,
              at: `${title}, ${looked.facts.branch ?? "no branch"}`,
              loses: changesWords(looked.facts),
              warn: looked.facts.settling === "keeps",
            },
          ],
    ),
    ...copyRests.flatMap(({ name, files }) =>
      files.length === 0
        ? []
        : [
            {
              name,
              at: "Its folder",
              loses: pathsNamed(
                files.map(({ path }) => path),
                NAMED,
              ),
              warn: true,
            },
          ],
    ),
  ].sort((x, y) => Number(y.warn) - Number(x.warn));
  const more = lines.slice(COPIES_NAMED);
  return {
    named: lines.slice(0, COPIES_NAMED),
    more:
      more.length === 0
        ? null
        : { words: `${more.length} more`, warn: more.some(({ warn }) => warn) },
  };
};

/** The card's rows for them. */
const copyRows = (shown: Reviewed) => {
  const { named, more } = copyLosses(shown);
  return [
    ...named.map(({ name, at, loses, warn }) => ({
      label: `Subagent · ${name}`,
      value: `${at}: ${loses}`,
      ...(warn ? { warn: true as const } : {}),
    })),
    ...(more === null
      ? []
      : [
          {
            label: "Subagents",
            value: more.words,
            ...(more.warn ? { warn: true as const } : {}),
          },
        ]),
  ];
};

/** What goes of one thread, as a card of several says it on its row: each
 * repository's worktree and what is uncommitted there, else the files of
 * its folder. */
const lossesOf = (shown: Reviewed) => {
  const { worktrees, rest } = shown;
  const its = copyLosses(shown);
  const files = rest === null || rest.files.length === 0 ? [] : [plural(rest.files.length, "file")];
  const made = [
    ...worktrees.flatMap(({ title, looked }) =>
      looked === null ? [] : [`${title}: ${changesWords(looked.facts)}`],
    ),
    ...its.named.map(({ name, loses }) => `Subagent · ${name}: ${loses}`),
    ...(its.more === null ? [] : [`Subagents: ${its.more.words}`]),
  ];
  return made.length === 0 && files.length === 0
    ? worktrees.length === 0
      ? "No repository, an empty folder"
      : worktrees.map(({ title }) => title).join(", ")
    : [...made, ...files.map((each) => `${each} in its folder`)].join("; ");
};

/** Something not pushed goes with it: uncommitted work, or files. */
const keeps = ({ worktrees, rest, copies, copyRests }: Reviewed) =>
  [...worktrees, ...copies].some(({ looked }) => looked?.facts.settling === "keeps") ||
  (rest !== null && rest.files.length > 0) ||
  copyRests.some(({ files }) => files.length > 0);

/** A file changed in at most this many lines comes with its diff in the list. */
const SMALL_LINES = 80;
/** Threads a list page holds: Matter carries ten gluons an answer, and each
 * thread goes with its own, which an agent names it to the person by. */
const THREADS_A_PAGE = 10;
/** Threads a page reads at once, each with its worktrees' Git state. */
const THREADS_AT_ONCE = 4;
/** How much of the end of a thread's last message the list carries, in code points. */
const LAST_SAID = 240;

/** What a worktree has that isn't on origin, in a few words; none when all of it is. */
const notPushedWords = ({ standing }: Effect.Success<ReturnType<typeof readStanding>>) => {
  switch (standing._tag) {
    case "changes":
      return `${plural(standing.files, "file")} not committed${standing.unpushed === null ? "" : ", and commits not pushed"}`;
    case "unpushed":
      return `${plural(standing.commits, "commit")} not pushed`;
    case "diverged":
      return "diverged from origin";
    default:
      return null;
  }
};

export const threadListHandlers = Effect.gen(function* () {
  const threads = yield* Threads;
  const quark = yield* Quark;
  const git = yield* Git;
  const agents = yield* ThreadAgents;
  const worktrees = yield* Worktrees;
  const scripts = yield* ProjectScripts;
  const acts = yield* Acts;
  const copies = yield* Copies;
  const setups = yield* Setups;
  /** An agent's message to a thread whose worktrees were removed: each is
   * made again, which needs change-threads, and the message waits for the
   * checkouts; one that couldn't be made refuses it with why. */
  const restoredFirst = Effect.fn("restoredFirst")(function* (thread: Thread) {
    const removed = thread.repositories.filter((each) => each.worktree._tag === "removed");
    if (removed.length === 0) return;
    yield* whenAllowed(
      quark,
      "change-threads",
      true,
    )(Effect.forEach(removed, (each) => setups.start(thread.id, each), { discard: true }));
    const ids = new Set(removed.map((each) => each.id));
    const ended = yield* Stream.zipLatest(threads.state.changes, setups.state.changes).pipe(
      Stream.map(([all, running]) =>
        (all.find((each) => each.id === thread.id)?.repositories ?? [])
          .filter((each) => ids.has(each.id))
          .filter((each) => running[each.id] === undefined || each.worktree._tag !== "removed"),
      ),
      Stream.filter((done) => done.length === ids.size),
      Stream.runHead,
    );
    for (const each of Option.getOrElse(ended, () => []))
      if (each.worktree._tag === "removed" && each.setup?._tag === "failed")
        return yield* new WorktreeNotRestored({ failure: each.setup.failure });
  });
  const repositories = yield* Repositories;
  const paths = yield* Paths;
  const review = yield* Effect.context<Paths | Checkpoints>();
  const settling = yield* Settling;
  const turns = yield* Turns;
  const points = yield* Points;
  const diffs = yield* Diffs;
  const search = yield* Search;
  const starts = yield* Starts;
  const matterAgents = yield* Agents;
  const servers = yield* Servers;
  const pullRequests = yield* PullRequests;
  const reads = yield* reviewReads;

  yield* quark.background(
    publishThreads.pipe(Effect.provide(yield* Effect.context<Threads | Repositories | Palette>())),
  );

  const drawers = yield* Drawers;
  // At rest when asked and again when it goes: a turn writes where Delete
  // has looked, and keeps writing, so it is stopped first, by the person.
  const resting = (thread: Thread) =>
    atRest(thread).pipe(Effect.provideService(ThreadAgents, agents));
  /** Deletes a thread as its card showed it: its agents, each worktree still
   * as shown, its checkpoints, its folder, and last its row: until that
   * goes the thread is listed, and a second delete starts from what is
   * left. An agent's delete reads its allowed action (`guard`) as the last
   * thing before the first step. */
  const deleteNow = Effect.fn(function* (shown: Reviewed, guard: Guard) {
    const { thread } = shown;
    // A turn may have started while the card was open.
    yield* resting(thread);
    // Stopped first, so nothing writes in what goes next. The act starts
    // here: an agent's grant is read last, once its agent is open.
    yield* agents.use(thread, (agent) => guard(agent.delete()));
    // The agents it had before an Edit from here go too: the row's
    // cascade clears only Code's record of them.
    for (const agentKey of yield* threads.earlierAgents(thread.id))
      yield* agents.use({ ...thread, agentKey }, (agent) => agent.delete());
    for (const { membership, looked } of shown.worktrees) {
      yield* scripts.stop(membership.id);
      if (looked !== null)
        yield* worktrees.deleteNow(
          looked.worktree,
          looked.facts.revision,
          threads.worktreeRemoved(membership.id),
        );
    }
    // Its subagents' own go as the card showed them too: their agents went with it.
    for (const { row, looked } of shown.copies)
      if (looked !== null)
        yield* worktrees.deleteNow(looked.worktree, looked.facts.revision, copies.removed(row.id));
    // After the agent is gone, while the memberships still say where (`forgetPoints`).
    yield* forgetPoints(thread).pipe(Effect.provide(review));
    for (const folder of [
      ...shown.copyRests.map(({ copy }) => paths.copy(copy)),
      paths.thread(thread.id),
    ])
      yield* Effect.tryPromise({
        try: () => rm(folder, { recursive: true, force: true }),
        catch: (cause) => new ThreadNotDeleted({ left: folder, cause }),
      });
    yield* threads.remove(thread.id);
  });
  const deleteThread = Effect.fn(function* (threadId: ThreadId, guard: Guard) {
    const thread = yield* threads.find(threadId);
    // Terminal keeps the drawer's terminal: Code lets go of it, and says so.
    const terminal = (yield* drawers.state.get)[thread.id]?.hasTerminal === true;
    return yield* acts.confirmed(
      thread,
      "folder",
      (shown) =>
        Effect.gen(function* () {
          yield* resting(shown.thread);
          const points = yield* pointsKept(shown.thread).pipe(Effect.provide(review));
          return {
            plan: null,
            card: {
              title: `Delete ${thread.title}?`,
              summary:
                thread.repositories.length === 0
                  ? "Its conversation and its folder go, with everything in the folder."
                  : "Its conversation, checkpoints and worktrees go, uncommitted work included. Its branches stay in Code's clones, and what you pushed stays where you pushed it.",
              rows: [
                ...shown.worktrees.flatMap(({ title, looked }) =>
                  looked === null
                    ? []
                    : [
                        {
                          label: title,
                          // The branch as Git says it now: what is deleted is what is shown.
                          value: `${looked.facts.branch ?? "No branch"}: ${changesWords(looked.facts)}`,
                          ...(looked.facts.settling === "keeps" ? { warn: true as const } : {}),
                        },
                      ],
                ),
                ...restRows(shown),
                ...copyRows(shown),
                ...(points === 0
                  ? []
                  : [{ label: "Checkpoints", value: plural(points, "checkpoint") }]),
                ...(terminal ? [{ label: "Terminal", value: "Stays open in Terminal" }] : []),
              ],
              confirmLabel: "Delete",
              danger: true as const,
            },
          };
        }),
      (shown) => deleteNow(shown, guard),
    );
  });

  /** Several threads on one card, a row each with what goes, then each
   * deleted in turn if it is still as shown: one that can't be is named in
   * `ThreadsNotDeleted` with why, and the rest are deleted. */
  const deleteThreads = Effect.fn(function* (ids: readonly ThreadId[], guard: Guard) {
    const each = yield* Effect.forEach(ids, (id) => threads.find(id));
    for (const thread of each) yield* resting(thread);
    const terminals = yield* drawers.state.get;
    const outcomes = yield* acts.confirmedEach(
      each,
      "folder",
      (shown) =>
        Effect.gen(function* () {
          for (const one of shown) yield* resting(one.thread);
          return {
            plan: null,
            card: {
              title: `Delete ${plural(shown.length, "thread")}?`,
              summary:
                "Their conversations, checkpoints, worktrees and folders go, uncommitted work included. Their branches stay in Code's clones, and what you pushed stays where you pushed it.",
              rows: [
                ...shown.map((one) => ({
                  label: one.thread.title,
                  value: lossesOf(one),
                  ...(keeps(one) ? { warn: true as const } : {}),
                })),
                ...(shown.some((one) => terminals[one.thread.id]?.hasTerminal === true)
                  ? [{ label: "Terminals", value: "Stay open in Terminal" }]
                  : []),
              ],
              confirmLabel: "Delete",
              danger: true as const,
            },
          };
        }),
      (shown) => deleteNow(shown, guard),
    );
    const left = outcomes.flatMap((outcome, at) => {
      const thread = each[at];
      if (Result.isSuccess(outcome) || thread === undefined) return [];
      const failure = outcome.failure as { code?: string; message?: string };
      return [
        {
          threadId: thread.id,
          title: thread.title,
          code: failure.code ?? "FAILED",
          reason: failure.message ?? "It failed.",
        },
      ];
    });
    if (left.length > 0) return yield* new ThreadsNotDeleted({ left });
  });
  /** The engine a thread's agent is on: as this run opened it, else as Matter keeps it. */
  const engineOf = (thread: Thread) =>
    Effect.gen(function* () {
      const live = (yield* agents.state.get)[thread.agentKey];
      if (live?._tag === "open") return live.engine;
      return (yield* matterAgents.list).find((each) => each.key === thread.agentKey)?.engine;
    });
  const removeThreads = (ids: readonly ThreadId[], guard: Guard) => {
    const [only] = ids;
    return ids.length === 1 && only !== undefined
      ? removeThread(only, guard)
      : ids.reduce(
          (work, id) => settling.pausing(id, work),
          deleteThreads(ids, guard) as ReturnType<typeof deleteThreads>,
        );
  };

  /** Where a thread stands now, as its row says it. */
  const standing = (thread: Thread) =>
    Effect.map(Effect.all([agents.state.get, turns.state.get]), ([live, turned]) =>
      statusOf(thread, live[thread.agentKey], turned[thread.agentKey]),
    );

  /** What each worktree of a listed thread that is there has that isn't on origin, by its
   * repository where there are several. One Git can't read says so: left out,
   * it would read as having nothing. */
  const notPushedOf = (thread: Thread, known: readonly Repository[]) =>
    Effect.gen(function* () {
      const there = yield* points.present(thread);
      const words = yield* Effect.forEach(there, ({ worktree }) => {
        const repository = known.find((row) => row.id === worktree.repositoryId);
        return readStanding(worktree, repository?.source._tag !== "remote").pipe(
          Effect.map(notPushedWords),
          Effect.provideService(Git, git),
          Effect.catch(({ message }) => Effect.succeed(`unknown: ${message}`)),
          Effect.map((each) =>
            each === null || there.length === 1 ? each : `${repository?.title}: ${each}`,
          ),
        );
      });
      return words.filter((each) => each !== null);
    });

  /** The titles of what a thread asks the person. Its agent is read only while
   * it asks; one that can't be leaves the thread listed, its status saying it asks. */
  const asksOf = (thread: Thread, status: Status | null) =>
    status?.kind === "input" || status?.kind === "approval"
      ? agents
          .use(thread, (agent) => Stream.runHead(agent.changes))
          .pipe(
            Effect.map((head) =>
              Option.isNone(head) ? [] : head.value.value.state.waiting.map(({ title }) => title),
            ),
            Effect.orElseSucceed(() => []),
          )
      : Effect.succeed([]);

  /** A thread as an agent's list reads it: a snoozed one that woke is back
   * in the list, as its row is. What it has none of is left out. */
  const listed = Effect.fn("listed")(function* (thread: Thread, known: readonly Repository[]) {
    const status = yield* standing(thread);
    const [now, prs, waitingFor, notPushed, said] = yield* Effect.all([
      Clock.currentTimeMillis,
      pullRequests.state.get,
      asksOf(thread, status),
      notPushedOf(thread, known),
      // Only once its turn ended: until then the newest kept is from the turn before.
      status === null || status.kind === "completed" ? search.lastSaid(thread) : Effect.undefined,
    ]);
    const unmerged = thread.repositories.flatMap(({ id }) =>
      prs[id]?.mergedAt === null ? [prs[id].ref.number] : [],
    );
    return {
      id: thread.id,
      title: thread.title,
      place: placeShown(thread, status, now)._tag,
      status: status?.kind ?? null,
      repositories: thread.repositories.flatMap(
        (each) => known.find((row) => row.id === each.repositoryId)?.title ?? [],
      ),
      ...(status?.kind === "failed" ? { problem: status.why } : {}),
      ...(waitingFor.length === 0 ? {} : { waitingFor }),
      ...(notPushed.length === 0 ? {} : { notPushed }),
      ...(unmerged.length === 0 ? {} : { unmergedPullRequests: unmerged }),
      ...(said === undefined ? {} : { lastSaid: endOf(said, LAST_SAID) }),
    };
  });

  /** A file's hunks as unified lines, `@@` before each and a sign before each
   * line, with where each hunk begins. */
  const unified = (hunks: readonly Hunk[]) => {
    const lines: string[] = [];
    const starts: number[] = [];
    for (const hunk of hunks) {
      const first = hunk.lines.find((line) => line.old !== null || line.new !== null);
      starts.push(lines.length);
      lines.push(`@@ -${first?.old ?? 0} +${first?.new ?? 0} @@ ${hunk.id}`);
      for (const line of hunk.lines)
        lines.push(`${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`);
    }
    return { lines, starts };
  };
  /** Why a repository has no files to list in a comparison, in a sentence. */
  const whyNone = (shown: Section["shown"] | undefined) => {
    switch (shown?._tag) {
      case "failed":
        return shown.failure.reason;
      case "planned":
        return "Its worktree is still being made.";
      case "removed":
        return "Its worktree was removed.";
      case "absent":
        return "It joined the thread after that point.";
      case "unchanged":
        return "Nothing changed in it.";
      default:
        return "This comparison has nothing of it.";
    }
  };

  /** A file with nothing to show line by line, said in one line. */
  const said = (text: string) => ({ lines: [text], starts: [] as number[] });

  const noLines = (kind: string) => `It is ${kind}: no lines to show.`;

  /** One file's changes in the whole thread, as unified lines, or why none. */
  const fileDiffOf = (worktree: Worktree, comparison: Comparison, path: string) =>
    Effect.gen(function* () {
      const files = yield* diffs.all(worktree, comparison, "shown");
      const file = files.find((each) => each.path === path);
      if (file === undefined) return { ...said("Nothing changed in it."), file: null };
      const drawn = yield* diffs.file(worktree, comparison, file, "shown");
      return {
        ...(drawn.kind === "text" ? unified(drawn.hunks) : said(noLines(drawn.kind))),
        file,
      };
    }).pipe(Effect.catch((failure) => Effect.succeed({ ...said(failure.message), file: null })));

  /** Files as the list gives them, each small one with its diff while `room`
   * lasts; null: left out, to read by its path. */
  const withDiffs = (
    worktree: Worktree,
    comparison: Comparison,
    files: readonly DiffFile[],
    room: number,
  ) =>
    diffs
      .hunks(
        worktree,
        comparison,
        files.filter(
          (file) => file.kind === "text" && file.additions + file.deletions <= SMALL_LINES,
        ),
      )
      .pipe(
        // The files still list; one read by its path says what is wrong.
        Effect.catch(() => Effect.succeed<ReadonlyMap<string, readonly Hunk[]>>(new Map())),
        Effect.map((read) => {
          let left = room;
          return files.map((file) => {
            if (file.kind !== "text") return { ...file, diff: noLines(file.kind) };
            const hunks = read.get(file.path);
            const diff = hunks === undefined ? null : unified(hunks).lines.join("\n");
            const size = Buffer.byteLength(JSON.stringify(diff));
            if (size > left) return { ...file, diff: null };
            left -= size;
            return { ...file, diff };
          });
        }),
      );

  /** Each repository's changed files, or with `only` that one's from just after `after`. */
  const filesOf = (
    thread: Thread,
    present: readonly Present[],
    known: readonly Repository[],
    sections: readonly Section[],
    only?: { readonly repositoryId: RepositoryId; readonly after: string | undefined },
  ) => {
    const read = thread.repositories.filter(
      (each) => only === undefined || each.repositoryId === only.repositoryId,
    );
    const repositoriesRead = Math.max(1, read.length);
    return Effect.forEach(read, (membership) =>
      Effect.gen(function* () {
        const title =
          known.find((each) => each.id === membership.repositoryId)?.title ??
          membership.repositoryId;
        const there = present.find((each) => each.membership.id === membership.id);
        const none = (why: string) => ({
          repositoryId: membership.repositoryId,
          repository: title,
          files: null,
          comparison: null,
          why,
          more: 0,
        });
        if (there === undefined)
          return none(
            membership.worktree._tag === "planned"
              ? "Its worktree is still being made."
              : "Its worktree isn't there.",
          );
        const shown = sections.find((section) => section.membershipId === membership.id)?.shown;
        if (shown?._tag !== "compared") return none(whyNone(shown));
        const comparison = shown.comparison;
        return yield* diffs.all(there.worktree, comparison, "shown").pipe(
          Effect.flatMap((files) => {
            const after = only?.after;
            const found = after === undefined ? 0 : files.findIndex((row) => row.path > after);
            const start = found < 0 ? files.length : found;
            // The list's room and its diffs', shared by the repositories read at once.
            const end = fitting(files, start, Math.floor(LIST_PAGE_BYTES / repositoriesRead));
            const room = Math.floor(DIFF_PAGE_BYTES / repositoriesRead);
            return Effect.map(
              withDiffs(there.worktree, comparison, files.slice(start, end), room),
              (page) => ({
                repositoryId: membership.repositoryId,
                repository: title,
                files: page,
                comparison,
                why: null,
                more: files.length - end,
              }),
            );
          }),
          Effect.catch((failure) => Effect.succeed(none(failure.message))),
        );
      }),
    );
  };

  /** What a thread changed, as an agent reads it. */
  const diffOf = Effect.fn(function* (
    threadId: ThreadId | undefined,
    compare: (typeof threadListService.readThreadDiff.input.Type)["compare"],
    repositoryId: RepositoryId | undefined,
    path: string | undefined,
    after: string | undefined,
    from: string | undefined,
  ) {
    const thread = yield* reviewThread(threadId).pipe(Effect.provideService(Threads, threads));
    if (
      repositoryId !== undefined &&
      !thread.repositories.some((m) => m.repositoryId === repositoryId)
    )
      return yield* new GitInputInvalid();
    if (thread.repositories.length === 0)
      return { _tag: "noGit" as const, folder: paths.thread(thread.id) };
    const [present, known] = yield* Effect.all([points.present(thread), repositories.all]);
    const input = { threadId: thread.id };
    const sections =
      compare?._tag === "turn"
        ? yield* reads.turn({ ...input, point: compare.point })
        : compare?._tag === "sinceReview"
          ? (yield* reads.sinceReview(input)).sections
          : compare?._tag === "commit"
            ? [
                yield* reads.commit({
                  ...input,
                  membershipId: compare.membershipId,
                  sha: compare.sha,
                }),
              ]
            : yield* reads.thread(input);
    if (repositoryId === undefined || path === undefined)
      return {
        _tag: "files" as const,
        repositories: yield* filesOf(
          thread,
          present,
          known,
          sections,
          repositoryId === undefined ? undefined : { repositoryId, after },
        ),
      };
    const there = present.find((each) => each.worktree.repositoryId === repositoryId);
    const selected = thread.repositories.find((m) => m.repositoryId === repositoryId);
    const shown = sections.find((s) => s.membershipId === selected?.id)?.shown;
    const comparison = shown?._tag === "compared" ? shown.comparison : null;
    const { lines, starts, file } =
      there === undefined || comparison === null
        ? { ...said(whyNone(shown)), file: null }
        : yield* fileDiffOf(there.worktree, comparison, path);
    const of = digestOf(lines);
    const start = yield* startOf(from, of, lines.length);
    const end = linesFitting(lines, starts, start, DIFF_PAGE_BYTES);
    return {
      _tag: "file" as const,
      comparison,
      file,
      path,
      diff: lines.slice(start, end).join("\n"),
      hunks: starts.length,
      next: end < lines.length ? cursorOf(end, of) : null,
    };
  });

  /** Puts the thread where it is asked: its first write is the act, and
   * an agent's (`guard`) reads the grant just before it. */
  const placeThread = Effect.fn(function* (
    threadId: ThreadId,
    to: "pinned" | "active" | "settled",
    where: PlaceWhere,
    guard: Guard,
  ) {
    if (to === "settled") return yield* guard(settling.settle(threadId));
    if ((yield* threads.find(threadId)).place._tag === "settled")
      yield* guard(settling.unsettle(threadId));
    if ((yield* guard(threads.placeAt(threadId, to, where))) === "gone")
      return yield* new ThreadNotFound();
  });
  /** A rename by either door: it ends the thread's pending automatic name
   * whatever the words (`Starts.named`), then keeps the title, which its
   * agent takes in Matter as the name every card and stamp says. */
  const renameThread = Effect.fn(function* (threadId: ThreadId, title: string, guard: Guard) {
    const thread = yield* threads.find(threadId);
    // Both steps are the rename: an agent's, refused, leaves the name to come.
    yield* guard(
      Effect.andThen(starts.named(threadId), threads.retitle(threadId, thread.title, title)),
    );
    yield* agents.open(yield* threads.find(threadId));
  });
  const removeThread = (threadId: ThreadId, guard: Guard) =>
    settling.pausing(threadId, deleteThread(threadId, guard));

  return implement(
    threadListService,
    {
      readThreadDiff: ({ threadId, compare, repositoryId, path, after, from }) =>
        diffOf(threadId, compare, repositoryId, path, after, from),
      waitForThread: Effect.fn(function* ({ threadId }) {
        const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        const answer = yield* waitForThread(thread).pipe(
          Effect.provideService(ThreadAgents, agents),
          Effect.provideService(Threads, threads),
        );
        yield* attachThreads(threads, [thread.id]);
        return answer;
      }),
      readThreadConversation: Effect.fn(function* ({ threadId, before }) {
        const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        const answer = yield* agents.use(thread, (agent) => readConversation(agent, before));
        yield* attachThreads(threads, [thread.id]);
        return answer;
      }),
      answerThreadQuestion: Effect.fn(function* ({ threadId, question, answers }) {
        const thread = yield* threads.find(threadId);
        const call = yield* Call;
        // A helper's calls carry its caller's stamp, so this refuses it too.
        if (call.ownAgent === thread.agentKey) return yield* new OwnThreadQuestion();
        // Matter stamps who answered from the call; the grant is read last,
        // once the agent is open.
        yield* agents.use(thread, (agent) =>
          whenAllowed(
            quark,
            "message-threads",
            true,
          )(agent.answerQuestion(question, answers).pipe(Effect.provideService(Call, call))),
        );
        yield* attachThreads(threads, [thread.id]);
      }),
      sendToThread: Effect.fn(function* ({ threadId, text, files }) {
        const chosen = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        threadId = chosen.id;
        // Its removed worktrees are made again before the message, as a turn
        // would (`threads/returns.ts`): making them changes the thread.
        yield* restoredFirst(chosen);
        // The writer goes to Matter as it stamped the call, and Matter names it
        // to the person and the thread's agent: Code's text is the words alone,
        // and each file goes by its path, for that agent to read itself.
        const { agent: from } = yield* Call;
        // To the thread as it is once its lane is held, after any act that
        // holds it. A settled one takes it as from the person's box: it stays
        // where it is, and its agent works there.
        const place = yield* agents.send(threadId, (thread, agent) =>
          Effect.gen(function* () {
            // The first message goes first: one still waiting for its
            // worktree would reach the agent after this one.
            if (thread.held !== null && thread.held.failure === null)
              return yield* new FirstMessageWaiting();
            return yield* agent.open((open) =>
              Effect.gen(function* () {
                yield* whenAllowed(
                  quark,
                  "message-threads",
                  true,
                )(open.tell(toldOf(text, files, from)));
                // Where it is now, as the answer says it.
                return (yield* threads.find(threadId)).place._tag;
              }),
            );
          }),
        );
        yield* attachThreads(threads, [threadId]);
        return { place };
      }),
      search: ({ query }) => search.find(query),
      findThreads: Effect.fn(function* ({ query, cursor }) {
        const all = yield* search.find(query);
        const of = digestOf(all.map((row) => `${row.threadId}:${row.matched}:${row.said ?? ""}`));
        const start = yield* startOf(cursor, of, all.length);
        const end = Math.min(
          all.length,
          start + Math.min(10, fitting(all, start, LIST_PAGE_BYTES) - start),
        );
        const found = all.slice(start, end);
        yield* attachThreads(
          threads,
          found.map(({ threadId }) => threadId),
        );
        return { found, next: end < all.length ? cursorOf(end, of) : null, more: all.length - end };
      }),
      stopThread: Effect.fn(function* ({ threadId }) {
        const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        yield* agents.use(thread, (agent) =>
          whenAllowed(quark, "message-threads", true)(agent.stop()),
        );
        yield* attachThreads(threads, [thread.id]);
      }),
      runThreadOn: Effect.fn(function* ({ threadId, engine, choices }) {
        const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        // Looked at again just before the change: every agent needs it.
        const guard = whenAllowed(quark, "change-threads", true);
        const live = (yield* agents.state.get)[thread.agentKey];
        const now = {
          engine: yield* engineOf(thread),
          running: live?._tag === "open" && live.running,
        };
        const result = yield* agents.use(thread, (agent) =>
          now.engine === undefined
            ? Effect.die(new Error("A thread's agent has no engine"))
            : runOn(
                matterAgents,
                agent,
                { engine: now.engine, running: now.running },
                { engine, choices },
                guard,
              ),
        );
        yield* attachThreads(threads, [thread.id]);
        return result;
      }),
      thread: ({ threadId }) => threads.find(threadId),
      listThreads: Effect.fn(function* ({ settled, cursor }) {
        const [all, known] = yield* Effect.all([threads.all, repositories.all]);
        const settledAt = (thread: Thread) =>
          thread.place._tag === "settled" ? thread.place.at : 0;
        const chosen =
          settled === true
            ? all
                .filter((thread) => thread.place._tag === "settled")
                .toSorted((a, b) => settledAt(b) - settledAt(a))
            : all.filter((thread) => thread.place._tag !== "settled");
        // What a page is cut from: which list, and its threads in order.
        const of = digestOf([
          settled === true ? "settled" : "open",
          ...chosen.map((each) => each.id),
        ]);
        const start = yield* startOf(cursor, of, chosen.length);
        const read = yield* Effect.forEach(
          chosen.slice(start, start + THREADS_A_PAGE),
          (thread) => listed(thread, known),
          { concurrency: THREADS_AT_ONCE },
        );
        const rows = read.slice(0, fitting(read, 0, LIST_PAGE_BYTES));
        const end = start + rows.length;
        yield* attachThreads(
          threads,
          rows.map(({ id }) => id),
        );
        return {
          threads: rows,
          ...(cursor === undefined
            ? { repositories: known.map(({ id, title }) => ({ id, title })) }
            : {}),
          next: end < chosen.length ? cursorOf(end, of) : null,
          more: chosen.length - end,
        };
      }),
      readThread: Effect.fn(function* ({ threadId }) {
        const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        const now = yield* Clock.currentTimeMillis;
        yield* attachThreads(threads, [thread.id]);
        const [known, status, running, journal, devServers, prs, scriptRuns] = yield* Effect.all([
          repositories.all,
          standing(thread),
          setups.state.get,
          agents.use(thread, (agent) =>
            Stream.runHead(agent.changes).pipe(Effect.map((head) => Option.getOrThrow(head).value)),
          ),
          servers.read(thread.id),
          pullRequests.state.get,
          scripts.state.get,
        ]);
        return {
          waitingFor: waitingForOf(journal.state.waiting),
          needed: journal.state.needed ?? null,
          devServers,
          pullRequests: thread.repositories.flatMap(({ id }) =>
            prs[id] === undefined ? [] : [{ membershipId: id, ...prs[id] }],
          ),
          title: thread.title,
          place: placeShown(thread, status, now)._tag,
          status: status?.kind ?? null,
          problem: status?.kind === "failed" ? status.why : null,
          folder: paths.thread(thread.id),
          firstMessage:
            thread.held === null
              ? null
              : {
                  id: thread.held.message.id,
                  ...boundedText(thread.held.message.text, 8 * 1024),
                  failure: thread.held.failure?.reason ?? null,
                },
          worktrees: thread.repositories.map(
            ({ id, folder, repositoryId, worktree, setup, start }) => {
              const current = running[id];
              const script = scriptRuns[id];
              const textBudget = Math.floor((16 * 1024) / Math.max(1, thread.repositories.length));
              const output = boundedText(
                current !== undefined
                  ? current.output.join("")
                  : setup?._tag === "failed"
                    ? setup.output
                    : "",
                textBudget,
                "end",
              );
              return {
                membershipId: id,
                repositoryId,
                ...(script === undefined
                  ? {}
                  : {
                      scriptRun: {
                        ...script,
                        output: boundedText(script.output, textBudget, "end").text,
                      },
                    }),
                port: worktree._tag === "present" ? worktree.port : null,
                setupCommand:
                  current === undefined && setup?._tag === "done" ? setup.command : null,
                setupStep: current?.step ?? (setup?._tag === "failed" ? setup.step : null),
                setupOutput: output.text,
                setupOutputTruncated: output.truncated,
                setupNotes: current?.notes ?? setup?.notes ?? [],
                repository: known.find((row) => row.id === repositoryId)?.title ?? repositoryId,
                branch: worktree._tag === "planned" ? null : worktree.branch,
                start,
                path: worktree._tag === "present" ? paths.worktree(thread.id, folder) : null,
                setup:
                  running[id] !== undefined
                    ? ("running" as const)
                    : setup === null
                      ? ("none" as const)
                      : setup._tag,
                setupFailure:
                  running[id] === undefined && setup?._tag === "failed"
                    ? setup.failure.reason
                    : null,
              };
            },
          ),
        };
      }),
      startThread: Effect.fn(function* (asked) {
        // Check the whole batch before making its first folder or agent.
        for (const target of asked.targets ?? [])
          yield* checkedChoices(matterAgents, target.engine, targetChoices(target));
        const started = yield* starts.start(asked);
        yield* attachThreads(
          threads,
          started.flatMap((row) => (row._tag === "started" ? [row.threadId] : [])),
        );
        return started;
      }),
      turns: turns.state,
      seen: Effect.fn(function* ({ threadId }) {
        yield* turns.seen((yield* threads.find(threadId)).agentKey);
      }),
      markUnread: Effect.fn(function* ({ threadIds }) {
        for (const threadId of threadIds)
          yield* turns.unread((yield* threads.find(threadId)).agentKey);
      }),
      place: ({ threadId, to, position }) =>
        placeThread(threadId, to, { position }, whenAllowed(quark, "change-threads", false)),
      moveThread: Effect.fn(function* ({ threadId, to }) {
        const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        const guard = whenAllowed(quark, "change-threads", true);
        if (to._tag === "snoozed") {
          // As the window: no snooze while the agent waits on the person.
          if (!canSnooze(yield* standing(thread))) return yield* new AgentWaitsOnPerson();
          if (thread.place._tag === "settled")
            yield* placeThread(thread.id, "active", { before: null }, guard);
          const moved = yield* guard(threads.move(thread.id, to));
          if (moved === "gone") return yield* new ThreadNotFound();
          if (moved === "settled") return yield* new ThreadSettled();
        } else
          yield* placeThread(
            thread.id,
            to._tag,
            { before: to._tag === "settled" ? null : (to.before ?? null) },
            guard,
          );
        yield* attachThreads(threads, [thread.id]);
      }),
      deleteThread: Effect.fn(function* ({ threadId, threadIds }) {
        const ids = threadIds ?? [
          (yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads))).id,
        ];
        // A deleted item cannot be attached: successful deletion answers only Done.
        yield* removeThreads(ids, whenAllowed(quark, "change-threads", true));
      }),
      rename: ({ threadId, title }) =>
        renameThread(threadId, title, whenAllowed(quark, "change-threads", false)),
      renameThread: Effect.fn(function* ({ threadId, title }) {
        const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
        yield* renameThread(thread.id, title, whenAllowed(quark, "change-threads", true));
        yield* attachThreads(threads, [thread.id]);
      }),
      nameAgain: Effect.fn(function* ({ threadId }) {
        const thread = yield* threads.find(threadId);
        const journal = yield* agents.use(thread, (agent) => Stream.runHead(agent.changes));
        const entries = journal._tag === "Some" ? journal.value.value.entries : [];
        return yield* nameAgain(threadWords(thread.held?.message.text ?? thread.title, entries));
      }),
      move: Effect.fn(function* ({ threadId, to }) {
        if (to._tag === "snoozed" && !canSnooze(yield* standing(yield* threads.find(threadId))))
          return yield* new AgentWaitsOnPerson();
        const moved = yield* threads.move(threadId, to);
        if (moved === "gone") return yield* new ThreadNotFound();
        if (moved === "settled") return yield* new ThreadSettled();
      }),
      settle: ({ threadId }) => settling.settle(threadId),
      unsettle: ({ threadId }) => settling.unsettle(threadId),
      // Nothing is removed by a settle while the person decides.
      delete: ({ threadIds }) =>
        removeThreads(threadIds, whenAllowed(quark, "change-threads", false)),
    },
    {
      describe: {
        sendToThread: ({ threadId, text }, { ownAgent }) =>
          Effect.map(threadForDescription(threads, threadId, ownAgent), (thread) =>
            thread === undefined ? undefined : callLine`Message ${thread.title}: ${text}`,
          ),
        answerThreadQuestion: ({ threadId }, { ownAgent }) =>
          Effect.map(threadForDescription(threads, threadId, ownAgent), (thread) =>
            thread === undefined ? undefined : callLine`Answer the question in ${thread.title}`,
          ),
        startThread: ({ repositoryId, targets }) =>
          repositoryId === null
            ? Effect.succeed(undefined)
            : repositories.find(repositoryId).pipe(
                Effect.map(({ title }) => {
                  const count =
                    targets && targets.length > 1 ? `${targets.length} threads` : "a thread";
                  return callLine`Start ${count} in ${title}`;
                }),
                Effect.catchTag("REPOSITORY_NOT_FOUND", () => Effect.succeed(undefined)),
              ),
        runThreadOn: ({ threadId, engine, choices }, { ownAgent }) =>
          Effect.gen(function* () {
            const thread = yield* threadForDescription(threads, threadId, ownAgent);
            if (thread === undefined) return undefined;
            return yield* runsOnLine(matterAgents, thread.title, yield* engineOf(thread), {
              engine,
              choices,
            });
          }),
        stopThread: ({ threadId }, { ownAgent }) =>
          Effect.map(threadForDescription(threads, threadId, ownAgent), (thread) =>
            thread === undefined ? undefined : callLine`Stop the turn in ${thread.title}`,
          ),
        moveThread: ({ threadId, to }, { ownAgent }) =>
          Effect.gen(function* () {
            const thread = yield* threadForDescription(threads, threadId, ownAgent);
            if (thread === undefined) return undefined;
            if (to._tag === "settled") return callLine`Settle ${thread.title}`;
            if (to._tag === "snoozed") {
              const until = new Date(to.until);
              return Number.isNaN(until.getTime())
                ? undefined
                : callLine`Snooze ${thread.title} until ${until.toLocaleString()}`;
            }
            const before = yield* threadForDescription(threads, to.before, undefined);
            if (to.before !== undefined && before === undefined) return undefined;
            const place = `${to._tag === "pinned" ? "Pinned" : "Active"}${before === undefined ? "" : ` before ${before.title}`}`;
            return callLine`Move ${thread.title} to ${place}`;
          }),
        renameThread: ({ threadId, title }, { ownAgent }) =>
          Effect.map(threadForDescription(threads, threadId, ownAgent), (thread) =>
            thread === undefined ? undefined : callLine`Rename ${thread.title} to ${title}`,
          ),
      },
    },
  );
});
