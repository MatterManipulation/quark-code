// The review's rules over a thread's points, as pure functions: what one
// turn changed, what changed since the person's review, and which files
// they marked Viewed.
import type { Point } from "../checkpoints/checkpoints.ts";
import type { Worktree } from "../thread.ts";
import type { Comparison, DiffFile } from "./shapes.ts";

const partOf = (point: Point | undefined, repository: string) =>
  point?.parts.find((part) => part.repository === repository);

/** Each repository at the last point before `n`, else its branch's start. */
const before = (timeline: readonly Point[], n: number, worktree: Worktree) =>
  partOf(
    timeline.findLast((point) => point.n < n && partOf(point, worktree.repositoryId) !== undefined),
    worktree.repositoryId,
  )?.commit ?? worktree.base;

/** What the point `n` changed in each repository it holds: from the point
 * before it, so a turn's diff leaves out the person's edits caught as it
 * started; two points, so it leaves out what a pull or merge brought in
 * too (`authored.ts`). From the branch's start, it is Git's whole. */
export function pointComparisons(
  timeline: readonly Point[],
  n: number,
  worktrees: readonly Worktree[],
): Comparison[] {
  const point = timeline.find((each) => each.n === n);
  if (point === undefined) return [];
  return worktrees.flatMap((worktree) => {
    const part = partOf(point, worktree.repositoryId);
    if (part === undefined) return [];
    const from = before(timeline, n, worktree);
    return [
      {
        repository: worktree.repositoryId,
        from,
        to: part.commit,
        ...(from === worktree.base ? {} : { points: true as const }),
      },
    ];
  });
}

/** What changed from the point the person reviewed to each repository's own
 * latest point; none where nothing came after their review. A repository
 * that joined since is compared from its branch's start, and one whose
 * worktree was away for later points from the last point that held it. */
export function sinceReview(
  timeline: readonly Point[],
  reviewed: number,
  worktrees: readonly Worktree[],
): Comparison[] {
  return worktrees.flatMap((worktree) => {
    const latest = timeline.findLast((point) => partOf(point, worktree.repositoryId) !== undefined);
    const to = partOf(latest, worktree.repositoryId);
    if (latest === undefined || to === undefined || latest.n <= reviewed) return [];
    const from = before(timeline, reviewed + 1, worktree);
    return from === to.commit ? [] : [{ repository: worktree.repositoryId, from, to: to.commit }];
  });
}

/** A Viewed mark: one file's exact pair of sides, so a later change to that
 * file clears it and a change elsewhere doesn't. */
export const viewedKey = (repository: string, file: Pick<DiffFile, "path" | "pair">) =>
  `${repository}\0${file.path}\0${file.pair}`;

export const isViewed = (
  marks: ReadonlySet<string>,
  repository: string,
  file: Pick<DiffFile, "path" | "pair">,
) => marks.has(viewedKey(repository, file));
