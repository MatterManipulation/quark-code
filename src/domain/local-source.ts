// Whether a clone's address is a folder on this computer, and which: an
// absolute path, a home path, or a `file:` address. No Node here: the window reads it too.

/** The folder `source` names on this computer, or none for an address
 * elsewhere. */
export const localFolderOf = (source: string): string | null => {
  if (
    source === "~" ||
    source.startsWith("~/") ||
    source.startsWith("~\\") ||
    source.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(source) ||
    source.startsWith("\\\\")
  )
    return source;
  if (!/^file:/i.test(source) || !URL.canParse(source)) return null;
  let path: string;
  try {
    path = decodeURIComponent(new URL(source).pathname);
  } catch {
    return null;
  }
  // file:///C:/a names C:/a.
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
};
