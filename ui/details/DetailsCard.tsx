// What the thread's details card holds, as T3's thread details card without
// its Automations, Usage and Agents: the computer with its folder, Open in
// and the scripts; then the repository the card has chosen, with its branch,
// the one Git act and its Changes, and with several the next two in short
// rows and Show N more; and at its foot what the thread's worktrees take on
// the disk and Clean up. Choosing a repository here is the thread's one
// choice: Open in, the scripts, the Git act, Changes and the terminal act on
// it. Where it is (docked, folded or a sheet) is `ThreadDetails.tsx`'s.
import { problemOf } from "@matter/sdk";
import type { QuarkClient } from "@matter/sdk/window";
import { useCall, useComputer, useHere, useLive, useRead, useSetting } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  ComputerMark,
  Icon,
  IconFrame,
  type MenuAction,
  ProblemNotice,
  StatusDot,
  Tooltip,
  useActionMenu,
  useSidebar,
  Working,
} from "@matter/ui";
import { useEffect, useRef, useState } from "react";
import { openInService } from "../../src/around/service.ts";
import { gitService } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { reviewService } from "../../src/review/service.ts";
import { settings } from "../../src/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { hasPlace } from "../acts/place.ts";
import { OpenIn } from "../around/OpenIn.tsx";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { choose, useChosen } from "../git/chosen.ts";
import { GitButton } from "../git/GitButton.tsx";
import { Dot, Lines, MarkOf } from "../git/Mark.tsx";
import { lineCountsLabel, splitName } from "../git/switcher.ts";
import { useHeld } from "../review/reading.ts";
import { useStat } from "../review/use-stat.ts";
import { AddRepository } from "../thread/AddRepository.tsx";
import { Part, useCountsArrived, useEditorArrived } from "../thread/arrived.tsx";
import { useThreadLocation } from "../thread/location.tsx";
import { Scripts, useScriptRunsArrived } from "../thread/Scripts.tsx";
import {
  type Standing as SetupStanding,
  standingOf,
  standingWords,
} from "../thread/setup-state.ts";
import { bytesWords } from "../worktrees/words.ts";
import { type Listed, useRepositoryRows } from "./repository-rows.ts";

/** Of several repositories, the chosen one and this many more show before Show N more. */
const SHORT_ROWS = 2;

/** The stacked-repositories glyph. */
function Stack() {
  return (
    <IconFrame className="code-icon">
      <path d="m12 3 9 4.5-9 4.5-9-4.5z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 16.5 9 4.5 9-4.5" />
    </IconFrame>
  );
}

/** A disk, for the worktrees' size. */
function Disk() {
  return (
    <IconFrame className="code-icon">
      <path d="M22 12H2" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
      <path d="M6 16h.01" />
      <path d="M10 16h.01" />
    </IconFrame>
  );
}

/** A changed file, for Changes. */
function Changed() {
  return (
    <IconFrame className="code-icon">
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" />
      <path d="M9 10h6" />
      <path d="M12 7v6" />
      <path d="M9 17h6" />
    </IconFrame>
  );
}

/** A repository's lines added and removed, as Changes counts them. Uses the
 * same `{ threadId, membershipId }` input shape as `ReviewPanel` so Matter
 * SDK's `useRead` deduplicates the call. */
function LinesOf({
  thread,
  membershipId,
  shown,
}: {
  thread: Thread;
  membershipId: MembershipId;
  shown: boolean;
}) {
  // Single-repo threads match `ReviewPanel`'s `{ threadId, membershipId }` key;
  // multi-repo threads share one `{ threadId }` read across all rows.
  const input =
    thread.repositories.length === 1
      ? { threadId: thread.id, membershipId }
      : { threadId: thread.id };
  const sections = useHeld(useRead(reviewService.thread, shown ? input : undefined));
  const section = sections?.find((each) => each.membershipId === membershipId);
  const comparison = section?.shown._tag === "compared" ? section.shown.comparison : undefined;
  const [whitespace] = useSetting(settings.diffWhitespace);
  const [hideTests] = useSetting(settings.diffHideTests);
  const { stat } = useStat(thread.id, shown ? comparison : undefined, {
    whitespace: whitespace ? "hidden" : "shown",
    hideTests,
  });
  if (!shown || stat === undefined || (stat.additions === 0 && stat.deletions === 0)) return null;
  return (
    <Tooltip label={lineCountsLabel(stat.additions, stat.deletions)}>
      <span>
        <Lines additions={stat.additions} deletions={stat.deletions} />
      </span>
    </Tooltip>
  );
}

/** The lines, behind a boundary of their own: Changes' settings they follow
 * hold back nothing else of the card. */
function Counted({
  thread,
  membershipId,
  shown,
}: {
  thread: Thread;
  membershipId: MembershipId;
  shown: boolean;
}) {
  if (!shown) return null;
  return (
    <Part waits={useCountsArrived}>
      <LinesOf thread={thread} membershipId={membershipId} shown={shown} />
    </Part>
  );
}

/** The computer the thread works on, and its folder in the file manager. */
function ComputerRow({
  thread,
  client,
  shown,
}: {
  thread: Thread;
  client: QuarkClient;
  shown: boolean;
}) {
  const computer = useComputer();
  const here = useHere();
  const membershipId = useChosen(thread).membership?.id ?? null;
  // The same read Open in makes: where the card's folder is.
  const found = useRead(
    openInService.targets,
    shown && here && hasPlace(thread) ? { threadId: thread.id, membershipId } : undefined,
  );
  const [problem, setProblem] = useState<ReturnType<typeof problemOf>>();
  const folder = found.kind === "ready" ? found.value.folder : undefined;
  return (
    <div className="code-details-row">
      <span className="code-details-sign">
        {computer === undefined ? <Icon name="desktop" /> : <ComputerMark computer={computer} />}
      </span>
      <span className="code-details-words">{computer?.name ?? "This computer"}</span>
      {here && folder !== undefined && (
        <Tooltip
          label={`Show in ${found.kind === "ready" ? found.value.files : "the file manager"}`}
        >
          <Button
            size="xs"
            variant="ghost"
            className="code-details-end"
            icon={<Icon name="folder" />}
            aria-label="Show the folder"
            onClick={() => {
              setProblem(undefined);
              client.openPath(folder).catch((error: unknown) => setProblem(problemOf(error)));
            }}
          />
        </Tooltip>
      )}
      <ProblemNotice problem={problem} className="code-details-problem" />
    </div>
  );
}

/** A repository's mark: none while all is well, the working mark while its
 * setup runs, and a failure or a wait in their tones. */
function SetupMark({ standing }: { standing: SetupStanding }) {
  if (standing.kind === "failed") return <StatusDot size="sm" tone="danger" />;
  if (standing.kind === "removed" || standing.kind === "ready") return null;
  if (standing.kind === "running") return <Working label="Setting up" />;
  return <StatusDot size="sm" tone="warn" />;
}

/** A repository's name, how its worktree's setup stands where that isn't
 * plain, and Add repository where the card has no heading for them. */
function NameRow({
  title,
  membership,
  add,
}: {
  title: string;
  membership?: Membership | undefined;
  /** The thread Add repository adds to, where this row offers it. */
  add?: Thread | undefined;
}) {
  const running = useLive(threadsService.settingUp, (all) =>
    membership === undefined ? undefined : all[membership.id],
  );
  const standing = membership === undefined ? undefined : standingOf(membership, running);
  return (
    <div className="code-details-row">
      <span className="code-details-sign">
        <ChromeIcon name="repository" />
      </span>
      <span className="code-details-words code-details-strong" title={title}>
        {title}
      </span>
      {standing !== undefined && <SetupMark standing={standing} />}
      {/* A removed worktree comes back as the next turn starts; by hand from the thread's menu. */}
      {standing !== undefined && standing.kind !== "ready" && standing.kind !== "running" && (
        <span className="code-details-quiet code-details-standing">{standingWords(standing)}</span>
      )}
      {add !== undefined && <AddRepository thread={add} />}
    </div>
  );
}

/** The chosen repository's branch, with its menu. */
function BranchRow({ branch, pr }: { branch: string; pr: number | undefined }) {
  const menu = useActionMenu();
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  const entries: MenuAction[] = [
    { label: "Copy branch name", onSelect: () => copy(branch) },
    ...(pr === undefined ? [] : [{ label: "Copy PR number", onSelect: () => copy(String(pr)) }]),
  ];
  return (
    <div className="code-details-row" {...menu.target}>
      <span className="code-details-sign">
        <ChromeIcon name="worktrees" />
      </span>
      <span className="code-details-words code-details-mono" title={branch}>
        {branch}
      </span>
      <Button
        {...menu.button}
        size="xs"
        variant="ghost"
        className="code-details-chevron"
        icon={<Icon name="chevronDown" />}
        active={menu.open}
        aria-label="Branch actions"
      />
      <ActionMenu menu={menu} label="Branch actions" groups={[entries]} />
    </div>
  );
}

/** Changes, with the chosen repository's lines, opening Changes beside the thread. */
function ChangesRow({
  thread,
  membershipId,
  shown,
  done,
}: {
  thread: Thread;
  membershipId: MembershipId;
  shown: boolean;
  done: () => void;
}) {
  const location = useThreadLocation();
  const { showEndPanel } = useSidebar();
  return (
    <div className="code-details-row">
      <span className="code-details-sign">
        <Changed />
      </span>
      <button
        type="button"
        className="code-details-press code-details-words code-details-whole"
        onClick={() => {
          location.change?.({ panel: "changes", held: undefined });
          showEndPanel();
          done();
        }}
      >
        Changes
      </button>
      <span className="code-details-lines">
        <Counted thread={thread} membershipId={membershipId} shown={shown} />
      </span>
    </div>
  );
}

/** The chosen repository: its branch, the one Git act and its Changes. */
function Chosen({
  thread,
  client,
  membership,
  shown,
  done,
}: {
  thread: Thread;
  client: QuarkClient;
  membership: Membership;
  shown: boolean;
  done: () => void;
}) {
  const pr = useLive(gitService.pullRequests, (all) => all[membership.id]?.ref.number);
  const branch = membership.worktree._tag === "planned" ? null : membership.worktree.branch;
  return (
    <>
      {branch !== null && <BranchRow branch={branch} pr={pr} />}
      <div className="code-details-act">
        <GitButton thread={thread} client={client} shown={shown} />
      </div>
      <ChangesRow thread={thread} membershipId={membership.id} shown={shown} done={done} />
    </>
  );
}

/** Another repository in one line: its name, its branch, its mark and lines. */
function ShortRow({
  thread,
  listed: { known, row },
  prefix,
  shown,
  keep,
}: {
  thread: Thread;
  listed: Listed;
  prefix: string;
  shown: boolean;
  /** Keeps it with Code as the chosen one. */
  keep: (membershipId: MembershipId) => void;
}) {
  const kept = useLive(gitService.chosen, (all) => all[thread.id]);
  const restore = useCall(threadsService.runSetup);
  const unreached = useComputer()?.reached === false;
  const own = splitName(known.title, prefix).own;
  const tone = row.mark ?? row.pr?.tone ?? null;
  return (
    <div className="code-details-short">
      <button
        type="button"
        className="code-details-press code-details-short-name code-details-whole"
        disabled={!known.present || unreached}
        title={known.branch === null ? known.title : `${known.title} · ${known.branch}`}
        aria-description={row.why}
        onClick={(event) => {
          // This row becomes the chosen one's: the focus stays in the card.
          event.currentTarget.closest<HTMLElement>(".code-details-card")?.focus();
          choose(thread.id, known.id as MembershipId, kept);
          keep(known.id as MembershipId);
        }}
      >
        <span className="code-details-short-own">{own}</span>
        {known.branch !== null && (
          <span className="code-details-short-branch"> · {known.branch}</span>
        )}
      </button>
      {known.setup.kind === "removed" ? (
        <Button
          size="xs"
          busy={restore.busy}
          disabled={unreached}
          onClick={() => void restore.run({ membershipId: known.id as MembershipId })}
        >
          Restore
        </Button>
      ) : (
        <span className="code-details-lines">
          {tone === "working" ? <MarkOf mark="working" /> : tone !== null && <Dot tone={tone} />}
          <Counted thread={thread} membershipId={known.id as MembershipId} shown={shown} />
        </span>
      )}
      {restore.problem !== undefined && <ProblemNotice problem={restore.problem} />}
    </div>
  );
}

/** Several repositories: the chosen one open, the next two short, the rest
 * one press away. */
function Several({
  thread,
  client,
  shown,
  done,
}: {
  thread: Thread;
  client: QuarkClient;
  shown: boolean;
  done: () => void;
}) {
  const [asked, setAsked] = useState(0);
  const [more, setMore] = useState(false);
  const { listed, prefix } = useRepositoryRows(thread, asked, shown);
  const { membership: chosen } = useChosen(thread);
  // Run here: a chosen row leaves at once, and would end its own call. The latest pick wins.
  const keep = useCall(gitService.choose, { latest: true });
  // Shown again after being closed, the card reads every repository again, as
  // the switcher did as it opened; the initial `placement: null → docked`
  // open already triggers the first read without incrementing `asked`.
  const wasShown = useRef(shown);
  const shownOnce = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current && shownOnce.current) setAsked((before) => before + 1);
    if (shown) shownOnce.current = true;
    wasShown.current = shown;
  }, [shown]);
  const others = listed.filter(({ known }) => known.id !== chosen?.id);
  const visible = more ? others : others.slice(0, SHORT_ROWS);
  const hidden = others.length - visible.length;
  const title =
    chosen === undefined
      ? ""
      : (listed.find(({ known }) => known.id === chosen.id)?.known.title ?? "");
  return (
    <>
      <div className="code-details-row">
        <span className="code-details-sign">
          <Stack />
        </span>
        <span className="code-details-words code-details-strong">Repositories</span>
        <span className="code-details-count">{thread.repositories.length}</span>
        <AddRepository thread={thread} />
      </div>
      {chosen === undefined && (
        // No worktree is there (all removed, a merged thread's): the Git act
        // says what stands, Merged with its pull requests.
        <div className="code-details-act">
          <GitButton thread={thread} client={client} shown={shown} />
        </div>
      )}
      {chosen !== undefined && (
        <div className="code-details-chosen">
          <NameRow title={title} membership={chosen} />
          <Chosen thread={thread} client={client} membership={chosen} shown={shown} done={done} />
        </div>
      )}
      {visible.map((each) => (
        <ShortRow
          key={each.known.id}
          thread={thread}
          listed={each}
          prefix={prefix}
          shown={shown}
          keep={(membershipId) => void keep.run({ threadId: thread.id, membershipId })}
        />
      ))}
      {others.length > SHORT_ROWS && (
        <button
          type="button"
          className="code-details-press code-details-more"
          aria-expanded={more}
          onClick={() => {
            setMore(!more);
            if (!more) setAsked((before) => before + 1);
          }}
        >
          <Icon name={more ? "chevronUp" : "chevronDown"} />
          {more ? "Show fewer" : `Show ${hidden} more`}
        </button>
      )}
    </>
  );
}

/** What the thread's worktrees take on the disk, read while the card shows. */
function WorktreesFoot({
  thread,
  client,
  shown,
}: {
  thread: Thread;
  client: QuarkClient;
  shown: boolean;
}) {
  const present = thread.repositories.filter((each) => each.worktree._tag === "present");
  const [sizes, setSizes] = useState<
    Readonly<Record<string, { bytes: number; complete: boolean }>>
  >({});
  const measured = present.map((each) => sizes[each.id]).filter((each) => each !== undefined);
  const total = measured.reduce((sum, each) => sum + each.bytes, 0);
  const whole = measured.length === present.length && measured.every((each) => each.complete);
  return (
    <div className="code-details-row code-details-foot">
      <span className="code-details-sign">
        <Disk />
      </span>
      <span className="code-details-words code-details-foot-words">
        Worktrees
        {present.length > 0 && measured.length > 0 && (
          <span className="code-details-quiet">
            {" "}
            {whole ? "" : "over "}
            {bytesWords(total)}
          </span>
        )}
        <span className="code-details-quiet" aria-hidden="true">
          {" · "}
        </span>
        <button
          type="button"
          className="code-details-link code-details-whole"
          onClick={() => void client.openSettings("storage")}
        >
          Clean up
        </button>
      </span>
      {shown &&
        present.map((each) => (
          <Size
            key={each.id}
            membershipId={each.id}
            said={(size) =>
              setSizes((before) =>
                before[each.id]?.bytes === size?.bytes &&
                before[each.id]?.complete === size?.complete
                  ? before
                  : size === null
                    ? Object.fromEntries(Object.entries(before).filter(([id]) => id !== each.id))
                    : { ...before, [each.id]: size },
              )
            }
          />
        ))}
    </div>
  );
}

/** One worktree's size, as Worktrees measures it. */
function Size({
  membershipId,
  said,
}: {
  membershipId: MembershipId;
  said: (size: { bytes: number; complete: boolean } | null) => void;
}) {
  const size = useRead(threadsService.worktreeSize, { membershipId });
  const value = size.kind === "ready" ? size.value : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `said` is a new function each render
  useEffect(() => {
    if (value !== undefined) said(value);
  }, [value?.bytes, value?.complete]);
  return null;
}

export function DetailsCard({
  thread,
  client,
  shown,
  done,
  repositoryFirst = false,
}: {
  thread: Thread;
  client: QuarkClient;
  /** On screen now: what only a reader needs is read. */
  shown: boolean;
  /** An act that leads elsewhere was taken: a folded card closes. */
  done: () => void;
  /** A phone's sheet: the repository, its branch, its Git act and Changes
   * before where it runs, its editor and its scripts. */
  repositoryFirst?: boolean;
}) {
  const { membership: chosen } = useChosen(thread);
  const title = useLive(
    repositoriesService.repositories,
    (rows) => rows.find((row) => row.id === thread.repositories[0]?.repositoryId)?.title ?? "",
  );
  // Each keeps its key: going between a sheet and a wide card moves them,
  // and a commit or pull request half written in one stays.
  const where = (
    <div key="where" className="code-details-section">
      <ComputerRow thread={thread} client={client} shown={shown} />
      <Part waits={useEditorArrived}>
        <OpenIn thread={thread} client={client} shown={shown} />
      </Part>
      {/* Its own part: a run's state still to come holds back nothing else. */}
      <Part waits={useScriptRunsArrived}>
        <Scripts thread={thread} shown={shown} />
      </Part>
    </div>
  );
  const repository = (
    <div key="repository" className="code-details-section">
      {thread.repositories.length === 0 ? (
        <>
          <p className="code-details-quiet code-details-note">
            No repository. Add one to track changes.
          </p>
          <div className="code-details-act">
            <AddRepository thread={thread} wide />
          </div>
        </>
      ) : thread.repositories.length === 1 ? (
        <>
          <NameRow title={title} membership={thread.repositories[0]} add={thread} />
          {chosen !== undefined ? (
            <Chosen thread={thread} client={client} membership={chosen} shown={shown} done={done} />
          ) : (
            <div className="code-details-act">
              <GitButton thread={thread} client={client} shown={shown} />
            </div>
          )}
        </>
      ) : (
        <Several thread={thread} client={client} shown={shown} done={done} />
      )}
    </div>
  );
  return (
    <>
      {repositoryFirst ? [repository, where] : [where, repository]}
      {thread.repositories.length > 0 && (
        <WorktreesFoot thread={thread} client={client} shown={shown} />
      )}
    </>
  );
}
