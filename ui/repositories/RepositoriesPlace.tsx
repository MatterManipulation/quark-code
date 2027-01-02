// Code's clones: add one by its address or make a new one, see each one's
// state, and repair a failing one.

import { problemOf } from "@matter/sdk";
import type { PlaceProps } from "@matter/sdk/window";
import { useCall, useCommand, useHere, useLive, useNavigate } from "@matter/sdk/window";
import {
  Button,
  Icon,
  ListState,
  ModalBackdrop,
  ProblemNotice,
  SearchField,
  TextField,
  Tooltip,
  useCompact,
  useInHand,
  WindowDock,
} from "@matter/ui";
import {
  type Dispatch,
  type SetStateAction,
  Suspense,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { repositoriesService } from "../../src/repositories/service.ts";
import { commands } from "../../src/service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";
import type { Repository } from "../../src/stored/repositories.ts";
import { ClientContext } from "../client.ts";
import { Frame } from "../Frame.tsx";
import { HandSheet } from "../HandSheet.tsx";
import type { Asked } from "../thread/arrived.tsx";
import type { views } from "../views.ts";
import { additionOf } from "./add-state.ts";
import "./phone.css";
import { RepositoryRow } from "./RepositoryRow.tsx";
import { matching } from "./repository-state.ts";

/** How many repositories there are before a search earns its place. */
const SEARCH_FROM = 8;

/** What every add says of Code's copy, under the field in a phone's sheet. */
const COPY_WORDS = "Code works in its own copy. Push sends commits to the source you added.";

/** One field: an address is cloned, a plain name makes a new repository. In
 * a phone's sheet (`sheet`) the sheet names it, its controls are a thumb's
 * size, and an add that starts closes it (`onAdded`). */
export function Add({
  sheet = false,
  onAdded,
  onBusy,
  draft,
}: {
  sheet?: boolean;
  onAdded?: () => void;
  /** Whether a folder is being chosen or an add is under way: a sheet holds open meanwhile. */
  onBusy?: (busy: boolean) => void;
  /** The words typed, held by the page so a sheet closed and opened again keeps them. */
  draft?: readonly [string, Dispatch<SetStateAction<string>>];
} = {}) {
  const clone = useCall(repositoriesService.clone);
  const create = useCall(repositoriesService.create);
  const client = useContext(ClientContext);
  const here = useHere();
  const own = useState("");
  const [text, setText] = draft ?? own;
  const [choosing, setChoosing] = useState(false);
  const [pickerProblem, setPickerProblem] = useState<{ message: string; guidance?: string }>();
  const acting = useRef(false);
  const present = useRef(true);
  useEffect(() => {
    present.current = true;
    return () => {
      present.current = false;
    };
  }, []);
  const hintId = useId();
  const field = useRef<HTMLInputElement>(null);
  useCommand(commands.addRepository, () => field.current?.focus());
  const { entry, cloning, refused, hint } = additionOf(text);
  const busy = choosing || clone.busy || create.busy;
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  const add = async (value: string, folder = false) => {
    const request = additionOf(value);
    const answer = await (folder || request.cloning
      ? clone.run({ source: value })
      : create.run({ title: request.entry }));
    if (answer.ok && present.current) {
      setText((current) => (current.trim() === value ? "" : current));
      onAdded?.();
    }
  };
  const choose = async () => {
    if (!client || acting.current || busy) return;
    acting.current = true;
    setChoosing(true);
    setPickerProblem(undefined);
    try {
      const picked = await client.pickDirectory("Choose a repository folder");
      if (picked && present.current) {
        setText(picked);
        await add(picked, true);
      }
    } catch (error) {
      // Matter's own refusal says what happened and where to do it (on
      // another computer, its own chooser lists that computer's folders).
      if (present.current) setPickerProblem(problemOf(error));
    } finally {
      acting.current = false;
      if (present.current) setChoosing(false);
    }
  };
  return (
    <section
      aria-labelledby={sheet ? undefined : "code-add"}
      className={sheet ? "code-add-sheet" : undefined}
      onDragOver={(event) => {
        if (!busy && [...event.dataTransfer.items].some((item) => item.kind === "file"))
          event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (acting.current || busy || !client || event.dataTransfer.files.length === 0) return;
        // A clone is one folder's: several dropped at once add none.
        if (event.dataTransfer.files.length > 1) {
          setPickerProblem({ message: "Drop one folder at a time." });
          return;
        }
        const file = event.dataTransfer.files[0];
        const path = file && client.pathOf(file);
        // No path: at the computer, Matter couldn't read it; on a window of
        // a computer the person isn't at, whose folders aren't this device's,
        // its chooser is offered.
        if (!path) {
          if (!here) return void choose();
          setPickerProblem({
            message: "Matter couldn't read that folder's path.",
            guidance: "Choose a folder instead.",
          });
          return;
        }
        acting.current = true;
        setPickerProblem(undefined);
        setText(path);
        void add(path, true).finally(() => {
          acting.current = false;
        });
      }}
    >
      {!sheet && <h2 id="code-add">Add a repository</h2>}
      <form
        className="code-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (acting.current || busy || entry === "" || refused) return;
          acting.current = true;
          setPickerProblem(undefined);
          void add(entry).finally(() => {
            acting.current = false;
          });
        }}
      >
        <TextField
          ref={field}
          aria-label="Repository address, folder or new name"
          aria-describedby={hintId}
          size={sheet ? "md" : "sm"}
          // The sheet's dialog puts the focus here first, and back on + after.
          {...(sheet ? { "data-modal-initial-focus": "" } : {})}
          mono={cloning}
          disabled={busy}
          invalid={refused}
          value={text}
          placeholder="Repository address, folder or new name"
          onChange={(event) => setText(event.target.value)}
        />
        <div className="code-actions">
          <Tooltip label="Choose a folder">
            <Button
              {...(sheet ? {} : { size: "sm" as const })}
              icon={<Icon name="folder" />}
              aria-label="Choose a folder"
              busy={choosing}
              disabled={clone.busy || create.busy}
              onClick={() => void choose()}
            />
          </Tooltip>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={choosing || entry === "" || refused}
          >
            Add
          </Button>
        </div>
      </form>
      <p className="code-hint" id={hintId} aria-live="polite">
        {hint}
      </p>
      {sheet && <p className="code-hint">{COPY_WORDS}</p>}
      <ProblemNotice problem={pickerProblem ?? (cloning ? clone.problem : create.problem)} />
    </section>
  );
}

/** What the rows read, besides the list's. */
const ASKS: Asked = [repositoriesService.syncRecords, repositoriesService.progress];

export function RepositoriesPlace(props: PlaceProps<typeof views, "repositories">) {
  const compact = useCompact();
  const [query, setQuery] = useState("");
  return (
    <ClientContext value={props.client}>
      <Frame
        name="Repositories"
        asks={ASKS}
        // A phone has no title or head: the search and Add are at the thumb.
        head={
          compact ? undefined : (
            <>
              <h2 id="code-repositories">Repositories</h2>
              <Suspense fallback={null}>
                <Search query={query} setQuery={setQuery} />
              </Suspense>
            </>
          )
        }
      >
        {compact ? (
          <PhonePage {...props} query={query} setQuery={setQuery} />
        ) : (
          <RepositoriesPage {...props} query={query} />
        )}
      </Frame>
    </ClientContext>
  );
}

/** At the head's end, once there are enough repositories to look for one. */
function Search({ query, setQuery }: { query: string; setQuery(query: string): void }) {
  const rows = useLive(repositoriesService.repositories);
  return rows.length >= SEARCH_FROM ? (
    <TextField
      type="search"
      size="sm"
      className="code-head-search"
      aria-label="Search repositories"
      placeholder="Search"
      value={query}
      onChange={(event) => setQuery(event.target.value)}
    />
  ) : null;
}

/** What the page does wherever it is: brings the row asked for into view,
 * and goes on to Connections when a link asks for them. */
function useAsked({ client, params }: PlaceProps<typeof views, "repositories">) {
  const navigate = useNavigate<typeof views>();
  const rows = useLive(repositoriesService.repositories);
  const wanted = params.repository;
  const there = wanted !== undefined && rows.some((row) => row.id === wanted);
  useEffect(() => {
    if (there)
      document.getElementById(`repository-${wanted}`)?.scrollIntoView({ block: "nearest" });
  }, [wanted, there]);
  const toConnections = params.connections === true;
  useEffect(() => {
    if (!toConnections) return;
    navigate("repositories", wanted === undefined ? {} : { repository: wanted });
    client.openSettings("connections");
  }, [toConnections, client, navigate, wanted]);
  return { rows, wanted };
}

/** The rows, or why none show. */
function Rows({
  rows,
  query,
  wanted,
}: {
  rows: readonly Repository[];
  query: string;
  wanted: RepositoryId | undefined;
}) {
  const shown = matching(rows, query);
  return shown.length === 0 ? (
    <ListState>No repository matches “{query.trim()}”.</ListState>
  ) : (
    <ul className="code-list" aria-label="Repositories">
      {shown.map((row) => (
        <RepositoryRow key={row.id} row={row} current={row.id === wanted} />
      ))}
    </ul>
  );
}

function RepositoriesPage(props: PlaceProps<typeof views, "repositories"> & { query: string }) {
  const { rows, wanted } = useAsked(props);
  return (
    <>
      <p className="code-hint">{COPY_WORDS}</p>
      <Add />
      <section aria-labelledby="code-repositories">
        {rows.length > 0 && <Rows rows={rows} query={props.query} wanted={wanted} />}
      </section>
    </>
  );
}

/** Add a repository's command, while nothing else on a phone answers it. */
function OpensOnCommand({ open }: { open: () => void }) {
  useCommand(commands.addRepository, open);
  return null;
}

/** On a phone: the list alone, the search and Add a repository's sign in
 * the dock; adding is a sheet. With none yet, adding is the page. */
function PhonePage(
  props: PlaceProps<typeof views, "repositories"> & {
    query: string;
    setQuery(query: string): void;
  },
) {
  const { rows, wanted } = useAsked(props);
  const hand = useInHand();
  const [adding, setAdding] = useState(false);
  // What was typed stays when the sheet closes, until an add starts.
  const draft = useState("");
  const open = () => setAdding(true);
  return (
    <div className="code-repos" data-phone>
      {!adding && <OpensOnCommand open={open} />}
      <WindowDock
        label="Search repositories"
        lead={{ label: "Add a repository", icon: "add", onSelect: open }}
      >
        <SearchField
          variant="quiet"
          label="Search repositories"
          placeholder="Search repositories"
          value={props.query}
          onValue={props.setQuery}
        />
      </WindowDock>
      {rows.length === 0 && hand ? (
        <p className="code-hand-none">The repositories you add show here.</p>
      ) : rows.length === 0 ? (
        <div className="code-repos-none">
          <ListState>No repositories yet. Add one to start threads in it.</ListState>
          <Button variant="primary" onClick={open}>
            Add a repository
          </Button>
        </div>
      ) : (
        <Rows rows={rows} query={props.query} wanted={wanted} />
      )}
      {adding && <AddSheet close={() => setAdding(false)} draft={draft} />}
    </div>
  );
}

/** Add a repository on a phone: a sheet from the bottom over Matter's scrim,
 * as the pull request's details sheet is; Escape, Back and a press outside
 * close it. */
function AddSheet({
  close,
  draft,
}: {
  close: () => void;
  draft: readonly [string, Dispatch<SetStateAction<string>>];
}) {
  const heading = useId();
  // Choosing a folder or adding, it holds open: what comes back is said in it.
  const [busy, setBusy] = useState(false);
  const hand = useInHand();
  const add = <Add sheet onAdded={close} onBusy={setBusy} draft={draft} />;
  if (hand)
    return (
      <HandSheet title="Add a repository" close={close} held={busy}>
        {add}
      </HandSheet>
    );
  return (
    <ModalBackdrop onClose={close} label="Close Add a repository" dismissible={!busy}>
      <div
        className="code-details code-add-sheet-frame"
        data-mode="sheet"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && !busy) close();
        }}
      >
        <div
          className="code-details-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby={heading}
        >
          <div className="code-details-grab" aria-hidden="true" />
          <div className="code-details-head">
            <h2 id={heading} className="code-details-title">
              Add a repository
            </h2>
            <Button
              variant="ghost"
              icon={<Icon name="close" />}
              aria-label="Close Add a repository"
              disabled={busy}
              onClick={close}
            />
          </div>
          {add}
        </div>
      </div>
    </ModalBackdrop>
  );
}
