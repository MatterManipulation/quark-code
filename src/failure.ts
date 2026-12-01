import type { CodedFailure } from "@matter/sdk";
import { gitWords, isGitFailure } from "./domain/git/failures.ts";
import { HostRefused } from "./domain/hosts/failures.ts";
import type { Failure } from "./stored/repositories.ts";

/** A failure as a thread, a repository or a connection keeps it: its code,
 * its own words (Git's where Git said them) and its next step. */
export const failureAt = (failure: CodedFailure, at: number): Failure => ({
  code: failure.code,
  reason: isGitFailure(failure) ? gitWords(failure) : failure.message,
  ...(failure.guidance === undefined ? {} : { guidance: failure.guidance }),
  ...(failure instanceof HostRefused && failure.required !== undefined
    ? { needs: failure.required }
    : {}),
  at,
});
