// A thread's Git acts, written once for both doors: the window's service
// (`handlers.ts`) and the agent's (`tool-handlers.ts`). Each act resolves the
// worktree from the stored membership of the thread it is given; what differs
// by who calls is passed in: `own` when the caller is the thread's own agent,
// which may act on its worktree while its turn works (anyone else waits for
// that agent to rest). A commit or a push takes the membership's one turn
// (no setup or Delete now runs meanwhile), and the caller's leaving cancels it.
import { type Generate, Settings, State } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Guard } from "../allowed.ts";
import { capture, headOf } from "../domain/checkpoints/capture.ts";
import { Commits } from "../domain/commit/commit.ts";
import type { Shown } from "../domain/commit/failures.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import { Comparison, type DiffFile } from "../domain/diffs/shapes.ts";
import { GitOutputTooLarge } from "../domain/git/failures.ts";
import { Git } from "../domain/git/git.ts";
import { pathBatches } from "../domain/git/paths.ts";
import { Hosts, type MergeOptions } from "../domain/hosts/hosts.ts";
import { type HostRepo, hostRepoOf, repoSlug } from "../domain/hosts/repo.ts";
import { inLane, makeLanes } from "../domain/lanes.ts";
import {
  ACTION_STATES,
  capabilitiesOf,
  isPrAction,
  type PrAct,
  type PrAction,
  type PrStanding,
  type StandingRead,
  supportsPrAct,
  takes,
} from "../domain/prs/detail.ts";
import { headNamed } from "../domain/prs/diff.ts";
import { checkedMerge, PrHeadMoved, PrHostCannot, PrNotAllowed } from "../domain/prs/failures.ts";
import type { DetailPart } from "../domain/prs/lane.ts";
import { type Asked, PrLane, READ_GAP } from "../domain/prs/lane.ts";
import {
  type MergeMethod,
  type PrRef,
  type PrState,
  type PrStatus,
  prKey,
  type ReadHead,
} from "../domain/prs/model.ts";
import { prTemplate } from "../domain/prs/template.ts";
import { Pushes } from "../domain/push/push.ts";
import { RepoSync } from "../domain/sync/sync.ts";
import type { Worktree } from "../domain/thread.ts";
import type { Trust } from "../domain/trust.ts";
import { branchName } from "../domain/worktrees/branch.ts";
import { defaultBranch } from "../domain/worktrees/commands.ts";
import { startBranch, startRef } from "../domain/worktrees/start.ts";
import { PullRequests } from "../prs/prs.ts";
import { PrStatuses } from "../prs/statuses.ts";
import { Repositories } from "../repositories/repositories.ts";
import { hasRemote, Syncing } from "../repositories/syncing.ts";
import { Points } from "../review/points.ts";
import { atRest } from "../review/restoring.ts";
import { settings } from "../service.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { Paths } from "../stored/paths.ts";
import { type KeptPr, onBranch } from "../stored/prs.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { fallbackName } from "../threads/naming.ts";
import { MembershipNotFound } from "../threads/service.ts";
import { Setups } from "../threads/setups.ts";
import { Threads } from "../threads/threads.ts";
import { worktreeOf } from "../threads/worktree.ts";
import { draftCommit, draftPr } from "./drafts.ts";
import { mergeOrigin } from "./merge-origin.ts";
import {
  gitService,
  lastSaidOf,
  NoPr,
  NoWorktree,
  PrMethodNotAllowed,
  PrNotNow,
  PrNotOpen,
  PrNoWorkflowsWaiting,
  PrReplaced,
  ReadyOnHost,
  WorktreeBusy,
} from "./service.ts";
import { readStanding } from "./standing.ts";

/** What of a diff a draft is read from, at most; past it, the files alone. */
const DRAFT_DIFF_BYTES = 2 * 1024 * 1024;
/** The repository's recent commit subjects a draft follows the style of. */
const SUBJECTS = "12";

/** The host repository the repository was cloned from, if it is on one Code knows. */
export const hostRepo = (repository: Repository): HostRepo | null =>
  repository.source._tag === "remote" ? Option.getOrNull(hostRepoOf(repository.source.url)) : null;

/** A membership of a thread, as both doors name it. */
export interface At {
  readonly threadId: ThreadId;
  readonly membershipId: MembershipId;
}

export const gitActs = Effect.gen(function* () {
  const runScope = yield* Effect.scope;
  const threads = yield* Threads;
  const repositories = yield* Repositories;
  const paths = yield* Paths;
  const git = yield* Git;
  const commits = yield* Commits;
  const pushes = yield* Pushes;
  const sync = yield* RepoSync;
  const syncing = yield* Syncing;
  const diffs = yield* Diffs;
  const points = yield* Points;
  const setups = yield* Setups;
  const pulls = yield* PullRequests;
  const statuses = yield* PrStatuses;
  const prLane = yield* PrLane;
  const agents = yield* ThreadAgents;
  const hosts = yield* Hosts;
  const outside = yield* Effect.context<Generate | Settings>();
  const domain = yield* Effect.context<Git | Trust>();
  const stillWaiting = yield* State.memory(gitService.stillWaiting, []);
  const standingLanes = yield* makeLanes<MembershipId>();
  /** Whether a merge leaves agents' Co-Authored-By lines out, as the person set it. */
  const dropAgentCredits = Settings.get(settings.dropAgentCoAuthors).pipe(Effect.provide(outside));
  /** Whether a pull request is made a draft, as the person set it. */
  const draftByDefault = Effect.map(
    Settings.get(settings.prKind).pipe(Effect.provide(outside)),
    (kind) => kind === "draft",
  );

  /** The membership named, of the thread named, with its worktree there. */
  const at = Effect.fn("Git.at")(function* (input: At) {
    const { thread, membership } = yield* threads.membership(input.membershipId);
    if (thread.id !== input.threadId) return yield* new MembershipNotFound();
    const { worktree } = membership;
    if (worktree._tag !== "present") return yield* new NoWorktree();
    // A repository with a membership can't be deleted: its table refuses it.
    const repository = yield* repositories
      .find(membership.repositoryId)
      .pipe(Effect.catchTag("REPOSITORY_NOT_FOUND", (gone) => Effect.die(gone)));
    return {
      repository,
      branch: worktree.branch,
      worktree: worktreeOf(paths, thread, { ...membership, worktree }, repository),
    };
  });

  /** The branch the membership's worktree is on as Git has it now, a local
   * read (none while detached); where the worktree is gone, the one it was
   * last on. Nothing is written: where it stands is the reads' to keep. */
  const branchNow = (thread: Thread, membership: Membership) =>
    Effect.gen(function* () {
      const { worktree } = membership;
      if (worktree._tag === "planned") return { _tag: "planned" } as const;
      if (worktree._tag === "removed") return worktree;
      const repository = yield* repositories
        .find(membership.repositoryId)
        .pipe(Effect.catchTag("REPOSITORY_NOT_FOUND", (gone) => Effect.die(gone)));
      const { path, repositoryId } = worktreeOf(
        paths,
        thread,
        { ...membership, worktree },
        repository,
      );
      const { branch } = yield* headOf(path, repositoryId).pipe(Effect.provide(domain));
      return branch === null ? ({ _tag: "planned" } as const) : { _tag: "present", branch };
    });

  /** The membership named, of the thread named, and its kept pull request
   * with what its host last said of it. */
  const kept = Effect.fn("Git.kept")(function* (input: At) {
    const { thread, membership } = yield* threads.membership(input.membershipId);
    if (thread.id !== input.threadId) return yield* new MembershipNotFound();
    // Kept for another branch than the one Git has the worktree on now: none
    // for this one. (An agent may have switched since Code last read it.)
    const branch = yield* branchNow(thread, membership);
    const pr = onBranch(yield* pulls.of(input.membershipId), branch);
    if (pr === null) return yield* new NoPr();
    const live = (yield* statuses.state.get)[prKey(pr.ref)];
    return { thread, pr, status: live?.status ?? null, brief: live?.brief };
  });

  /** The same with its status read whole where a light read has been since. */
  const keptWhole = Effect.fn("Git.keptWhole")(function* (input: At) {
    const found = yield* kept(input);
    if (found.brief === undefined) return found;
    const read = yield* Effect.option(prLane.refresh(found.pr.ref, "paced"));
    return Option.isNone(read) ? found : { ...found, status: read.value };
  });

  /** Refuses while the thread's agent runs a turn (`AGENT_WORKING`), unless
   * the caller is that agent (`own`). */
  const resting = (threadId: ThreadId, own: boolean) =>
    own
      ? Effect.void
      : Effect.flatMap(threads.find(threadId), (thread) =>
          atRest(thread).pipe(Effect.provideService(ThreadAgents, agents)),
        );

  /** Runs `work` in the membership's one turn, telling the windows once Git
   * has been on it for ten seconds. */
  const inTurn = <Event extends { readonly kind: string }, E>(
    id: MembershipId,
    events: Stream.Stream<Event, E>,
  ) =>
    Effect.gen(function* () {
      const last = yield* Ref.make<Event | undefined>(undefined);
      const ran = yield* setups.alone(
        id,
        Stream.runForEach(events, (event) =>
          event.kind === "still waiting"
            ? stillWaiting.change((draft) => {
                if (!draft.includes(id)) draft.push(id);
              })
            : Ref.set(last, event),
        ).pipe(
          Effect.ensuring(
            stillWaiting.change((draft) => {
              const at = draft.indexOf(id);
              if (at !== -1) draft.splice(at, 1);
            }),
          ),
        ),
      );
      if (Option.isNone(ran)) return yield* new WorktreeBusy();
      const ended = yield* Ref.get(last);
      // The domain's stream ends with its outcome or fails.
      if (ended === undefined) return yield* Effect.die(new Error("Git ended with no outcome"));
      return ended;
    });

  /** Each file that differs between two commits or trees, in path order. */
  const changed = (worktree: Worktree, from: string, to: string) =>
    Effect.gen(function* () {
      const comparison = new Comparison({ repository: worktree.repositoryId, from, to });
      const files: DiffFile[] = [];
      let after: string | undefined;
      do {
        const page = yield* diffs.files(worktree, comparison, "shown", after);
        files.push(...page.files);
        after = page.next ?? undefined;
      } while (after !== undefined);
      return files;
    });

  /** The repository's recent commit subjects, for a draft in its style. */
  const subjects = (cwd: string, repository: string) =>
    git.read(["rev-list", "--no-commit-header", "--format=%s", "-n", SUBJECTS, "HEAD"], {
      cwd,
      repository,
    });

  const filesText = (files: readonly DiffFile[]) =>
    files
      .map(({ path, kind, additions, deletions }) =>
        kind === "text" ? `${path} +${additions} -${deletions}` : `${path} (${kind})`,
      )
      .join("\n");

  /** Where a membership's branch stands, read from Git, with the branch Git
   * has its worktree on written down where it moved (a commit on a new
   * branch, the agent's own switch; on no branch the last stays). Each
   * membership runs in its own lane, so concurrent reads for the same
   * membership write in the order they read while distinct repositories of a
   * thread read in parallel. */
  const readAndKeep = (input: At) =>
    inLane(
      standingLanes,
      input.membershipId,
    )(
      Effect.gen(function* () {
        const { worktree, repository, branch: was } = yield* at(input);
        const { standing: read, branch } = yield* readStanding(
          worktree,
          repository.source._tag !== "remote",
        ).pipe(Effect.provide(domain));
        if (branch !== null && branch !== was)
          yield* threads.branchMoved(input.membershipId, branch);
        return { repository, read, branch };
      }),
    );

  /** A commit or a push is something happening in the thread: its seven quiet days start again. */
  const activeNow = (threadId: ThreadId) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => threads.touched({ thread: threadId }, now));

  /** The worktree captured once, as the commit dialog shows it. */
  const look = Effect.fn(function* (input: At) {
    const { worktree, repository: row } = yield* at(input);
    const cwd = worktree.path;
    const repository = worktree.repositoryId;
    const { head, branch, tree, files, base } = yield* Effect.gen(function* () {
      const now = yield* capture(cwd, repository).pipe(Effect.provide(domain));
      // A worktree starts from a commit; in a repository made here, from the empty one Code makes.
      if (now.head === null) return yield* Effect.die(new Error("A worktree with no commit"));
      const [files, base] = yield* Effect.all(
        [
          changed(worktree, now.head, now.tree),
          defaultBranch(repository, worktree.clone).pipe(Effect.provide(domain)),
        ],
        { concurrency: 2 },
      );
      return { head: now.head, branch: now.branch, tree: now.tree, files, base };
    }).pipe(git.inLook);
    return {
      head,
      branch,
      tree,
      files,
      folder: cwd,
      defaultBranch: base,
      ...(worktree.start === null ? {} : { startBranch: worktree.start }),
      newBranch: branchName(
        yield* Settings.get(settings.branchPrefix).pipe(Effect.provide(outside)),
        fallbackName((yield* threads.find(input.threadId)).title).branch,
      ),
      remote: row.source._tag === "remote",
      shell: process.platform === "win32" ? "windows" : "posix",
    } as const;
  });

  /** A commit message for the picked files, in the repository's style; none
   * when no model answered in time. */
  const commitDraft = Effect.fn(function* (input: At & { readonly shown: Shown }) {
    const { worktree } = yield* at(input);
    const cwd = worktree.path;
    const repository = worktree.repositoryId;
    const { head, tree, files } = input.shown;
    const picked = new Set(files);
    const counts = (yield* changed(worktree, head, tree)).filter(({ path }) => picked.has(path));
    const diff = yield* Effect.forEach(pathBatches(files), (some) =>
      git.read(
        [
          "diff",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--unified=2",
          "--end-of-options",
          head,
          tree,
          "--",
          ...some.map((path) => `:(literal)${path}`),
        ],
        { cwd, repository, limit: DRAFT_DIFF_BYTES },
      ),
    ).pipe(
      Effect.map((parts) => parts.join("")),
      Effect.catchIf(
        (failure) => failure instanceof GitOutputTooLarge,
        () => Effect.succeed(""),
      ),
    );
    return yield* draftCommit({
      files: filesText(counts),
      diff,
      subjects: yield* subjects(cwd, repository),
    }).pipe(Effect.provide(outside));
  });

  /** A pull request's title and body from the branch's commits, following
   * the repository's template where the person said to. */
  /** HEAD's subject: its message's first line. */
  const prSubject = Effect.fn(function* (input: At) {
    const { worktree } = yield* at(input);
    const message = yield* git.read(
      [
        "rev-list",
        "--max-count=1",
        "--no-commit-header",
        "--format=%s",
        "--end-of-options",
        "HEAD",
      ],
      { cwd: worktree.path, repository: worktree.repositoryId },
    );
    return message.trim();
  });

  const prDraft = Effect.fn(function* (input: At) {
    const { worktree } = yield* at(input);
    const cwd = worktree.path;
    const repository = worktree.repositoryId;
    const { base, head, commitsText, files, recentSubjects } = yield* git.inLook(
      Effect.gen(function* () {
        const started = yield* startRef(worktree).pipe(Effect.provide(domain));
        const base = (yield* git.read(["merge-base", "--end-of-options", started, "HEAD"], {
          cwd,
          repository,
        })).trim();
        const [commitsText, head, recentSubjects] = yield* Effect.all(
          [
            git.read(
              [
                "rev-list",
                "--no-commit-header",
                "--format=%B",
                "--end-of-options",
                `${base}..HEAD`,
              ],
              { cwd, repository, limit: DRAFT_DIFF_BYTES },
            ),
            git.read(["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], {
              cwd,
              repository,
            }),
            subjects(cwd, repository),
          ],
          { concurrency: 3 },
        );
        const headSha = head.trim();
        const files = yield* changed(worktree, base, headSha);
        return { base, head: headSha, commitsText, files, recentSubjects };
      }),
    );
    const following = yield* Settings.get(settings.prTemplate).pipe(Effect.provide(outside));
    const template = following ? Option.getOrNull(yield* prTemplate(cwd)) : null;
    const drafted = yield* draftPr({
      commits: commitsText,
      files: filesText(files),
      template,
      subjects: recentSubjects,
    }).pipe(Effect.provide(outside));
    return yield* git.inLook(
      Effect.gen(function* () {
        const [branch, baseName, commitsCount] = yield* Effect.all(
          [
            git.read(["symbolic-ref", "--quiet", "--short", "HEAD"], {
              cwd,
              repository,
            }),
            startBranch(worktree).pipe(Effect.provide(domain)),
            git.read(["rev-list", "--count", "--end-of-options", `${base}..${head}`], {
              cwd,
              repository,
            }),
          ],
          { concurrency: 3 },
        );
        const summary = {
          branch: branch.trim(),
          base: baseName,
          commits: Number(commitsCount.trim()),
        };
        return drafted === null
          ? { title: yield* prSubject(input), body: template ?? "", drafted: false, ...summary }
          : { ...drafted, drafted: true, ...summary };
      }),
    );
  });

  /** Commits exactly what was shown, as the person's Git does: their hooks
   * and signing; refused if any of it moved. In the thread's lane, its agent
   * at rest (unless the caller is it) as it starts and again just before Git
   * commits. */
  const commit = Effect.fn(function* (
    input: At & { readonly shown: Shown; readonly message: string; readonly newBranch?: string },
    own: boolean,
  ) {
    const { worktree } = yield* at(input);
    const committed = yield* threads.lane(input.threadId)(
      Effect.andThen(
        resting(input.threadId, own),
        inTurn(
          input.membershipId,
          commits.commit(worktree, {
            shown: input.shown,
            message: input.message,
            ...(input.newBranch === undefined ? {} : { newBranch: input.newBranch }),
            ready: resting(input.threadId, own).pipe(
              Effect.as(true),
              Effect.catch(() => Effect.succeed(false)),
            ),
          }),
        ),
      ).pipe(
        // Activity, in the lane: a quiet look waiting on it reads it after.
        Effect.tap(() => activeNow(input.threadId)),
      ),
    );
    if (committed.kind !== "committed") return yield* Effect.die(new Error("not committed"));
    const hookChanged = yield* changed(worktree, committed.handed, committed.commit);
    // The review panel reads the thread again: what was a change is a commit now.
    yield* points.readAgain(input.threadId);
    return {
      commit: committed.commit,
      branch: committed.branch,
      handed: committed.handed,
      hookChanged,
    };
  });

  /** Merges origin's branch at the two commits the caller read, in the
   * thread's lane with its agent at rest (unless the caller is it): nothing
   * is fetched first, so what merges is what was read or nothing. */
  const updateFromOrigin = Effect.fn(function* (
    input: At & { readonly head: string; readonly remote: string; readonly branch: string },
    own: boolean,
  ) {
    const { worktree } = yield* at(input);
    yield* threads
      .lane(input.threadId)(
        Effect.andThen(
          resting(input.threadId, own),
          Effect.flatMap(
            setups.alone(
              input.membershipId,
              git.serial(worktree.clone)(mergeOrigin(worktree, input).pipe(Effect.provide(domain))),
            ),
            (ran) => (Option.isSome(ran) ? Effect.void : Effect.fail(new WorktreeBusy())),
          ),
        ),
      )
      .pipe(Effect.ensuring(points.readAgain(input.threadId)));
  });

  /** Pushes `head` to the worktree's branch on origin, as the person's Git
   * does; never forced. In the thread's lane, its agent at rest (unless the
   * caller is it). */
  const push = Effect.fn(function* (input: At & { readonly head: string }, own: boolean) {
    const { worktree, repository } = yield* at(input);
    // The address the person added, as Code keeps it: never a remote read from the clone.
    const address = repository.source._tag === "remote" ? repository.source.url : null;
    const pushed = yield* threads.lane(input.threadId)(
      Effect.andThen(
        resting(input.threadId, own),
        inTurn(input.membershipId, pushes.push(worktree, { head: input.head }, address)).pipe(
          Effect.tapError((failure) =>
            failure._tag === "PUSH_DIVERGED" && hasRemote(repository)
              ? Effect.flatMap(syncing.synced(repository), sync.fetchNow).pipe(
                  Effect.catch((e) => Effect.logWarning("Refused push fetch failed", e)),
                )
              : Effect.void,
          ),
        ),
      ).pipe(Effect.tap(() => activeNow(input.threadId))),
    );
    if (pushed.kind !== "pushed") return yield* Effect.die(new Error("not pushed"));
    const pr = yield* pulls.of(input.membershipId);
    // The lane reads it again in its own turn; the push waits for no read.
    // A pull request kept for another branch isn't the one pushed to.
    if (pr !== null && pr.branch === pushed.branch) yield* prLane.invalidate(pr.ref, pushed.commit);
    yield* points.readAgain(input.threadId);
    return { commit: pushed.commit, branch: pushed.branch };
  });

  /** Refuses `action` where the pull request, as read, doesn't take it (`takes`). */
  const untaken = (
    action: PrAction,
    pr: { readonly state: PrState; readonly workflowApprovals?: number },
  ) =>
    takes(action, pr)
      ? Effect.void
      : ACTION_STATES[action].includes(pr.state)
        ? Effect.fail(new PrNoWorkflowsWaiting())
        : Effect.fail(new PrNotNow({ action, state: pr.state }));

  /** Whether the host can do `action` to `ref` and its viewer may, the
   * viewer's standing read now, in the act's turn: T3's `runAction` ("Read
   * fresh before writes; client permissions may be stale or bypassed"). A
   * merge method is checked against the host's, an update's against the
   * viewer's. */
  const support = (ref: PrRef, action: PrAct) =>
    supportsPrAct(capabilitiesOf(ref.repo.host), action)
      ? Effect.void
      : Effect.fail(new PrHostCannot({ action }));

  const permitAction = Effect.fn(function* (
    ref: PrRef,
    action: PrAct,
    method?: { readonly merge: MergeMethod } | { readonly update: "merge" | "rebase" },
  ) {
    yield* support(ref, action);
    const capabilities = capabilitiesOf(ref.repo.host);
    if (
      method !== undefined &&
      "merge" in method &&
      !capabilities.mergeMethods.includes(method.merge)
    )
      return yield* new PrHostCannot({ action });
    if (
      method !== undefined &&
      "update" in method &&
      !(capabilities.updateMethods ?? []).includes(method.update)
    )
      return yield* new PrHostCannot({ action });
    const { value: read } = yield* prLane.kept(
      "standing",
      prKey(ref),
      ref.repo.host,
      hosts.standing(ref),
      "now",
      () => READ_GAP,
    );
    const value = read.standing;
    if (isPrAction(action) && !value.permissions.actions.includes(action))
      return yield* new PrNotAllowed({ action });
    // The repository's own merge methods: squash-only ones are common.
    if (method !== undefined && "merge" in method && !value.mergeMethods[method.merge])
      return yield* new PrMethodNotAllowed({ method: method.merge });
    if (
      method !== undefined &&
      "update" in method &&
      !(value.permissions.updateMethods ?? []).includes(method.update)
    )
      return yield* new PrNotAllowed({ action });
    return read satisfies StandingRead;
  });

  type Method = Parameters<typeof permitAction>[2];
  type PermitFailure = Exclude<Effect.Error<ReturnType<typeof permitAction>>, PrMethodNotAllowed>;
  /** The read `permit` checks, whole: with what GitHub's same read says of
   * the pull request, for a card that shows it. */
  function permitRead(ref: PrRef, action: PrAct): Effect.Effect<StandingRead, PermitFailure>;
  function permitRead(ref: PrRef, action: PrAct, method: Method): ReturnType<typeof permitAction>;
  function permitRead(ref: PrRef, action: PrAct, method?: Method) {
    return permitAction(ref, action, method);
  }
  function permit(ref: PrRef, action: PrAct): Effect.Effect<PrStanding, PermitFailure>;
  function permit(
    ref: PrRef,
    action: PrAct,
    method: Method,
  ): Effect.Effect<PrStanding, Effect.Error<ReturnType<typeof permitAction>>>;
  function permit(ref: PrRef, action: PrAct, method?: Method) {
    return Effect.map(permitAction(ref, action, method), (read) => read.standing);
  }

  /** Every completed write invalidates its reads before answering. */
  const reread = (ref: PrRef, parts?: readonly DetailPart[], status = parts === undefined) =>
    Effect.gen(function* () {
      const changed = parts ?? ["detail", "activity", "breakdown", "standing", "viewed"];
      if (status) yield* prLane.invalidate(ref, undefined, changed);
      else yield* prLane.written(ref, changed);
      yield* prLane.refreshDetail(ref, parts).pipe(Effect.forkIn(runScope));
    });

  /** Every merge's one way to its host: a head or a base that moved since
   * the card, as the host's last read finds it, is refused in its own words. */
  const mergeOnHost = (ref: PrRef, options: MergeOptions, guard: Guard) =>
    checkedMerge(guard(hosts.merge(ref, options)));

  /** The open pull request from `branch` on `repo`'s host, if it has one:
   * read through the lane, held for its minute unless asked `now`. */
  const lookUp = (repo: HostRepo, branch: string, asked: Asked) =>
    prLane
      .kept(
        "lookup",
        `${repo.host}/${repoSlug(repo)}@${branch}`,
        repo.host,
        hosts.findOpen(repo, branch),
        asked,
        () => READ_GAP,
      )
      .pipe(Effect.map(({ value }) => value));

  /** Marks the membership's draft pull request ready, where the host lets Code. */
  const markReady = Effect.fn(function* (input: At, guard: Guard) {
    const { pr, status } = yield* keptWhole(input);
    if (!capabilitiesOf(pr.ref.repo.host).actions.includes("ready"))
      return yield* new ReadyOnHost();
    if (status?.state !== "draft") return yield* new PrNotOpen();
    yield* permit(pr.ref, "ready");
    yield* guard(hosts.act(pr.ref, { action: "ready" }));
    yield* reread(pr.ref);
  });

  /** `pr`'s reference when, as `status` says it, it merges at `given`: only
   * while open, only at that head; with the head read, which the merge sends. */
  const mergeable = Effect.fn(function* (pr: KeptPr, status: PrStatus | null, given: string) {
    const { ref } = pr;
    if (
      pr.mergedAt !== null ||
      status === null ||
      (status.state !== "open" && status.state !== "draft")
    )
      return yield* new PrNotOpen();
    yield* untaken("merge", status);
    // What the person saw is what merges: a head moved since is refused
    // here, and by the host, which takes the head it merges (GitHub) or is
    // read once more just before (Bitbucket).
    const head = headNamed(status.head, given);
    if (head === null) return yield* new PrHeadMoved();
    return { ref, head, base: status.base };
  });

  /** Merges `ref` on its host at `head` by `method`, already checked against
   * what the person saw, and keeps it merged; `auto` (GitHub) merges it once
   * its requirements are met, or now where it may be. Answers whether it
   * merged now or waits in the host's queue. */
  const merge = Effect.fn(function* (
    input: At & {
      readonly head: ReadHead;
      /** The base the card showed it merging into. */
      readonly base: string;
      /** Whether the card showed its base's merge queue taking it; null
       * where no card did (the window's), which binds the queue read now. */
      readonly queue: boolean | null;
      readonly method: MergeMethod;
      readonly auto?: boolean;
    },
    ref: PrRef,
    dropAgentCredits: boolean,
    guard: Guard,
    /** The viewer's standing its card's act read and checked just before:
     * no read of its own then. */
    permitted?: StandingRead,
  ) {
    // The branch as Git has it now (as last read where the worktree is gone):
    // a pull request kept for another one is never merged from here.
    const { thread: on, membership: member } = yield* threads.membership(input.membershipId);
    const now = onBranch(yield* pulls.of(input.membershipId), yield* branchNow(on, member));
    if (now === null || prKey(now.ref) !== prKey(ref)) return yield* new NoPr();
    const action = input.auto === true ? "enable-auto-merge" : "merge";
    const standing = permitted ?? (yield* permitRead(ref, action, { merge: input.method }));
    const { membership } = yield* threads.membership(input.membershipId);
    const repository = yield* repositories.find(membership.repositoryId).pipe(Effect.orDie);
    const invalidate = hasRemote(repository)
      ? syncing.invalidate(repository.id).pipe(Effect.orDie)
      : Effect.void;
    // A canceled request may already have reached the host. Do not let an
    // uncertain outcome leave the pre-merge fetch reusable.
    yield* invalidate;
    const kept = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const done = yield* restore(
          mergeOnHost(
            ref,
            {
              reviewed: input.head,
              base: input.base,
              queue: input.queue ?? standing.pull?.mergeQueue === true,
              method: input.method,
              dropAgentCredits,
              auto: input.auto,
            },
            guard,
          ),
        );
        // Invalidate before publishing Merged: a start racing the fetch cannot
        // reuse a pre-merge snapshot, even if the fetch fails or is interrupted.
        if (done === "merged") yield* invalidate;
        yield* reread(ref);
        if (done !== "merged") return done;
        // Written only while `ref` is still the membership's pull request.
        const kept = yield* statuses
          .merged(input.membershipId, ref, yield* Clock.currentTimeMillis)
          .pipe(
            Effect.catch((failure) =>
              Effect.as(Effect.logError("A merged pull request wasn't kept", failure), "already"),
            ),
          );
        if (hasRemote(repository))
          yield* restore(
            sync
              .fetchNow(yield* syncing.synced(repository))
              .pipe(
                Effect.catch((failure) =>
                  Effect.logWarning("Merged, but the next fetch must retry", failure),
                ),
              ),
          );
        return kept;
      }),
    );
    // The host merged `ref`; the membership keeps another pull request now,
    // made while the merge was asked for: that one is left as it is, and said.
    if (kept === "replaced") {
      const now = yield* pulls.of(input.membershipId);
      return yield* new PrReplaced({ merged: ref.number, kept: now?.ref.number ?? null });
    }
    return kept === "queued" || kept === "auto" ? kept : ("merged" as const);
  });

  /** Looks, through the lane, for an open pull request on the host for each
   * of the thread's repositories that could have one Code doesn't keep: on a
   * named branch other than its default, by the branch its standing last
   * read, so no Git runs. Answers each repository whose lookup failed. */
  const discoverPrs = Effect.fn("Git.discoverPrs")(function* (input: {
    readonly threadId: ThreadId;
    readonly membershipId?: MembershipId;
    readonly again?: boolean;
  }) {
    const thread = yield* threads.find(input.threadId);
    const records = yield* syncing.records.get;
    const live = yield* statuses.state.get;
    const failed = yield* Effect.forEach(
      thread.repositories.filter(
        (each) => input.membershipId === undefined || each.id === input.membershipId,
      ),
      (membership) =>
        Effect.gen(function* () {
          const { worktree } = membership;
          if (worktree._tag !== "present") return [];
          const repository = yield* repositories
            .find(membership.repositoryId)
            .pipe(Effect.catchTag("REPOSITORY_NOT_FOUND", (gone) => Effect.die(gone)));
          const repo = hostRepo(repository);
          if (repo === null || worktree.branch === records[repository.id]?.files?.defaultBranch)
            return [];
          const now = yield* pulls.of(membership.id);
          if (
            now !== null &&
            now.branch === worktree.branch &&
            lastSaidOf(live[prKey(now.ref)])?.state !== "closed"
          )
            return [];
          const open = yield* Effect.exit(
            lookUp(repo, worktree.branch, input.again === true ? "now" : "paced"),
          );
          if (open._tag === "Failure") {
            const failure = Cause.findErrorOption(open.cause);
            if (failure._tag === "None")
              return yield* Effect.failCause(open.cause).pipe(Effect.orDie);
            return [{ membershipId: membership.id, failure: failure.value }];
          }
          if (Option.isSome(open.value))
            yield* pulls.keep(membership.id, open.value.value, worktree.branch);
          return [];
        }),
      // The host's own policy keeps its requests at once lower still.
      { concurrency: 4 },
    );
    return failed.flat();
  });

  return {
    discoverPrs,
    stillWaiting,
    dropAgentCredits,
    draftByDefault,
    at,
    kept,
    keptWhole,
    resting,
    readAndKeep,
    look,
    commitDraft,
    prDraft,
    prSubject,
    commit,
    updateFromOrigin,
    push,
    lookUp,
    support,
    permit,
    reread,
    mergeOnHost,
    permitRead,
    untaken,
    markReady,
    mergeable,
    merge,
  };
});

export type GitActs = Effect.Success<typeof gitActs>;
