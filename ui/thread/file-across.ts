// The one file a thread's place names, which Changes and Files name each its
// own way.
import type { Thread } from "../../src/stored/threads.ts";
import type { ThreadParams } from "./location-shape.ts";
import type { PanelTab } from "./panel-tabs.ts";

/** A place's file as the tab `to` names it, which comes in front: Files
 * names one in the thread's folder, the other tabs in its repository. Files'
 * is none of theirs: what they showed stays. */
export const fileAcross = (
  thread: Thread,
  { panel, file, repository }: Partial<ThreadParams>,
  to: PanelTab,
): Partial<Pick<ThreadParams, "file" | "line">> => {
  const { repositories } = thread;
  if (file === undefined || repositories.length === 0 || (panel === "files") === (to === "files"))
    return {};
  const of =
    panel === "files"
      ? undefined
      : repository === undefined && repositories.length === 1
        ? repositories[0]
        : repositories.find((each) => each.repositoryId === repository);
  return of === undefined ? { file: undefined, line: undefined } : { file: `${of.folder}/${file}` };
};
