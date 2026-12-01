// A failure Code kept (`Failure`: its code, what happened and, since slice D,
// its next step) as Matter's problem notice draws it: what happened, then
// what to do, never what happened alone.
import type { Failure } from "../src/stored/repositories.ts";

/** What `ProblemNotice` draws for a kept failure; `said` words what happened. */
export const problemOf = (failure: Failure, said: (reason: string) => string = (r) => r) => ({
  message: said(failure.reason),
  ...(failure.guidance === undefined ? {} : { guidance: failure.guidance }),
});
