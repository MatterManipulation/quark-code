// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/shared/src/changedFileKind.ts
import { createHash } from "node:crypto";
import type { DiffLine, FileStatus, Hunk } from "./shapes.ts";

export interface RawEntry {
  readonly oldMode: string;
  readonly newMode: string;
  readonly oldBlob: string | null;
  readonly newBlob: string | null;
  readonly status: FileStatus;
  readonly path: string;
  readonly from: string | null;
}

const STATUS: Record<string, FileStatus> = {
  A: "added",
  C: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  T: "type_changed",
};

export function parseRaw(raw: string): RawEntry[] {
  const fields = raw.split("\0");
  const entries: RawEntry[] = [];
  for (let at = 0; at < fields.length; ) {
    const head = fields[at];
    if (!head?.startsWith(":")) break;
    const [oldMode = "", newMode = "", oldBlob = "", newBlob = "", code = ""] = head
      .slice(1)
      .split(" ");
    const letter = code.charAt(0);
    const paired = letter === "R" || letter === "C";
    entries.push({
      oldMode,
      newMode,
      oldBlob: /^0+$/.test(oldBlob) ? null : oldBlob,
      newBlob: /^0+$/.test(newBlob) ? null : newBlob,
      status: STATUS[letter] ?? "modified",
      path: fields[at + (paired ? 2 : 1)] ?? "",
      from: paired ? (fields[at + 1] ?? "") : null,
    });
    at += paired ? 3 : 2;
  }
  return entries;
}

export function parseNumstat(
  numstat: string,
): Map<string, { additions: number; deletions: number } | null> {
  const counts = new Map<string, { additions: number; deletions: number } | null>();
  const fields = numstat.split("\0");
  for (let at = 0; at < fields.length; ) {
    const line = fields[at];
    if (!line) break;
    const first = line.indexOf("\t");
    const second = line.indexOf("\t", first + 1);
    const adds = line.slice(0, first);
    const dels = line.slice(first + 1, second);
    const path = line.slice(second + 1);
    // A rename prints an empty path, then its two paths as fields of their own.
    const key = path === "" ? (fields[at + 2] ?? "") : path;
    at += path === "" ? 3 : 1;
    counts.set(key, adds === "-" ? null : { additions: Number(adds), deletions: Number(dels) });
  }
  return counts;
}

export function parseRawAndNumstat(combined: string): {
  readonly entries: RawEntry[];
  readonly counts: Map<string, { additions: number; deletions: number } | null>;
} {
  const fields = combined.split("\0");
  const entries: RawEntry[] = [];
  let at = 0;
  while (at < fields.length) {
    const head = fields[at];
    if (!head?.startsWith(":")) break;
    const [oldMode = "", newMode = "", oldBlob = "", newBlob = "", code = ""] = head
      .slice(1)
      .split(" ");
    const letter = code.charAt(0);
    const paired = letter === "R" || letter === "C";
    entries.push({
      oldMode,
      newMode,
      oldBlob: /^0+$/.test(oldBlob) ? null : oldBlob,
      newBlob: /^0+$/.test(newBlob) ? null : newBlob,
      status: STATUS[letter] ?? "modified",
      path: fields[at + (paired ? 2 : 1)] ?? "",
      from: paired ? (fields[at + 1] ?? "") : null,
    });
    at += paired ? 3 : 2;
  }
  const counts = new Map<string, { additions: number; deletions: number } | null>();
  while (at < fields.length) {
    const line = fields[at];
    if (!line) break;
    const first = line.indexOf("\t");
    const second = line.indexOf("\t", first + 1);
    const adds = line.slice(0, first);
    const dels = line.slice(first + 1, second);
    const path = line.slice(second + 1);
    const key = path === "" ? (fields[at + 2] ?? "") : path;
    at += path === "" ? 3 : 1;
    counts.set(key, adds === "-" ? null : { additions: Number(adds), deletions: Number(dels) });
  }
  return { entries, counts };
}

export function kindOf(
  entry: RawEntry,
  counted: { additions: number; deletions: number } | null | undefined,
): "text" | "binary" | "symlink" | "submodule" {
  const modes = [entry.oldMode, entry.newMode];
  return modes.includes("160000")
    ? "submodule"
    : modes.includes("120000")
      ? "symlink"
      : counted === null
        ? "binary"
        : "text";
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * One file's `git diff` read into hunks, each line numbered on its sides,
 * with the unchanged lines folded before each hunk counted on the old side.
 */
export function hunksOf(text: string): Hunk[] {
  const hunks: Hunk[] = [];
  let lines: DiffLine[] | undefined;
  let folded = 0;
  let hash: ReturnType<typeof createHash> | undefined;
  const finish = () => {
    if (lines === undefined || hash === undefined) return;
    hunks.push({ id: hash.digest("hex").slice(0, 32), folded, lines });
  };
  let old = 0;
  let next = 0;
  /** The old side's line after the last hunk's end: what was folded is up to the next start. */
  let after = 1;
  const rows = text.split("\n");
  // The diff ends with the line break of its last line, which isn't a line.
  if (rows.at(-1) === "") rows.pop();
  for (const row of rows) {
    const start = HUNK.exec(row);
    if (start) {
      finish();
      old = Number(start[1]);
      next = Number(start[3]);
      const oldCount = start[2] === undefined ? 1 : Number(start[2]);
      // A hunk adding to an empty side starts at 0: nothing before it.
      const first = oldCount === 0 ? old + 1 : old;
      lines = [];
      folded = Math.max(0, first - after);
      hash = createHash("sha256");
      hash.update(start[0]);
      after = first + oldCount;
      continue;
    }
    if (!lines || !hash) continue;
    hash.update("\n");
    hash.update(row);
    const sign = row[0];
    const body = row.slice(1);
    if (sign === " ") lines.push({ kind: "context", text: body, old: old++, new: next++ });
    else if (sign === "-") lines.push({ kind: "del", text: body, old: old++, new: null });
    else if (sign === "+") lines.push({ kind: "add", text: body, old: null, new: next++ });
    // "\ No newline at end of file" says something of the line before; it isn't one.
  }
  finish();
  return hunks;
}

/** Where a hunk sits on each side, as its `@@` line says: a count of 0
 * places it after its start line. */
export interface HunkRange {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
}

/** Each hunk's range in one file's `git diff`, in the order `hunksOf` reads them. */
export function hunkRanges(text: string): HunkRange[] {
  const ranges: HunkRange[] = [];
  for (const row of text.split("\n")) {
    const start = HUNK.exec(row);
    if (start)
      ranges.push({
        oldStart: Number(start[1]),
        oldCount: start[2] === undefined ? 1 : Number(start[2]),
        newStart: Number(start[3]),
        newCount: start[4] === undefined ? 1 : Number(start[4]),
      });
  }
  return ranges;
}

/** A text's lines with their own line breaks, so joining them gives it back byte for byte. */
const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * `now` with one hunk of its diff from `then` taken back: the hunk's lines
 * on the new side replaced by its lines on the old side, the rest as it is.
 * Line breaks, a missing last one included, come from whichever side each
 * line is taken from.
 */
export function revertHunk(then: string, now: string, range: HunkRange): string {
  const old = linesOf(then);
  const lines = linesOf(now);
  // A side with no lines in the hunk names the line it comes after.
  const oldFrom = range.oldStart - 1;
  const newFrom = range.newCount === 0 ? range.newStart : range.newStart - 1;
  return [
    ...lines.slice(0, newFrom),
    ...old.slice(oldFrom, oldFrom + range.oldCount),
    ...lines.slice(newFrom + range.newCount),
  ].join("");
}

export const blobId = (bytes: Uint8Array, format: "sha1" | "sha256"): string =>
  createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

// The diff panel's "hide tests": test, mock and fixture files, never generated ones.
const GENERATED_FILES = new Set([
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "composer.lock",
  "deno.lock",
  "flake.lock",
  "gemfile.lock",
  "go.sum",
  "gradle.lockfile",
  "mix.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "packages.lock.json",
  "pipfile.lock",
  "pnpm-lock.yaml",
  "podfile.lock",
  "poetry.lock",
  "pubspec.lock",
  "uv.lock",
  "yarn.lock",
]);
const GENERATED_NAME =
  /(\.generated\.|\.gen\.|\.g\.dart$|\.pb\.go$|_pb2(_grpc)?\.py$|\.pb\.(cc|h)$|\.min\.(js|css)$|\.(js|css)\.map$)/;
const GENERATED_DIRS = new Set(["__generated__", "_generated", "generated"]);

const MOCK_NAME =
  /(\.snap$|\.(mocks?|fixtures?|stubs?|fakes?)\.[^.]+$|^(mocks?|fixtures?|stubs?|fakes?)([-_.A-Z]|$))/;
const MOCK_DIRS = new Set([
  "__fixtures__",
  "__mocks__",
  "__snapshots__",
  "fakes",
  "fixture",
  "fixtures",
  "mock",
  "mocks",
  "stubs",
  "testdata",
]);

const TEST_NAME =
  /(\.(test|spec|e2e|eval)\.[^.]+$|_(test|spec)\.[^.]+$|^test_.+\.py$|^conftest\.py$|^(vitest|jest)\.setup\.[^.]+$)/i;
// Case-sensitive: `FooTest.java` is a test class, `Latest.java` is not.
const CLASS_TEST_NAME = /(Tests?|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift|m)$/;
const TEST_DIRS = new Set([
  "__tests__",
  "__test__",
  "cypress",
  "e2e",
  "evals",
  "spec",
  "specs",
  "test",
  "tests",
]);

export function isTestPath(path: string): boolean {
  const segments = path.replaceAll("\\", "/").split("/");
  const name = segments.pop() ?? "";
  const dirs = segments.map((segment) => segment.toLowerCase());
  const inDir = (set: ReadonlySet<string>) => dirs.some((dir) => set.has(dir));
  if (GENERATED_FILES.has(name.toLowerCase()) || GENERATED_NAME.test(name) || inDir(GENERATED_DIRS))
    return false;
  return (
    MOCK_NAME.test(name) ||
    inDir(MOCK_DIRS) ||
    TEST_NAME.test(name) ||
    CLASS_TEST_NAME.test(name) ||
    inDir(TEST_DIRS)
  );
}
