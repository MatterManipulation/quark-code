// Open in, a row of the thread's details card, as T3's Open in picker: the
// person's Editor (Code's setting) where it is found, else the first editor
// found on this computer, is the row's own press ("Open in VS Code"), and its
// menu lists every editor found when it opens, the system's
// file manager, each repository's page on its host, and the worktree's
// preview page where its trusted code.json names one. What opens is the
// worktree the card has chosen, else the thread's folder. The editors found,
// the file manager and the preview open on the thread's computer's own
// screen, so they are offered only to the person at it (`useHere`). Away from
// it, as T3's picker does, Open in offers the editors with a link that opens
// the folder over SSH in an editor on the person's own computer (`remote.ts`),
// then the repositories' pages; on a phone, the pages alone, and it isn't
// drawn without one.
import { problemOf } from "@matter/sdk";
import type { QuarkClient } from "@matter/sdk/window";
import {
  useCall,
  useCommand,
  useComputer,
  useHere,
  useLive,
  useRead,
  useSetting,
} from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  Icon,
  type MenuAction,
  ProblemNotice,
  Tooltip,
  useActionMenu,
} from "@matter/ui";
import * as Option from "effect/Option";
import { useState } from "react";
import { LINKED_EDITORS, remoteOpenUrl } from "../../src/around/remote-links.ts";
import { openInService } from "../../src/around/service.ts";
import { hostRepoOf } from "../../src/domain/hosts/repo.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { commands, settings } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { hasPlace } from "../acts/place.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { useDetailsReveal } from "../details/reveal.ts";
import { useChosen } from "../git/chosen.ts";
import { shortcutHint } from "../shortcut-hint.ts";
import { linkedEditorOf, onPhone } from "./remote.tsx";
import "./open-in.css";

/** How the last try went, when it failed. */
type Problem = { readonly message: string; readonly guidance?: string };

export function OpenIn({
  thread,
  client,
  shown,
}: {
  thread: Thread;
  client: QuarkClient;
  /** The card is on screen: its editors are looked for. */
  shown: boolean;
}) {
  const reveal = useDetailsReveal();
  const menu = useActionMenu();
  const here = useHere();
  const at = useComputer();
  const unreached = at?.reached === false;
  // Its keys open the card and its menu, as the keyboard does.
  useCommand(commands.openIn, () => {
    reveal();
    if (!menu.open) requestAnimationFrame(() => menu.button.ref.current?.click());
  });
  // A repository on one of the hosts has a page there, which opens anywhere.
  const paged = useLive(repositoriesService.repositories, (rows) =>
    rows.some(
      ({ id, source }) =>
        thread.repositories.some((each) => each.repositoryId === id) &&
        source._tag === "remote" &&
        Option.isSome(hostRepoOf(source.url)),
    ),
  );
  const threadId = thread.id;
  const membershipId = useChosen(thread).membership?.id ?? null;
  // Away, an editor here opens it over SSH; on a phone only a repository's page opens.
  const linked = !here && !onPhone();
  const offered = hasPlace(thread) && (here || linked || paged);
  // Looked for while the card shows, and again each time the menu opens:
  // an app installed meanwhile is offered.
  const found = useRead(
    openInService.targets,
    offered && (shown || menu.open) ? { threadId, membershipId } : undefined,
  );
  const open = useCall(openInService.openInEditor);
  const [editor] = useSetting(settings.editor);
  const [problem, setProblem] = useState<Problem>();
  /** Shows how a try went: its problem, or none once one worked. */
  const tried = (attempt: Promise<unknown>) => {
    setProblem(undefined);
    attempt.catch((error: unknown) => setProblem(problemOf(error)));
  };
  const ready = found.kind === "ready" ? found.value : undefined;
  // Away, where an editor here reaches the thread's computer, if it says.
  const reached = linked ? (ready?.reached ?? null) : null;
  const editors =
    ready === undefined ? [] : here ? ready.editors : reached === null ? [] : LINKED_EDITORS;
  const computer = at?.name ?? "the thread's computer";
  const inEditor = (editor: { readonly id: string }) => {
    if (here)
      return void open.run({ threadId, membershipId, editor: editor.id }).then((ran) => {
        setProblem(ran.ok || ran.problem === undefined ? undefined : ran.problem);
      });
    const url =
      reached === null || ready === undefined
        ? undefined
        : remoteOpenUrl({ editor: editor.id, ...reached, path: ready.folder });
    if (url !== undefined) tried(client.openExternal(url));
  };
  const entries: MenuAction[] =
    found.kind === "failed"
      ? [{ label: found.problem.message, disabled: true, onSelect: () => {} }]
      : ready === undefined
        ? [{ label: "Looking for apps…", disabled: true, onSelect: () => {} }]
        : [
            ...editors.map((editor) => ({ label: editor.name, onSelect: () => inEditor(editor) })),
            ...(here
              ? [{ label: ready.files, onSelect: () => tried(client.openPath(ready.folder)) }]
              : []),
            ...ready.pages.map((page) => ({
              label: ready.pages.length > 1 ? `${page.repository} on ${page.host}` : page.host,
              onSelect: () => tried(client.openExternal(page.url)),
            })),
            ...(ready.preview === null || !here
              ? []
              : [
                  {
                    label: "Preview",
                    onSelect: () => tried(client.openExternal(ready.preview ?? "")),
                  },
                ]),
            // T3's words for a link's need, and for a computer that says no name.
            ...(!linked
              ? []
              : [
                  {
                    label:
                      reached === null
                        ? `No SSH route to ${computer}`
                        : `Opens over SSH. Needs your key on ${computer}`,
                    disabled: true,
                    onSelect: () => {},
                  },
                ]),
          ];
  if (!offered) return null;
  // The row's own press: the person's editor, else the first found (away, VS
  // Code, T3's fallback), else the first place there is.
  const first = here
    ? (editors.find((each) => each.id === editor) ?? editors[0])
    : editors.length === 0
      ? undefined
      : linkedEditorOf(editor);
  const page = ready?.pages[0];
  const own =
    first !== undefined
      ? { words: `Open in ${first.name}`, press: () => inEditor(first) }
      : page !== undefined && !here
        ? { words: `Open on ${page.host}`, press: () => tried(client.openExternal(page.url)) }
        : null;
  return (
    <div className="code-details-row code-open-in">
      <span className="code-details-sign">
        <ChromeIcon name="open" />
      </span>
      {own === null ? (
        <span className="code-details-words code-details-quiet">
          {found.kind === "failed"
            ? "Open in"
            : ready === undefined
              ? "Looking for apps…"
              : "Open in"}
        </span>
      ) : (
        <button
          type="button"
          className="code-details-press code-details-words"
          disabled={unreached || open.busy}
          onClick={own.press}
        >
          {own.words}
        </button>
      )}
      <Tooltip label={shortcutHint("Open in", commands.openIn)}>
        <Button
          {...menu.button}
          size="xs"
          variant="ghost"
          className="code-details-chevron"
          icon={<Icon name="chevronDown" />}
          active={menu.open}
          aria-label="Open in"
          disabled={unreached}
          onClick={(event) => {
            if (!menu.open) found.again();
            menu.button.onClick(event);
          }}
        />
      </Tooltip>
      <ActionMenu menu={menu} label="Open in" groups={[entries]} />
      <ProblemNotice problem={problem} className="code-details-problem" />
    </div>
  );
}
