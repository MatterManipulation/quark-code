// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarThreadRow.tsx
// (SidebarSearchResultRow)
// What a search of Code's threads found, in the sidebar in place of its
// sections while the field holds words: threads by title, branch or
// repository first, then "In messages" those where it was said. A result
// is T3's search row: the repository's mark, the title with its time, and
// what matched; no status, no controls; the same hover card as every row.
// With several computers running Code, each computer searches its own
// threads under its `On`, and the hits are joined: those by title, branch
// or repository in the list's one order of every computer's threads, those
// in messages one computer after another. Each hit has its computer's icon
// and opens there; a computer still searching is said beside what the others
// found, and one that is away isn't searched.
import type { Navigate } from "@matter/sdk/window";
import {
  On,
  type On as OnKey,
  useLive,
  useNavigate,
  useRead,
  useUnreached,
} from "@matter/sdk/window";
import { ComputerMark, Icon, ProblemNotice } from "@matter/ui";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { gitService } from "../../src/git/service.ts";
import { type Found, threadListService } from "../../src/list/service.ts";
import { runsOn, statusOf } from "../../src/list/status.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import type { views } from "../views.ts";
import { type Computer, rowKey } from "./computers.tsx";
import { HoverCard, useHoverCard } from "./HoverCard.tsx";
import { RepoMark } from "./marks.tsx";
import { branchesOf, prItemsOf, relativeLabel } from "./sidebar-logic.ts";
import { restingAt } from "./thread-list-state.ts";

function Item({
  found,
  current,
  navigate,
  picked,
  computer,
  query,
  now,
}: {
  query: string;
  now: number;
  found: Found;
  current: boolean;
  navigate: Navigate<typeof views>;
  /** A hit of another computer was opened, by the kit's navigate. */
  picked: () => void;
  /** Its computer: marked by its icon (`said`) while one not the window's own is listed. */
  computer: Pick<Computer, "name" | "icon" | "own"> & { readonly said: boolean };
}) {
  // Another computer's thread opens on that computer, through the kit.
  const there = useNavigate<typeof views>();
  const open = () => {
    if (computer.own) return navigate("thread", { id: found.threadId });
    picked();
    there("thread", { id: found.threadId });
  };
  const listed = useLive(threadsService.threads, (all) =>
    all.find((thread) => thread.id === found.threadId),
  );
  const past = useRead(
    threadListService.thread,
    listed === undefined ? { threadId: found.threadId } : undefined,
  );
  const thread = listed ?? (past.kind === "ready" ? past.value : undefined);
  const repositories = useLive(repositoriesService.repositories);
  const agentKey = thread?.agentKey;
  const agent = useLive(threadsService.agents, (all) =>
    agentKey === undefined ? undefined : all[agentKey],
  );
  const kept = useLive(gitService.pullRequests);
  const live = useLive(gitService.prStatuses);
  const hover = useHoverCard(thread === undefined);
  const where =
    thread === undefined
      ? null
      : thread.repositories.length === 0
        ? "No repository"
        : thread.repositories
            .map(
              (each) =>
                repositories.find((repository) => repository.id === each.repositoryId)?.title,
            )
            .filter(Boolean)
            .join(", ") || null;
  const detail = found.said ?? (found.matched === "branch" ? "Branch or repository" : "");
  const [first] = thread?.repositories ?? [];
  const repository =
    first === undefined
      ? undefined
      : repositories.find((each) => each.id === first.repositoryId)?.title;
  const settled = thread?.place._tag === "settled";
  const status = thread === undefined ? null : statusOf(thread, agent, undefined);
  return (
    <li className="code-search-item">
      <button
        type="button"
        className="code-search-row"
        data-settled={settled || undefined}
        aria-current={current ? "page" : undefined}
        aria-label={[found.title, where, computer.said ? computer.name : null]
          .filter(Boolean)
          .join(", ")}
        onClick={open}
        {...hover.trigger}
      >
        <span className="code-search-mark">
          {repository === undefined ? (
            <Icon name="folder" className="code-repo-none" />
          ) : (
            <RepoMark title={repository} />
          )}
        </span>
        <span className="code-search-text">
          <span className="code-search-line">
            <span
              className="code-search-title"
              title={computer.said ? `${found.title} · ${computer.name}` : found.title}
            >
              <Matched text={found.title} query={query} />
            </span>
            {computer.said && (
              <span className="code-search-on">
                <ComputerMark computer={computer} />
              </span>
            )}
            {thread !== undefined && (
              <span className="code-search-time">{relativeLabel(restingAt(thread), now)}</span>
            )}
          </span>
          {detail !== "" && (
            <span className="code-search-match" title={detail}>
              <Matched text={detail} query={query} />
            </span>
          )}
        </span>
      </button>
      {thread !== undefined && (
        <HoverCard
          open={hover.open}
          anchor={hover.anchor}
          facts={{
            title: thread.title,
            repositories: thread.repositories.map(
              (member) => repositories.find((each) => each.id === member.repositoryId)?.title ?? "",
            ),
            branches: branchesOf(thread)?.all ?? [],
            computer: computer.said ? computer : null,
            agent,
            runsOn: agent?._tag === "open" ? (agent.model ?? runsOn(agent)) : "",
            error: status?.kind === "failed" ? status.why : null,
            prs: prItemsOf(thread, kept, live),
          }}
        />
      )}
    </li>
  );
}

/** What one computer's search answered, as the results join it. */
type Answer =
  | { readonly kind: "searching" }
  | { readonly kind: "found"; readonly found: readonly Found[] }
  | { readonly kind: "failed"; readonly problem: { readonly message: string } };

/** One computer's search, said to the results as it answers. */
function Searching({
  query,
  on,
  report,
}: {
  query: string;
  on: OnKey;
  report: (on: OnKey, answer: Answer) => void;
}) {
  const found = useRead(threadListService.search, { query });
  const shown =
    found.kind === "ready" ? found.value : found.kind === "loading" ? found.last : undefined;
  const problem = found.kind === "failed" ? found.problem : undefined;
  // A defect's problem is made anew at each draw: its words say it moved.
  const words = problem?.message;
  const reportNow = useEffectEvent(() =>
    report(
      on,
      problem !== undefined
        ? { kind: "failed", problem }
        : shown === undefined
          ? { kind: "searching" }
          : { kind: "found", found: shown },
    ),
  );
  useEffect(() => reportNow(), [on, shown, words]);
  return null;
}

/** A computer listed, as search reads it. */
interface Searched {
  readonly on: OnKey;
  readonly name: string;
  readonly icon: Computer["icon"];
  readonly own: boolean;
  /** Its threads as the list has them, whose positions order the hits. */
  readonly threads: readonly Thread[];
}

export function SearchResults({
  query,
  computers,
  current,
  navigate,
  picked,
  now,
}: {
  now: number;
  query: string;
  computers: readonly Searched[];
  /** The open thread's key in the list (`rowKey`). */
  current: ThreadId | undefined;
  navigate: Navigate<typeof views>;
  /** A hit of another computer was opened. */
  picked: () => void;
}) {
  const [answers, setAnswers] = useState<ReadonlyMap<OnKey, Answer>>(new Map());
  /** The computers that may hold threads and aren't read now. */
  const unreached = useUnreached();
  const report = useCallback(
    (on: OnKey, answer: Answer) => setAnswers((was) => new Map(was).set(on, answer)),
    [],
  );
  // A computer other than the window's own is listed, a sole one too while
  // the window's own is away: each hit says where it lives.
  const others = computers.some((computer) => !computer.own);
  // A computer away can't be asked: it is neither searched nor waited for.
  const reached = computers.filter(({ on }) => !unreached.some((each) => each.on === on));
  const answered = reached.map((computer) => ({
    computer,
    answer: answers.get(computer.on) ?? ({ kind: "searching" } as const),
  }));
  const failed = answered.flatMap(({ computer, answer }) =>
    answer.kind === "failed"
      ? [
          <ProblemNotice
            key={computer.on}
            problem={
              others ? { message: `${computer.name}: ${answer.problem.message}` } : answer.problem
            }
          />,
        ]
      : [],
  );
  /** The computers still searching, beside what the others found. */
  const still = answered.flatMap(({ computer, answer }) =>
    answer.kind === "searching" ? [computer.name] : [],
  );
  /** A hit's thread's position in the list; a thread it doesn't hold, last. */
  const positionOf = (computer: Searched, id: ThreadId) =>
    computer.threads.find((thread) => thread.id === id)?.order ?? Number.POSITIVE_INFINITY;
  const hits = (spoken: boolean) => {
    const found = answered.flatMap(({ computer, answer }) =>
      answer.kind === "found"
        ? answer.found
            .filter((each) => (each.matched === "message") === spoken)
            .map((each) => ({ computer, each }))
        : [],
    );
    // A message's hits are newest first on each computer, with no time to join them by.
    return (
      spoken
        ? found
        : found.toSorted((a, b) => {
            const [x, y] = [
              positionOf(a.computer, a.each.threadId),
              positionOf(b.computer, b.each.threadId),
            ];
            return x === y ? 0 : x - y;
          })
    ).map(({ computer, each }) => {
      const key = rowKey(computer.on, each.threadId);
      return (
        <On key={key} on={computer.on}>
          <Item
            found={each}
            query={query}
            now={now}
            current={key === current}
            navigate={navigate}
            picked={picked}
            computer={{ name: computer.name, icon: computer.icon, own: computer.own, said: others }}
          />
        </On>
      );
    });
  };
  const named = hits(false);
  const spoken = hits(true);
  const searches = reached.map((computer) => (
    <On key={computer.on} on={computer.on}>
      <Searching query={query} on={computer.on} report={report} />
    </On>
  ));
  // Nothing found is said only once every computer that may hold threads
  // was read: Matter's line above names one that isn't.
  const nothing =
    failed.length > 0 || unreached.length > 0 ? null : (
      <p className="code-threads-none" role="status">
        No threads found
      </p>
    );
  if (named.length === 0 && spoken.length === 0)
    return (
      <>
        {searches}
        {failed}
        {failed.length === 0 && still.length > 0 ? (
          <p className="code-threads-none" role="status">
            Searching thread messages…
          </p>
        ) : (
          nothing
        )}
      </>
    );
  return (
    <>
      {searches}
      {failed}
      {named.length > 0 && (
        <ul className="code-search-list" aria-label="Found threads">
          {named}
        </ul>
      )}
      {others && still.length > 0 && (
        <p className="code-threads-none" role="status">
          Searching {still.join(" and ")}…
        </p>
      )}
      {spoken.length > 0 && (
        <>
          <h2 id="code-threads-said" className="code-search-heading">
            In messages
          </h2>
          <ul className="code-search-list" aria-labelledby="code-threads-said">
            {spoken}
          </ul>
        </>
      )}
    </>
  );
}

/** Literal search words, marked without interpreting them as a pattern. */
function Matched({ text, query }: { text: string; query: string }) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  const parts = [];
  let plain = 0;
  for (let at = 0; at < text.length; ) {
    const word = words.find((word) => lower.startsWith(word, at));
    if (!word) {
      at++;
      continue;
    }
    parts.push(text.slice(plain, at), <mark key={at}>{text.slice(at, at + word.length)}</mark>);
    at += word.length;
    plain = at;
  }
  return (
    <>
      {parts}
      {text.slice(plain)}
    </>
  );
}
