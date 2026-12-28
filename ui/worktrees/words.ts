import { count, looseWords } from "../../src/threads/worktree-words.ts";

// What the Worktrees list says of a worktree, from what Git said of it. No
// window needed.

const UNITS = ["bytes", "KB", "MB", "GB", "TB"] as const;

/** Disk use in the largest unit it fills: "3.1 GB", "640 MB". */
export const bytesWords = (bytes: number): string => {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const number = unit === 0 || value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${number} ${UNITS[unit]}`;
};

/** Below 1 GiB, disk use adds no useful decision to a worktree's row. */
export const sizeWords = (bytes: number, complete = true): string | null =>
  bytes < 1024 ** 3 ? null : `${complete ? "" : "over "}${bytesWords(bytes)}`;

interface Counts {
  readonly changed: number;
  readonly untracked: number;
  readonly loose: number;
  readonly ignored: number;
  readonly settling: "removes" | "keeps";
}

/** Its uncommitted changes and commits on no branch, in words: "5 files
 * with uncommitted changes, 2 commits on no branch". */
export const changeWords = ({ changed, untracked, loose }: Omit<Counts, "ignored" | "settling">) =>
  [
    changed + untracked > 0
      ? `${count(changed + untracked, "file")} with uncommitted changes`
      : loose === 0
        ? "No uncommitted changes"
        : "",
    loose > 0 ? looseWords(loose) : "",
  ]
    .filter(Boolean)
    .join(", ");

/** The work that keeps it. */
const work = ({ changed, untracked, loose }: Counts) =>
  [changed + untracked > 0 ? "uncommitted changes" : "", loose > 0 ? "commits on no branch" : ""]
    .filter(Boolean)
    .join(" and ");

/** Where the folder stands now: Active, or Kept after settling because it
 * holds work. A clean one in a settled thread is in use again (a turn made
 * it again) or its cleanup didn't take: Active either way. */
export const statusWords = (kept: boolean, facts: Counts): string =>
  kept && facts.settling === "keeps"
    ? `Kept after settling · ${changeWords(facts)}`
    : `Active · ${changeWords(facts)}`;

/** What settling does with it, or did: the row's details, on hover. */
export const settlingWords = (kept: boolean, facts: Counts): string =>
  kept
    ? facts.settling === "keeps"
      ? `Settling kept it: it has ${work(facts)}. Its branch stays when it goes.`
      : "Its thread settled; settling again removes the folder and keeps its branch."
    : facts.settling === "keeps"
      ? `Settling keeps it while it has ${work(facts)}.`
      : facts.ignored > 0
        ? "Settling removes the folder and its ignored files; the branch stays."
        : "Settling removes the folder; the branch stays.";

/** Delete now is for a folder its thread's settling kept, and for any of a
 * settled thread's subagents' worktrees still there. */
export const deletable = (kept: boolean, facts: Counts, subagent = false): boolean =>
  kept && (subagent || facts.settling === "keeps");

/** In short, at a phone's row's end: its changed files, else its commits
 * on no branch, else nothing. */
export const shortChangeWords = ({
  changed,
  untracked,
  loose,
}: Omit<Counts, "ignored" | "settling">): string | null =>
  changed + untracked > 0
    ? count(changed + untracked, "file")
    : loose > 0
      ? count(loose, "commit")
      : null;

/** Search each word across the repository, branch and thread title. */
export function matchingWorktrees<
  Row extends { readonly repository: string; readonly branch: string; readonly title: string },
>(rows: readonly Row[], query: string): readonly Row[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) =>
    words.every((word) =>
      `${row.repository} ${row.branch} ${row.title}`.toLowerCase().includes(word),
    ),
  );
}
