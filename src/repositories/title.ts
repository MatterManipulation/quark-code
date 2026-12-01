// What the person typed to add a repository. No Node here: the window uses
// these too.
import { localFolderOf } from "../domain/local-source.ts";

/** Whether the text names a place to clone from, or is a plain name for a
 * new repository: a folder (a full path, or the home shorthand `~`), or text
 * with a slash, a colon or an at sign, is an address. */
export const isAddress = (text: string): boolean =>
  localFolderOf(text) !== null || /[/\\:@]/.test(text);

/** A name for a repository from its address's last part, without `.git`. */
export const titleFrom = (source: string): string =>
  [
    ...(
      source
        .trim()
        .replace(/[/\\]+$/, "")
        .split(/[/\\:]/)
        .pop() ?? ""
    ).replace(/\.git$/i, ""),
  ]
    .slice(0, 80)
    .join("");
