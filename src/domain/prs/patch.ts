// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/source-control-github/src/server/gitHubPullRequestJson.ts (toFilesPatch), packages/source-control-core/src/server/diffFileRevisions.ts (headerPaths, headRevision).
//
// A host's patch read into Code's own diff shape: one unified `git diff` (a
// pull request's whole diff, or a commit's), or GitHub's file list, whose
// entries carry only their hunks. Each file keeps the blob its head names,
// which a Viewed mark Code keeps holds for.
import { hunksOf, isTestPath } from "../diffs/parse.ts";
import type { DiffLine, FileStatus, Hunk } from "../diffs/shapes.ts";
import { unquoteGitPatchPath } from "../git/patch-path.ts";
import type { PrDiffFile } from "./diff.ts";

const ENTRY = "diff --git ";

/** A side's path from a `---`/`+++` line, without its `a/` or `b/`: none for `/dev/null`. */
const sidePath = (rest: string, prefix: string): string | null => {
  const tab = rest.indexOf("\t");
  const token = unquoteGitPatchPath(tab === -1 ? rest : rest.slice(0, tab));
  if (token === "/dev/null") return null;
  return token.startsWith(prefix) ? token.slice(prefix.length) : token;
};

/** `diff --git a/x b/y`'s two paths, where they can be told apart. */
const headerPaths = (rest: string): readonly [string, string] | null => {
  const side = (token: string, prefix: string) => {
    const path = unquoteGitPatchPath(token);
    return path.startsWith(prefix) ? path.slice(prefix.length) : null;
  };
  if (rest.startsWith('"')) {
    let end = 1;
    while (end < rest.length && rest.charAt(end) !== '"') end += rest.charAt(end) === "\\" ? 2 : 1;
    const one = side(rest.slice(0, end + 1), "a/");
    const two = side(rest.slice(end + 2), "b/");
    return one === null || two === null ? null : [one, two];
  }
  if (rest.endsWith('"')) {
    const opens = rest.indexOf(' "');
    const one = side(rest.slice(0, opens), "a/");
    const two = side(rest.slice(opens + 1), "b/");
    return one === null || two === null ? null : [one, two];
  }
  if (!rest.startsWith("a/")) return null;
  // Equal sides settle an unquoted path with spaces; a rename names its own.
  const splits: number[] = [];
  for (let at = rest.indexOf(" b/"); at !== -1; at = rest.indexOf(" b/", at + 1)) splits.push(at);
  const chosen =
    splits.find((at) => rest.slice(2, at) === rest.slice(at + 3)) ??
    (splits.length === 1 ? splits[0] : undefined);
  return chosen === undefined ? null : [rest.slice(2, chosen), rest.slice(chosen + 3)];
};

const counted = (hunks: readonly Hunk[]) => {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks)
    for (const line of hunk.lines) {
      if (line.kind === "add") additions += 1;
      else if (line.kind === "del") deletions += 1;
    }
  return { additions, deletions };
};

const kindOfModes = (modes: readonly (string | null)[], binary: boolean): PrDiffFile["kind"] =>
  modes.includes("160000")
    ? "submodule"
    : modes.includes("120000")
      ? "symlink"
      : binary
        ? "binary"
        : "text";

/** Header metadata for one file's section of a unified patch (reads only lines before `@@`). */
const sectionHeader = (headerText: string) => {
  const rows = headerText.split("\n");
  const head = rows[0]?.slice(ENTRY.length) ?? "";
  const paths = headerPaths(head);
  let oldPath = paths?.[0] ?? null;
  let newPath = paths?.[1] ?? null;
  let status: FileStatus = "modified";
  let oldMode: string | null = null;
  let newMode: string | null = null;
  let oldBlob: string | null = null;
  let newBlob: string | null = null;
  let binary = false;
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i] as string;
    if (row.startsWith("@@")) break;
    if (row.startsWith("new file mode ")) {
      status = "added";
      newMode = row.slice(14).trim();
    } else if (row.startsWith("deleted file mode ")) {
      status = "deleted";
      oldMode = row.slice(18).trim();
    } else if (row.startsWith("old mode ")) oldMode = row.slice(9).trim();
    else if (row.startsWith("new mode ")) {
      newMode = row.slice(9).trim();
      if (status === "modified" && oldMode !== null && oldMode.slice(0, 2) !== newMode.slice(0, 2))
        status = "type_changed";
    } else if (row.startsWith("rename from ")) {
      status = "renamed";
      oldPath = unquoteGitPatchPath(row.slice(12));
    } else if (row.startsWith("rename to ")) {
      status = "renamed";
      newPath = unquoteGitPatchPath(row.slice(10));
    } else if (row.startsWith("copy from ")) {
      status = "added";
      oldPath = unquoteGitPatchPath(row.slice(10));
    } else if (row.startsWith("copy to ")) newPath = unquoteGitPatchPath(row.slice(8));
    else if (row.startsWith("index ")) {
      const [blobs = "", mode] = row.slice(6).split(" ");
      const [from = "", to = ""] = blobs.split("..");
      oldBlob = /^0+$/.test(from) || from === "" ? null : from;
      newBlob = /^0+$/.test(to) || to === "" ? null : to;
      if (mode !== undefined) {
        oldMode ??= mode;
        newMode ??= mode;
      }
    } else if (row.startsWith("--- ")) {
      const side = sidePath(row.slice(4), "a/");
      if (side !== null) oldPath = side;
    } else if (row.startsWith("+++ ")) {
      const side = sidePath(row.slice(4), "b/");
      if (side !== null) newPath = side;
    } else if (row.startsWith("Binary files ") || row.startsWith("GIT binary patch")) binary = true;
  }
  const path = status === "deleted" ? (oldPath ?? newPath) : (newPath ?? oldPath);
  return { path, oldPath, status, oldMode, newMode, oldBlob, newBlob, binary };
};

/** One file's section of a unified patch, read. */
const fileOf = (
  section: string,
  cut: boolean,
  header = sectionHeader(
    (() => {
      const hunkAt = section.indexOf("\n@@");
      return hunkAt === -1 ? section : section.slice(0, hunkAt);
    })(),
  ),
): PrDiffFile | null => {
  const { path, oldPath, status, oldMode, newMode, oldBlob, newBlob, binary } = header;
  if (path === null || path === "") return null;
  const hunks = binary ? [] : hunksOf(section);
  const { additions, deletions } = counted(hunks);
  return {
    path,
    from: status === "renamed" ? oldPath : null,
    status,
    kind: kindOfModes([oldMode, newMode], binary),
    additions,
    deletions,
    pair: `${oldBlob ?? ""}..${newBlob ?? ""}`.slice(0, 300),
    test: isTestPath(path),
    lines: { kind: "text", hunks },
    // A patch cut at its limit ends inside its last file, whose lines are left out.
    withheld: cut,
    revision: status === "deleted" ? null : newBlob,
  };
};

/** Each file of a unified patch, in the order the host wrote them. `cut`:
 * the host's answer stopped at Code's limit, so the last file is incomplete. */
export const filesOfPatch = (patch: string, cut = false): PrDiffFile[] => {
  const sections: string[] = [];
  let at = patch.startsWith(ENTRY) ? 0 : patch.indexOf(`\n${ENTRY}`) + 1;
  if (at === 0 && !patch.startsWith(ENTRY)) return [];
  while (at < patch.length) {
    const next = patch.indexOf(`\n${ENTRY}`, at);
    sections.push(patch.slice(at, next === -1 ? patch.length : next + 1));
    if (next === -1) break;
    at = next + 1;
  }
  return sections.flatMap((section, index) => {
    const file = fileOf(section, cut && index === sections.length - 1);
    if (file === null) return [];
    return file.withheld ? [{ ...file, lines: { kind: "text" as const, hunks: [] } }] : [file];
  });
};

/** One file's section of a whole patch, by its path on the new side (or the
 * old, for a deletion): scans section headers first and parses only the matching file. */
export const fileInPatch = (patch: string, path: string): PrDiffFile | null => {
  let at = patch.startsWith(ENTRY) ? 0 : patch.indexOf(`\n${ENTRY}`) + 1;
  if (at === 0 && !patch.startsWith(ENTRY)) return null;
  while (at < patch.length) {
    const next = patch.indexOf(`\n${ENTRY}`, at);
    const end = next === -1 ? patch.length : next + 1;
    const hunkAt = patch.indexOf("\n@@", at);
    const headerEnd = hunkAt !== -1 && hunkAt < end ? hunkAt : end;
    const header = sectionHeader(patch.slice(at, headerEnd));
    if (header.path === path) return fileOf(patch.slice(at, end), false, header);
    if (next === -1) break;
    at = next + 1;
  }
  return null;
};

/** An entry of GitHub's file list: its hunks, without a `diff --git` header. */
export interface ListedFile {
  readonly filename: string;
  readonly previous_filename?: string | undefined;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly sha?: string | null | undefined;
  readonly patch?: string | undefined;
}

const LISTED_STATUS: Readonly<Record<string, FileStatus>> = {
  added: "added",
  removed: "deleted",
  modified: "modified",
  renamed: "renamed",
  copied: "added",
  changed: "type_changed",
  unchanged: "modified",
};

/** One entry of GitHub's file list read as a file. One with counts and no
 * hunks was withheld as too large; one with neither is binary, a pure
 * rename, or its mode alone. */
export const fileOfListed = (entry: ListedFile): PrDiffFile => {
  const status = LISTED_STATUS[entry.status] ?? "modified";
  const patch = entry.patch ?? "";
  const hunks = patch === "" ? [] : hunksOf(patch);
  const withheld = patch === "" && entry.additions + entry.deletions > 0;
  const lines = counted(hunks);
  return {
    path: entry.filename,
    from: status === "renamed" ? (entry.previous_filename ?? null) : null,
    status,
    kind:
      patch === "" && !withheld && status !== "renamed" && status !== "type_changed"
        ? "binary"
        : "text",
    additions: withheld ? entry.additions : lines.additions,
    deletions: withheld ? entry.deletions : lines.deletions,
    pair: `..${entry.sha ?? ""}`.slice(0, 300),
    test: isTestPath(entry.filename),
    lines: { kind: "text", hunks },
    withheld,
    revision: status === "deleted" ? null : (entry.sha ?? null),
  };
};

/** Withheld files are mostly minified bundles; a line past this would freeze
 * the window's layout (T3's `WITHHELD_FILE_MAX_LINE_LENGTH`). */
export const LINE_SHOWN = 1_000;

/** A file's lines, each cut at `LINE_SHOWN` with a note that it was. */
export const withLinesCut = (file: PrDiffFile): PrDiffFile =>
  file.lines.kind !== "text"
    ? file
    : {
        ...file,
        lines: {
          kind: "text",
          hunks: file.lines.hunks.map((hunk) => ({
            ...hunk,
            lines: hunk.lines.map((line) =>
              line.text.length <= LINE_SHOWN
                ? line
                : {
                    ...line,
                    text: `${line.text.slice(0, LINE_SHOWN)} … ${(line.text.length - LINE_SHOWN).toLocaleString("en")} more characters`,
                  },
            ),
          })),
        },
      };

const bare = (text: string) => text.replace(/\s+/g, "");

/** Pairs of a removed and an added line that read the same without
 * whitespace, matched in order (the longest such run). */
const sameLines = (removed: readonly DiffLine[], added: readonly DiffLine[]) => {
  const rows = removed.length;
  const columns = added.length;
  const width = columns + 1;
  const removedBare = removed.map((line) => bare(line.text));
  const addedBare = added.map((line) => bare(line.text));
  // The longest run of same lines from each pair of places on, in one table.
  const longest = new Int32Array((rows + 1) * width);
  const at = (row: number, column: number) => longest[row * width + column] ?? 0;
  for (let row = rows - 1; row >= 0; row -= 1) {
    const left = removedBare[row];
    for (let column = columns - 1; column >= 0; column -= 1)
      longest[row * width + column] =
        left === addedBare[column]
          ? at(row + 1, column + 1) + 1
          : Math.max(at(row + 1, column), at(row, column + 1));
  }
  const pairs: [number, number][] = [];
  let row = 0;
  let column = 0;
  while (row < rows && column < columns) {
    if (removedBare[row] === addedBare[column]) {
      pairs.push([row, column]);
      row += 1;
      column += 1;
    } else if (at(row + 1, column) >= at(row, column + 1)) row += 1;
    else column += 1;
  }
  return pairs;
};

/** A run of changes past this is compared line by line no further: whitespace
 * hidden there costs the square of its length. */
const COMPARED_RUN = 400;

/**
 * Hunks with their whitespace changes hidden, as `git diff -w` would show
 * them: a removed and an added line that differ only in whitespace become
 * one unchanged line, and a hunk left with no change goes, its lines counted
 * as folded before the next.
 */
export const withoutWhitespace = (hunks: readonly Hunk[]): Hunk[] => {
  const kept: Hunk[] = [];
  let carried = 0;
  for (const hunk of hunks) {
    const lines: DiffLine[] = [];
    let at = 0;
    while (at < hunk.lines.length) {
      const line = hunk.lines[at] as DiffLine;
      if (line.kind === "context") {
        lines.push(line);
        at += 1;
        continue;
      }
      let end = at;
      while (end < hunk.lines.length && hunk.lines[end]?.kind !== "context") end += 1;
      const run = hunk.lines.slice(at, end);
      const removed = run.filter((each) => each.kind === "del");
      const added = run.filter((each) => each.kind === "add");
      const pairs = removed.length + added.length > COMPARED_RUN ? [] : sameLines(removed, added);
      let del = 0;
      let add = 0;
      for (const [one, other] of [...pairs, [removed.length, added.length] as const]) {
        while (del < one) lines.push(removed[del++] as DiffLine);
        while (add < other) lines.push(added[add++] as DiffLine);
        if (one < removed.length && other < added.length) {
          const before = removed[one] as DiffLine;
          const after = added[other] as DiffLine;
          lines.push({ kind: "context", text: after.text, old: before.old, new: after.new });
          del += 1;
          add += 1;
        }
      }
      at = end;
    }
    const changed = lines.some((line) => line.kind !== "context");
    if (!changed) {
      carried += hunk.folded + lines.filter((line) => line.old !== null).length;
      continue;
    }
    kept.push({ ...hunk, folded: hunk.folded + carried, lines });
    carried = 0;
  }
  return kept;
};
