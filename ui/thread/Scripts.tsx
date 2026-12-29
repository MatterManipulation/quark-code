// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/ProjectScriptsControl.tsx
// The repository's scripts, a row of the thread's details card, as T3's
// project scripts: Run <name> for the one run last (else the first), the
// others and Add action in its menu. They are `.matter/code.json`'s
// `scripts`, run only as trusted with its other commands; Add action opens
// that file in the worktree in the person's editor. A script runs in the
// worktree the card has chosen, one at a time.
import { problemOf } from "@matter/sdk";
import { useCall, useComputer, useHere, useLive, useRead } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  Icon,
  type MenuAction,
  ProblemNotice,
  Tooltip,
  useActionMenu,
} from "@matter/ui";
import { useContext, useEffect, useRef, useState } from "react";
import { openInService } from "../../src/around/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { COMMANDS_PATH, scriptAct } from "../acts/head.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ClientContext } from "../client.ts";
import { useDetailsReveal } from "../details/reveal.ts";
import { useActLink } from "../git/act-link.ts";
import { useChosen } from "../git/chosen.ts";
import { Said } from "../git/said.tsx";
import { useReadAgainAt } from "../review/reading.ts";

/** What the scripts' part waits for before it reads anything: the runs' state. */
export const useScriptRunsArrived = () => {
  useLive(threadsService.scriptRuns);
};

const NO_SCRIPTS: { readonly trusted: boolean; readonly names: readonly string[] } = {
  trusted: false,
  names: [],
};

export function Scripts({ thread, shown = true }: { thread: Thread; shown?: boolean }) {
  const { membership } = useChosen(thread);
  const there = membership !== undefined && membership.worktree._tag === "present";
  if (!there) return null;
  return <ScriptsOf key={membership.id} thread={thread} membership={membership} shown={shown} />;
}

function ScriptsOf({
  thread,
  membership,
  shown,
}: {
  thread: Thread;
  membership: Thread["repositories"][number];
  shown: boolean;
}) {
  const { id: membershipId, repositoryId } = membership;
  const client = useContext(ClientContext);
  const trust = useLive(repositoriesService.repositories, (rows) => {
    const row = rows.find((row) => row.id === repositoryId);
    return JSON.stringify([row?.trust, row?.trustedSettings]);
  });
  const covered = useActLink("slot") !== null;
  const active = shown || covered;
  const listed = useRead(threadsService.scripts, active ? { membershipId } : undefined);
  useReadAgainAt(trust, listed, active);
  const run = useLive(threadsService.scriptRuns, (all) => all[membershipId]);
  const start = useCall(threadsService.runScript);
  const stop = useCall(threadsService.stopScript);
  const open = useCall(openInService.openFile);
  // Its computer isn't reached now: nothing runs or opens there.
  const unreached = useComputer()?.reached === false;
  // Add action opens the file in the editor of the thread's computer: only
  // for the person at it.
  const here = useHere();
  const [createFile, setCreateFile] = useState(false);
  const [openProblem, setOpenProblem] = useState<ReturnType<typeof problemOf>>();
  const [shownOutput, setShownOutput] = useState<typeof run>();
  const showOutput = shownOutput !== undefined && shownOutput === run;
  const menu = useActionMenu({ disabled: unreached });
  const { trusted, names: listedNames } = listed.kind === "ready" ? listed.value : NO_SCRIPTS;
  // The one run last comes first, as T3's preferred script.
  const names =
    run !== undefined && listedNames.includes(run.name)
      ? [run.name, ...listedNames.filter((name) => name !== run.name)]
      : listedNames;
  const [first, ...rest] = names;
  const offered = listed.kind === "ready" && (first !== undefined || here);
  const addAction = () => {
    setCreateFile(false);
    setOpenProblem(undefined);
    void open
      .run({ threadId: thread.id, membershipId, path: COMMANDS_PATH, openFolderIfMissing: true })
      .then((ran) => {
        if (!ran.ok) return;
        if (!ran.value.opened)
          client
            ?.openPath(ran.value.path)
            .catch((error: unknown) => setOpenProblem(problemOf(error)));
        setCreateFile(ran.value.create === true);
      });
  };
  const running = run?.running === true;
  const failed =
    run !== undefined && !run.running && (run.failure !== null || (run.code ?? 0) !== 0);
  const refused = start.problem ?? stop.problem;
  // A run that ends failed, or a refused Run or Stop, is said in this row,
  // and the card comes to show it; on a phone while Changes covers the
  // thread, it is said in Changes' foot instead, as the Git act's words are.
  // A run seen running, or asked for here, is watched to its end.
  const reveal = useDetailsReveal();
  const watched = useRef(false);
  const runScript = (name: string) => {
    watched.current = true;
    void start.run({ membershipId, name });
  };
  useEffect(() => {
    if (running) watched.current = true;
    else if (watched.current && run !== undefined) {
      watched.current = false;
      if (failed && !covered) reveal();
    }
  }, [run, running, failed, covered, reveal]);
  const seenRefusal = useRef(refused);
  useEffect(() => {
    if (refused === null || refused === undefined || refused === seenRefusal.current) return;
    seenRefusal.current = refused;
    if (!covered) reveal();
  }, [refused, covered, reveal]);
  const act = scriptAct({ first, trusted, run, away: unreached });
  const press = () => {
    if (first === undefined) return addAction();
    if (running) return void stop.run({ membershipId });
    runScript(first);
  };
  const others: MenuAction[] = [
    ...rest.map((name) => ({
      label: `Run ${name}`,
      disabled: !trusted || running,
      onSelect: () => runScript(name),
    })),
    ...(here ? [{ label: "Add action", disabled: false, onSelect: addAction }] : []),
  ];
  if (!offered) return null;
  const said = (
    <div className="code-details-said">
      {createFile && <div role="status">Create {COMMANDS_PATH} in this worktree.</div>}
      {run !== undefined && !run.running && (
        <>
          {run.failure !== null || (run.code !== null && run.code !== 0) ? (
            <div role="status">
              {run.failure === null
                ? `${run.name} failed (exit ${run.code})`
                : `${run.name} couldn't start`}
            </div>
          ) : null}
          {(run.output !== "" || run.failure !== null) && (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={showOutput}
                onClick={() => setShownOutput(showOutput ? undefined : run)}
              >
                Script output
              </Button>
              {showOutput && <pre className="code-script-output">{run.output || run.failure}</pre>}
            </>
          )}
        </>
      )}
      <ProblemNotice problem={start.problem ?? stop.problem ?? open.problem ?? openProblem} />
    </div>
  );
  const row = (
    <button
      type="button"
      className="code-details-press code-details-words"
      aria-busy={start.busy || undefined}
      disabled={act.off}
      onClick={press}
    >
      {act.label}
    </button>
  );
  return (
    <div className="code-details-row code-scripts">
      <span className="code-details-sign">
        <ChromeIcon name={running ? "close" : "play"} />
      </span>
      <Tooltip label={act.hint}>{row}</Tooltip>
      {first !== undefined && (
        <>
          <Button
            {...menu.button}
            size="xs"
            variant="ghost"
            className="code-details-chevron"
            aria-label="Script actions"
            active={menu.open}
            disabled={unreached}
            icon={<Icon name="chevronDown" />}
          />
          <ActionMenu menu={menu} label="Script actions" groups={[others]} />
        </>
      )}
      <Said>{said}</Said>
    </div>
  );
}
