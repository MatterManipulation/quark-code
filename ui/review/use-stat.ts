// One repository's changed files added up, from the same first page the
// review panel lists (one read, shared by the panel, its overview and the
// header's switcher), kept while it is read again.
import { useRead } from "@matter/sdk/window";
import type { Comparison, DiffFile, Whitespace } from "../../src/domain/diffs/shapes.ts";
import { reviewService } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { useReviewValue } from "./reading.ts";
import { type Stat, statOf } from "./stat.ts";

const never = () => false;

export function useStat(
  threadId: ThreadId,
  comparison: Comparison | undefined,
  view: { readonly whitespace: Whitespace; readonly hideTests: boolean },
  isViewed: (file: DiffFile) => boolean = never,
): {
  readonly stat: Stat | undefined;
  readonly problem: { readonly message: string; readonly guidance?: string } | undefined;
} {
  const input = { threadId, comparison, whitespace: view.whitespace };
  const read = useRead(
    reviewService.files,
    comparison === undefined ? undefined : { ...input, comparison },
  );
  const page = useReviewValue(reviewService.files, input, read);
  return {
    stat:
      page === undefined
        ? undefined
        : statOf(page.files, view.hideTests, isViewed, page.next !== null),
    problem: read.kind === "failed" ? read.problem : undefined,
  };
}
