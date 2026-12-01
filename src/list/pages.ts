// A long answer an agent reads a page at a time: pages measured in UTF-8
// bytes, sized so the common case is one answer, and a cursor that names
// where the next page starts and a digest of what the page was cut from, so
// a page from before that changed is refused (`PageStale`), never wrong.
import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { PageStale } from "./page-error.ts";

const utf8 = (text: string) => Buffer.byteLength(text, "utf8");

/** A short digest of what a page was cut from, in order. */
export const digestOf = (parts: readonly string[]) =>
  createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);

const Cursor = Schema.Struct({
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  of: Schema.String,
});
const cursorJson = Schema.fromJsonString(Cursor);

/** Where the next page starts, of what. */
export const cursorOf = (at: number, of: string) =>
  Buffer.from(Schema.encodeSync(cursorJson)({ at, of })).toString("base64url");

/** Where `cursor` says the next page starts, if it was cut from `of`;
 * refused otherwise, as one from before a change is. */
export const startOf = (cursor: string | undefined, of: string, length: number) =>
  Effect.gen(function* () {
    if (cursor === undefined) return 0;
    const read = Schema.decodeUnknownOption(cursorJson)(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (read._tag === "None" || read.value.of !== of || read.value.at > length)
      return yield* new PageStale();
    return read.value.at;
  });

/** How many of `items` from `start` fit in `budget` bytes as JSON, at least
 * one while any is left: one too large is never split. */
export const fitting = <A>(items: readonly A[], start: number, budget: number) => {
  let used = 2;
  let end = start;
  while (end < items.length) {
    const size = utf8(JSON.stringify(items[end])) + 1;
    if (end > start && used + size > budget) break;
    used += size;
    end += 1;
  }
  return end;
};

/** Where a page of `lines` from `start` ends: whole hunks while they fit in
 * `budget` bytes, and a hunk larger than a page cut at a line, its unit;
 * `starts` are the hunks' first lines. At least one line while any is left. */
export const linesFitting = (
  lines: readonly string[],
  starts: readonly number[],
  start: number,
  budget: number,
) => {
  let used = 0;
  let end = start;
  while (end < lines.length) {
    const boundary = starts.find((each) => each > end) ?? lines.length;
    let whole = 0;
    for (let at = end; at < boundary; at++) whole += utf8(lines[at] ?? "") + 1;
    if (used + whole <= budget) {
      used += whole;
      end = boundary;
      continue;
    }
    if (end > start) break;
    // A hunk larger than the page: as many of its lines as fit, one at least.
    used = utf8(lines[end] ?? "") + 1;
    end += 1;
    while (end < boundary) {
      const next = utf8(lines[end] ?? "") + 1;
      if (used + next > budget) break;
      used += next;
      end += 1;
    }
    break;
  }
  return end;
};
