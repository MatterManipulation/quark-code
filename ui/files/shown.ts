// What the Files panel says of a file and where an entry is, tested without
// a window.
import type { Entry } from "../../src/files/service.ts";

/** An entry's path from the thread's folder. */
export const pathIn = (folder: string, name: string) =>
  folder === "" ? name : `${folder}/${name}`;

/** A size as people read one. */
export const sizeWords = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** What a row says beside its name: only why it won't open as a file. */
export const entryWords = (entry: Entry): string | null =>
  entry.kind === "link" ? "link" : entry.kind === "other" ? "not a file" : null;
