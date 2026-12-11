// A thread's repositories as the details card lists them, of several: each
// one's name, branch, standing and mark, read from Git in one call for the
// thread (as the card is drawn, each time Code checks the thread again, and
// each time Show more opens), and in the order of what waits on the person.
// The Changes overview marks each repository as its row here does.
import { useLive, useRead } from "@matter/sdk/window";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { gitService, type Standing } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { withKeptPr } from "../git/button.ts";
import { tellMarks } from "../git/marks.ts";
import { GROUPS, type Known, prOf, type Row, rowOf, sharedPrefix } from "../git/switcher.ts";
import { useHeld, useReadAgainAt, useThreadMoves } from "../review/reading.ts";
import { standingOf } from "../thread/setup-state.ts";

/** Where a repository's branch stands, as Git's last read said it, and why
 * the latest read failed, if it did. */
interface Read {
  readonly standing: Standing | undefined;
  readonly unread: string | undefined;
}

/** Every present repository's standing, read from Git in one call for the
 * thread. Each read also writes down the branch Git has the worktree on. A
 * repository keeps its last standing beside a failure. */
function useStandings(
  thread: Thread,
  asked: number,
  shown: boolean,
): Readonly<Record<string, Read>> | undefined {
  // Keep local Git standing reads active even when the card is collapsed so
  // stored branches follow agent checkouts; host discovery stays gated on `shown`.
  const read = useRead(gitService.standings, { threadId: thread.id, localOnly: true });
  const { again } = read;
  const onAsked = useEffectEvent(() => {
    if (shown && read.kind !== "loading") again();
  });
  useEffect(() => {
    if (asked > 0) onAsked();
  }, [asked]);
  useReadAgainAt(useThreadMoves(thread), read, true);
  // Read as the card first opens: a read kept from an earlier look is read again.
  const refreshedOnce = useRef(false);
  useEffect(() => {
    if (!shown || refreshedOnce.current) return;
    refreshedOnce.current = true;
    if (read.kind === "ready") again();
  }, [shown, read.kind, again]);
  const held = useHeld(read);
  const [last, setLast] = useState<Readonly<Record<string, Standing>>>({});
  useEffect(() => {
    if (held === undefined) return;
    setLast((before) => {
      const next = { ...before };
      for (const [id, each] of Object.entries(held))
        if (each._tag === "read") next[id] = each.standing;
      return JSON.stringify(next) === JSON.stringify(before) ? before : next;
    });
  }, [held]);
  const lastRead =
    read.kind === "ready" ? read.value : read.kind === "loading" ? (read.last ?? held) : held;
  if (lastRead === undefined && read.kind !== "failed") return undefined;
  const whole = read.kind === "failed" ? read.problem.message : undefined;
  return Object.fromEntries(
    thread.repositories.map((membership) => {
      const each = lastRead?.[membership.id];
      return [
        membership.id,
        {
          standing: each?._tag === "read" ? each.standing : last[membership.id],
          unread: whole ?? (each?._tag === "failed" ? each.failure.reason : undefined),
        },
      ];
    }),
  );
}

export interface Listed {
  readonly known: Known;
  readonly row: Row;
}

/** The thread's repositories, the ones waiting on the person first, with the
 * names' shared start; `asked` reads them all again as it grows. */
export function useRepositoryRows(thread: Thread, asked: number, shown = true) {
  const titles = useLive(repositoriesService.repositories);
  const settingUp = useLive(threadsService.settingUp);
  const kept = useLive(gitService.pullRequests);
  const statuses = useLive(gitService.prStatuses);
  const reads = useStandings(thread, asked, shown);
  // The Git act's look for each repository's pull request, shared.
  const discovery = useRead(gitService.discoverPrs, shown ? { threadId: thread.id } : undefined);
  const looked = discovery.kind === "ready" ? discovery.value : undefined;
  const titleOf = (membership: Membership) =>
    titles.find((row) => row.id === membership.repositoryId)?.title ?? "";
  const prefix = sharedPrefix(thread.repositories.map(titleOf));
  const now = Date.now();
  const listed: Listed[] = thread.repositories.map((membership) => {
    // Only while the worktree is on its branch, as Git has it now.
    const pr = prOf(membership, kept, statuses, reads?.[membership.id]?.standing);
    const running = settingUp[membership.id];
    const known: Known = {
      id: membership.id,
      title: titleOf(membership),
      branch: membership.worktree._tag === "planned" ? null : membership.worktree.branch,
      present: membership.worktree._tag === "present",
      setup: standingOf(membership, running),
      stepSince: running?.stepSince,
      // The pull request the look keeps is the row's as soon as it is kept.
      standing: withKeptPr(reads?.[membership.id]?.standing, pr.kept, pr.live),
      unread: reads?.[membership.id]?.unread,
      notLooked: looked?.[membership.id]?.reason,
      kept: pr.kept,
      live: pr.live,
    };
    return { known, row: rowOf(known, now) };
  });
  const order = GROUPS.map(({ group }) => group);
  const sorted = [...listed].sort(
    (a, b) => order.indexOf(a.row.group) - order.indexOf(b.row.group),
  );
  const markKey = JSON.stringify(listed.map(({ row }) => [row.id, row.mark]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `markKey` says when the marks changed
  useEffect(() => {
    tellMarks(thread.id, Object.fromEntries(listed.map(({ row }) => [row.id, row.mark])));
  }, [thread.id, markKey]);
  useEffect(() => () => tellMarks(thread.id, undefined), [thread.id]);
  return { listed: sorted, prefix, read: reads !== undefined };
}
