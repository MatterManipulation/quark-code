// What every part of one pull request's tab shares: which it is, as the
// window names it to Code (a thread's membership, or the page's pull
// request), and as its host does.
import { createContext, useContext } from "react";
import type { PrActivity, PrDetail } from "../../src/domain/prs/detail.ts";
import type { PrRef } from "../../src/domain/prs/model.ts";
import type { PrAt } from "../../src/prs/service.ts";
import type { PrActsState } from "./Acts.tsx";

export interface PrScope {
  readonly at: PrAt;
  readonly ref: PrRef;
  readonly detail: PrDetail;
  readonly activity: PrActivity | null;
  /** GitHub breaks a line where its writer did; Bitbucket joins it to the next. */
  readonly breaks: boolean;
  /** Opens the Code tab on one commit (a Timeline commit's click). */
  readonly openCommit: (oid: string) => void;
  /** The acts on it, one at a time, and what the latest did. */
  readonly acts: PrActsState;
}

export const PrScopeContext = createContext<PrScope | null>(null);

export const usePrScope = (): PrScope => {
  const scope = useContext(PrScopeContext);
  if (scope === null) throw new Error("A pull request's part is drawn outside its tab.");
  return scope;
};
