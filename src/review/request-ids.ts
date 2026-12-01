// An agent's comment or reply named by what it asks, not by its tool call:
// a call tried again after a store failure is a new call with the same
// request, so it gets the same ids, and Matter's tell and the store each
// keep it once. A later comment on other sides of the same lines (a new turn
// moved the comparison) is another request.
import { createHash } from "node:crypto";
import type { LineThreadId } from "../stored/ids.ts";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

const digest = (parts: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest();

/** A message's id for the request `parts`. */
export const requestId = (parts: readonly unknown[]) =>
  `request-${digest(parts).toString("hex").slice(0, 32)}`;

/** A line thread's id for the request `parts`, in the ids' own form. */
export const requestLineThread = (parts: readonly unknown[]): LineThreadId =>
  `l${Array.from(digest(["line", ...parts]).subarray(0, 11), (byte) => ALPHABET[byte % ALPHABET.length]).join("")}` as LineThreadId;
