import { posix, win32 } from "node:path";

/** Approval paths stay inside the named folder, with no filesystem look. */
export const describedPath = (path: string, folder?: string): string | undefined => {
  const paths = /^[a-z]:[\\/]|^\\\\/i.test(folder ?? path) ? win32 : posix;
  const absolute = posix.isAbsolute(path) || win32.isAbsolute(path);
  if (absolute && folder === undefined) return undefined;
  const place = absolute ? paths.relative(folder as string, path) : paths.normalize(path);
  if (
    place === "" ||
    place === "." ||
    place === ".." ||
    /^[.][.][\\/]/.test(place) ||
    posix.isAbsolute(place) ||
    win32.isAbsolute(place) ||
    place.startsWith("~")
  )
    return undefined;
  return place.split(paths.sep).join("/");
};
