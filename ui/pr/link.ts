// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/shared/src/pullRequestAnchor.ts
// (parsePullRequestAnchor, pullRequestDiffPathMatches, pullRequestLinkCommit).
//
// A link to the pull request's own changes, as a comment writes it: GitHub's
// `/pull/12/files#diff-<sha256 of the path>R4-R9`, or one commit's under
// `/commits/<sha>`. The PR tab opens it in its Code tab instead of the host's
// page. Only GitHub's anchors: Bitbucket's page names no line in its address.
// GitHub's older MD5 digests aren't matched (no MD5 in the window); such a
// link opens the Code tab without its line.
import type { PrRef } from "../../src/domain/prs/model.ts";
import { prKey } from "../../src/domain/prs/model.ts";
import { prOfUrl } from "../../src/prs/name.ts";

export interface LinkRange {
  readonly start: number;
  readonly side: "left" | "right";
  readonly end: number;
}

/** Where a link into the pull request's changes points: its commit, if one,
 * and the file by its path's digest, with the lines it names. */
export interface DiffLink {
  readonly commit: string | null;
  readonly digest: string | null;
  readonly range: LinkRange | null;
}

const tabOf = (pathname: string) =>
  /\/pull\/\d+\/(files|changes|commits)(?:\/([a-f0-9]{40}))?\/?$/i.exec(pathname);

/** The link's target in the pull request `ref` shows, or null for any other page. */
export const diffLinkOf = (url: string, ref: PrRef): DiffLink | null => {
  const named = prOfUrl(url);
  if (named === null || prKey(named) !== prKey(ref) || named.repo.host !== "github.com")
    return null;
  const parsed = new URL(url.trim());
  const tab = tabOf(parsed.pathname);
  if (tab === null) return null;
  // The commits tab itself lists commits: the Timeline's, not a diff.
  if (tab[1]?.toLowerCase() === "commits" && tab[2] === undefined) return null;
  const commit = tab[2]?.toLowerCase() ?? null;
  const anchor = decodeURIComponent(parsed.hash.slice(1));
  const diff = /^diff-([a-f0-9]{64})(?:([LR])(\d+)(?:-([LR])(\d+))?)?$/i.exec(anchor);
  if (diff === null) return { commit, digest: null, range: null };
  const start = Number(diff[3]);
  const end = Number(diff[5] ?? diff[3]);
  const lines = diff[2] !== undefined && Number.isSafeInteger(start) && start >= 1 && end >= 1;
  return {
    commit,
    digest: (diff[1] ?? "").toLowerCase(),
    range: lines
      ? {
          start: Math.min(start, end),
          side: diff[2]?.toUpperCase() === "L" ? "left" : "right",
          end: Math.max(start, end),
        }
      : null,
  };
};

/** A path's digest as GitHub's anchors name it: SHA-256, in hex. */
export const digestOfPath = async (path: string): Promise<string> => {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(path)),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
};
