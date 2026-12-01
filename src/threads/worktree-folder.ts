// The name of a worktree's folder inside its thread's folder: its
// repository's title as a folder name on every system, made once when the
// repository joins the thread and kept on the row, never read from a title
// again. So the terminal's prompt, an editor's title and the agent's words
// read `…/t/<thread>/bakery`. No Node here.

/** At most this many characters: the rest of Windows' path is for the files. */
export const FOLDER_MAX = 32;

/** Names Windows keeps for devices, whatever follows a dot. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=$|\.)/i;

/** The title as a folder name: a character outside `[A-Za-z0-9._-]` as `-`,
 * no dot or dash at the front (a hidden folder, an option) or dot at the end
 * (Windows drops it), a device name of Windows given `-repo`, none as
 * `repository`, at most `FOLDER_MAX` characters. */
const nameOf = (title: string): string => {
  const plain = title
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^[.-]+/, "")
    .replace(/\.+$/, "");
  const named = plain === "" ? "repository" : plain.replace(RESERVED, "$1-repo");
  return named.slice(0, FOLDER_MAX).replace(/\.+$/, "");
};

/** The folder for a repository titled `title`: its name, or the name with
 * `-2`, `-3`… where `taken` says the thread has that one already or
 * something is at that path. */
export const worktreeFolder = (title: string, taken: (name: string) => boolean): string => {
  const name = nameOf(title);
  if (!taken(name)) return name;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const numbered = `${name.slice(0, FOLDER_MAX - suffix.length)}${suffix}`;
    if (!taken(numbered)) return numbered;
  }
};
