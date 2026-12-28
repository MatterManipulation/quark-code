// One commit of the thread's branch: its own commits since it left the
// default branch, per repository, newest first, and what the chosen one
// changed against its first parent.
import { useLive, useRead } from "@matter/sdk/window";
import { ListState, MenuField, ProblemNotice, relativeTime, useNow } from "@matter/ui";
import { useContext, useId, useState } from "react";
import { repositoriesService } from "../../src/repositories/service.ts";
import { type BranchCommits, reviewService } from "../../src/review/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { problemOf } from "../failure.ts";
import { useThreadLocation } from "../thread/location.tsx";
import { FileChooser } from "./FileJump.tsx";
import { useReadAgainAt, useReviewValue, useThreadMoves } from "./reading.ts";
import { Sections, type View } from "./Sections.tsx";

/** A commit picked, by its repository's membership and its id. */
interface Picked {
  readonly membershipId: MembershipId;
  readonly sha: string;
}

/** The commit shown: the one picked while its list still holds it, else the
 * newest of the first repository that has any. */
export function shownCommit(lists: readonly BranchCommits[], picked: Picked | null): Picked | null {
  const holds = (each: Picked) =>
    lists.some(
      (list) =>
        list.membershipId === each.membershipId &&
        list.listed._tag === "listed" &&
        list.listed.commits.some((commit) => commit.sha === each.sha),
    );
  if (picked !== null && holds(picked)) return picked;
  for (const list of lists)
    if (list.listed._tag === "listed" && list.listed.commits[0] !== undefined)
      return { membershipId: list.membershipId, sha: list.listed.commits[0].sha };
  return null;
}

export function OneCommit({ thread, view }: { thread: Thread; view: View }) {
  const read = useRead(reviewService.commits, { threadId: thread.id });
  const moves = useThreadMoves(thread);
  useReadAgainAt(moves, read);
  const lists = useReviewValue(reviewService.commits, { threadId: thread.id }, read);
  const { params, change } = useThreadLocation();
  const [picked, setPicked] = useState<Picked | null>(null);
  const chooser = useContext(FileChooser);
  if (read.kind === "failed") return <ProblemNotice problem={read.problem} />;
  if (lists === undefined) return <ListState tone="loading">Reading the commits…</ListState>;
  const requested =
    params.commit === undefined
      ? undefined
      : lists.find(
          (list) =>
            list.listed._tag === "listed" &&
            list.listed.commits.some((commit) => commit.sha === params.commit) &&
            (params.repository === undefined ||
              thread.repositories.find((membership) => membership.id === list.membershipId)
                ?.repositoryId === params.repository),
        );
  if (params.commit !== undefined && requested === undefined)
    return <ListState>That commit is not on this thread's branch.</ListState>;
  const shown =
    requested === undefined
      ? shownCommit(lists, picked)
      : { membershipId: requested.membershipId, sha: params.commit as string };
  const pick = (next: Picked) => {
    // Another commit lists other files: a file held lets go.
    chooser.moved(null);
    const repository = thread.repositories.find(
      (membership) => membership.id === next.membershipId,
    )?.repositoryId;
    if (change === undefined) setPicked(next);
    else change({ commit: next.sha, repository });
  };
  return (
    <>
      <CommitPicker thread={thread} lists={lists} shown={shown} pick={pick} />
      {lists.map((list) =>
        list.listed._tag === "failed" ? (
          <div key={list.membershipId} className="code-review-note">
            <ProblemNotice problem={problemOf(list.listed.failure)} />
          </div>
        ) : null,
      )}
      {shown === null ? (
        <ListState>The thread's branch has no commits of its own yet.</ListState>
      ) : (
        <CommitChanges thread={thread} shown={shown} view={view} />
      )}
    </>
  );
}

function CommitPicker({
  thread,
  lists,
  shown,
  pick,
}: {
  thread: Thread;
  lists: readonly BranchCommits[];
  shown: Picked | null;
  pick(picked: Picked): void;
}) {
  const now = useNow();
  const titles = useLive(repositoriesService.repositories);
  const label = useId();
  const listed = lists.flatMap((list) => (list.listed._tag === "listed" ? [list] : []));
  if (shown === null) return null;
  const titleOf = (membershipId: MembershipId) => {
    const membership = thread.repositories.find((each) => each.id === membershipId);
    return titles.find((each) => each.id === membership?.repositoryId)?.title ?? "";
  };
  const options = listed.flatMap((list) =>
    list.listed._tag === "listed"
      ? list.listed.commits.map((commit) => ({
          value: `${list.membershipId} ${commit.sha}`,
          label: `${commit.subject || commit.sha.slice(0, 7)} · ${relativeTime(commit.at, now)}`,
          group: listed.length > 1 ? titleOf(list.membershipId) : undefined,
        }))
      : [],
  );
  return (
    <div className="code-review-turn">
      <label htmlFor={label}>Commit</label>
      <MenuField
        id={label}
        label="Commit"
        className="code-commit-picker"
        size="sm"
        value={`${shown.membershipId} ${shown.sha}`}
        options={options}
        onChange={(value) => {
          const [membershipId = "", sha = ""] = value.split(" ");
          pick({ membershipId: membershipId as MembershipId, sha });
        }}
      />
      {listed.some((list) => list.listed._tag === "listed" && list.listed.truncated) && (
        <span className="code-hint">The newest 100</span>
      )}
    </div>
  );
}

function CommitChanges({ thread, shown, view }: { thread: Thread; shown: Picked; view: View }) {
  const input = { threadId: thread.id, ...shown };
  const read = useRead(reviewService.commit, input);
  const section = useReviewValue(reviewService.commit, input, read);
  if (read.kind === "failed") return <ProblemNotice problem={read.problem} />;
  if (section === undefined) return <ListState tone="loading">Reading the commit…</ListState>;
  return (
    <Sections
      thread={thread}
      sections={[section]}
      view={view}
      again={read.again}
      nothing="This commit changed no files."
    />
  );
}
