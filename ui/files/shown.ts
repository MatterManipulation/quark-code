// What the Files panel says of an entry, and where the entry is.
import type { Entry } from "../../src/files/service.ts";

/** An entry's path from the thread's folder. */
export const pathIn = (folder: string, name: string) =>
  folder === "" ? name : `${folder}/${name}`;

/** What a row says beside its name: only why it won't open as a file. */
export const entryWords = (entry: Entry): string | null =>
  entry.kind === "link" ? "link" : entry.kind === "other" ? "not a file" : null;
