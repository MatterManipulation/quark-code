import { useRead } from "@matter/sdk/window";
import { type PrRef, prKey } from "../../src/domain/prs/model.ts";
import { type PrAt, prService } from "../../src/prs/service.ts";
import {
  answerOf,
  followRevision,
  prReads,
  readKey,
  useKeptValue,
  usePrReadCache,
} from "../kept-reads.ts";

export const answered = (part: { readonly readAt: number | null; readonly failure: unknown }) =>
  part.readAt !== null || part.failure != null;

export function usePrShown(at: PrAt, ref: PrRef, active = true) {
  const cache = usePrReadCache();
  const key = prKey(ref);
  const revision = followRevision(cache, `detail:${key}`, `activity:${key}`, `breakdown:${key}`);
  const read = useRead(prService.shown, active ? { ...at, ...revision } : undefined);
  const answer = answerOf(read);
  const next = answer && prKey(answer.ref) === key ? answer : undefined;
  const detail = usePrPart(key, "detail", next?.detail, cache);
  const activity = usePrPart(key, "activity", next?.activity, cache);
  const breakdown = usePrPart(key, "breakdown", next?.breakdown, cache);
  const value =
    read.kind === "failed" ||
    (detail === undefined && activity === undefined && breakdown === undefined)
      ? undefined
      : { detail, activity, breakdown };
  return { read, value };
}

type Part = Parameters<typeof answered>[0];

function usePrPart<T extends Part>(
  key: string,
  part: string,
  next: T | undefined,
  cache: ReturnType<typeof usePrReadCache>,
) {
  return useKeptValue(
    prReads,
    key,
    readKey(part, followRevision(cache, `${part}:${key}`)),
    next && answered(next) ? next : undefined,
    undefined,
    part,
  );
}

type DiffInput = typeof prService.diff.input.Type;
const diffKey = ({ head, commit, cursor, whitespace }: DiffInput) =>
  readKey(prService.diff.member, { head, commit, cursor, whitespace });

export function usePrDiff(ref: PrRef, input: DiffInput, active: boolean) {
  const cache = usePrReadCache();
  const revision = followRevision(cache);
  const read = useRead(prService.diff, active ? { ...input, ...revision } : undefined);
  const next = answerOf(read);
  const stable = diffKey(input);
  const value = useKeptValue(
    prReads,
    prKey(ref),
    readKey(stable, revision),
    next && answered(next) ? next : undefined,
    undefined,
    stable,
  );
  return { read, value: read.kind === "failed" ? undefined : value };
}
