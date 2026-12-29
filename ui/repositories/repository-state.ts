// What a repository's row says, from its record, its sync record and the
// lane's progress: one state at a time, the lane's before the records'.
import { localFolderOf } from "../../src/domain/local-source.ts";
import type { SyncRecord } from "../../src/domain/sync/records.ts";
import type { RepositoryProgress } from "../../src/repositories/service.ts";
import type { Repository } from "../../src/stored/repositories.ts";
import { waitsForTrust } from "../trust.ts";

export type RepositoryState =
  | { readonly kind: "waiting" }
  | { readonly kind: "cloning"; readonly step: string; readonly fraction: number | undefined }
  | { readonly kind: "fetching" }
  | { readonly kind: "failed"; readonly code: string; readonly reason: string }
  | { readonly kind: "uncloned" }
  | { readonly kind: "ready" };

/** Whether its clone is there to work in: one made here is from its first
 * moment, a remote's once a clone of it has ended well. */
export const isCloned = (row: Repository, record: SyncRecord | undefined) =>
  row.source._tag === "created" || (record?.fetchedAt ?? null) !== null;

export const stateOf = (
  row: Repository,
  record: SyncRecord | undefined,
  progress: readonly RepositoryProgress[] | RepositoryProgress | undefined,
): RepositoryState => {
  const stage =
    progress === undefined
      ? undefined
      : Array.isArray(progress)
        ? progress.find((each) => each.repositoryId === row.id)?.stage
        : (progress as RepositoryProgress).repositoryId === row.id
          ? (progress as RepositoryProgress).stage
          : undefined;
  const cloned = isCloned(row, record);
  if (stage?._tag === "waiting") return { kind: "waiting" };
  if (stage?._tag === "cloning")
    return {
      kind: "cloning",
      step: stage.step,
      fraction: stage.total > 0 ? Math.min(1, stage.completed / stage.total) : undefined,
    };
  if (stage?._tag === "working")
    return cloned
      ? { kind: "fetching" }
      : { kind: "cloning", step: "Starting", fraction: undefined };
  if (record?.failure)
    return { kind: "failed", code: record.failure.code, reason: record.failure.output };
  return cloned ? { kind: "ready" } : { kind: "uncloned" };
};

/** Whether Code is working on it now: its actions wait. */
export const isBusy = (state: RepositoryState) =>
  state.kind === "waiting" || state.kind === "cloning" || state.kind === "fetching";

/** Its last fetch was refused for the clone's own Git settings: trying
 * again changes nothing until the person has read and trusted them. */
export const asksTrust = (state: RepositoryState) =>
  state.kind === "failed" && waitsForTrust(state.code);

/** Try again is for a repository with a remote that failed or never got its
 * clone, unless what it waits for is the person's trust. */
export const canRetry = (row: Repository, state: RepositoryState) =>
  row.source._tag === "remote" &&
  (state.kind === "uncloned" || (state.kind === "failed" && !asksTrust(state)));

/** Clone again replaces a clone that is there and failing, unless what it
 * waits for is the person's trust: Git reads nothing in it until then, so
 * Code can't tell what a fresh clone would lose. And one whose remote's
 * branch was rewritten under it, which only Clone again follows. */
export const canCloneAgain = (
  row: Repository,
  record: SyncRecord | undefined,
  state: RepositoryState,
) =>
  row.source._tag === "remote" &&
  isCloned(row, record) &&
  ((state.kind === "failed" && !asksTrust(state)) ||
    (state.kind === "ready" &&
      record?.files?.files._tag === "behind" &&
      record.files.files.rewritten === true));

export const sourceOf = (row: Repository) =>
  row.source._tag === "remote" ? row.source.url : "Made in Code";

/** Where it comes from, in a word, as a healthy row says it: its host
 * (GitHub, Bitbucket, or the host's name), "Local folder" for a folder on
 * this computer, or "Made in Code"; the whole address is one step away. */
export const hostLabelOf = (row: Repository): string => {
  if (row.source._tag !== "remote") return "Made in Code";
  const address = row.source.url.trim();
  // First: a Windows folder's drive reads as a host.
  if (localFolderOf(address) !== null) return "Local folder";
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)/.exec(address);
  const host =
    scp?.[1] ?? (URL.canParse(address) ? new URL(address).hostname || undefined : undefined);
  if (host === undefined) return "Local folder";
  return host === "github.com" ? "GitHub" : host === "bitbucket.org" ? "Bitbucket" : host;
};

/** The rows a search keeps: every word in the title or the address. */
export const matching = <Row extends Repository>(rows: readonly Row[], query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((row) => {
    const text = `${row.title} ${sourceOf(row)}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
};
