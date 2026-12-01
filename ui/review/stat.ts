// What a repository's changed files add up to, as the Changes overview and
// the header's switcher say it: files, lines added and removed, and how many
// the person marked Viewed. Counted over the files shown (tests left out
// while the panel hides them), from the first page the panel reads.
import type { DiffFile } from "../../src/domain/diffs/shapes.ts";

export interface Stat {
  readonly files: number;
  readonly additions: number;
  readonly deletions: number;
  readonly viewed: number;
  /** More files than the first page holds: the counts are of that page. */
  readonly more: boolean;
}

export const statOf = (
  files: readonly DiffFile[],
  hideTests: boolean,
  isViewed: (file: DiffFile) => boolean,
  more: boolean,
): Stat => {
  const shown = hideTests ? files.filter((file) => !file.test) : files;
  return {
    files: shown.length,
    additions: shown.reduce((sum, file) => sum + file.additions, 0),
    deletions: shown.reduce((sum, file) => sum + file.deletions, 0),
    viewed: shown.filter(isViewed).length,
    more,
  };
};

/** "7 files", "1 file", "200+ files". */
export const filesWords = (stat: Pick<Stat, "files" | "more">): string =>
  `${stat.files}${stat.more ? "+" : ""} ${stat.files === 1 && !stat.more ? "file" : "files"}`;

/** The overview folds past this many rows. */
export const OVERVIEW_ROWS = 3;

/** The overview's fold line: the changed rows it hides, the repositories
 * with nothing changed, and those whose setup waits on the person, which
 * have no row. */
export const foldWords = (hidden: number, unchanged: number, setup = 0): string | null => {
  const parts = [
    ...(hidden > 0 ? [`${hidden} more changed`] : []),
    ...(unchanged > 0 ? [`${unchanged} unchanged`] : []),
    ...(setup > 0 ? [`${setup} ${setup === 1 ? "needs" : "need"} setup`] : []),
  ];
  return parts.length === 0 ? null : parts.join(" · ");
};
