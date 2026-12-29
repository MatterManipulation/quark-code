// Where a file's conversations on lines are drawn: under the line each ends
// on, found again when the file has changed since, or above the file's lines
// when its lines aren't in the diff drawn.
import type { DiffFile, Hunk } from "../../src/domain/diffs/shapes.ts";
import type { LineThreadShown } from "../../src/review/service.ts";
import { atKey } from "../diff/diff-rows.ts";

/** The thread's conversations on this file of a repository. */
export const fileThreads = (
  threads: readonly LineThreadShown[],
  repository: string,
  file: Pick<DiffFile, "path" | "from">,
) =>
  threads.filter(
    (thread) =>
      thread.repositoryId === repository &&
      thread.path === (thread.side === "old" ? (file.from ?? file.path) : file.path),
  );

/** The line a block of lines ends on in the hunks, on one side, or null where
 * the hunks don't hold it as it was. */
export function endOf(hunks: readonly Hunk[], side: "old" | "new", quoted: string) {
  const numbered = hunks
    .flatMap((hunk) => hunk.lines)
    .flatMap((line) => {
      const number = line[side];
      return number === null ? [] : [{ number, text: line.text }];
    });
  const block = quoted.split("\n");
  for (let at = 0; at + block.length <= numbered.length; at += 1) {
    const run = numbered.slice(at, at + block.length);
    const first = run[0]?.number ?? 0;
    if (run.every((line, index) => line.number === first + index && line.text === block[index]))
      return first + block.length - 1;
  }
  return null;
}

/**
 * Each conversation's place, as `atKey` names a line: where the file's
 * sides are the ones it was written on, the line it ends on; where they
 * aren't, the line its lines end on now. One that is outdated, or whose
 * lines this diff doesn't hold, gets a place no line has, so it is drawn
 * above the lines. Several on one place keep their order, each with the
 * lines it is on in this diff, so it names those.
 */
export function threadPlaces(
  threads: readonly LineThreadShown[],
  file: Pick<DiffFile, "pair">,
  hunks: readonly Hunk[],
): ReadonlyMap<string, readonly LineThreadShown[]> {
  const places = new Map<string, LineThreadShown[]>();
  for (const thread of threads) {
    const end = thread.outdated
      ? null
      : thread.pair === file.pair
        ? thread.to
        : endOf(hunks, thread.side, thread.quoted);
    const key = end === null ? `above:${thread.id}` : atKey({ side: thread.side, line: end });
    const here =
      end === null ? thread : { ...thread, from: end - (thread.to - thread.from), to: end };
    places.set(key, [...(places.get(key) ?? []), here]);
  }
  return places;
}
