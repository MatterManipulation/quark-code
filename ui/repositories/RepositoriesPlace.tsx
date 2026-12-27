// Code's clones: add one by its address or make a new one, see each one's
// state, and repair a failing one.

import { problemOf } from "@matter/sdk";
import type { PlaceProps } from "@matter/sdk/window";
import { useCall, useCommand, useHere, useLive, useNavigate } from "@matter/sdk/window";
import { Button, Icon, ListState, ProblemNotice, TextField, Tooltip } from "@matter/ui";
import { Suspense, useContext, useEffect, useId, useRef, useState } from "react";
import { repositoriesService } from "../../src/repositories/service.ts";
import { commands } from "../../src/service.ts";
import { ClientContext } from "../client.ts";
import { Frame } from "../Frame.tsx";
import type { views } from "../views.ts";
import { additionOf } from "./add-state.ts";
import { RepositoryRow } from "./RepositoryRow.tsx";
import { matching } from "./repository-state.ts";

/** How many repositories there are before a search earns its place. */
const SEARCH_FROM = 8;

/** One field: an address is cloned, a plain name makes a new repository. */
export function Add() {
  const clone = useCall(repositoriesService.clone);
  const create = useCall(repositoriesService.create);
  const client = useContext(ClientContext);
  const here = useHere();
  const [text, setText] = useState("");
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
  const add = async (value: string, folder = false) => {
    const request = additionOf(value);
    const answer = await (folder || request.cloning
      ? clone.run({ source: value })
      : create.run({ title: request.entry }));
    if (answer.ok && present.current)
      setText((current) => (current.trim() === value ? "" : current));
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
      aria-labelledby="code-add"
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
      <h2 id="code-add">Add a repository</h2>
      <form
        className="code-form code-form-two"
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
          size="sm"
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
              size="sm"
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
      <ProblemNotice problem={pickerProblem ?? (cloning ? clone.problem : create.problem)} />
    </section>
  );
}

export function RepositoriesPlace(props: PlaceProps<typeof views, "repositories">) {
  const navigate = useNavigate<typeof views>();
  const [query, setQuery] = useState("");
  return (
    <ClientContext value={props.client}>
      <Frame
        at={{ place: "repositories" }}
        navigate={navigate}
        head={
          <>
            <h2 id="code-repositories">Repositories</h2>
            <Suspense fallback={null}>
              <Search query={query} setQuery={setQuery} />
            </Suspense>
          </>
        }
      >
        <RepositoriesPage {...props} query={query} />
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
      className="code-head-end"
      aria-label="Search repositories"
      placeholder="Search"
      value={query}
      onChange={(event) => setQuery(event.target.value)}
    />
  ) : null;
}

function RepositoriesPage({
  client,
  params,
  query,
}: PlaceProps<typeof views, "repositories"> & { query: string }) {
  const navigate = useNavigate<typeof views>();
  const rows = useLive(repositoriesService.repositories);
  const shown = matching(rows, query);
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
  return (
    <>
      <Add />
      <section aria-labelledby="code-repositories">
        <p className="code-hint">
          Code works in its own copy. Push sends commits to the source you added.
        </p>
        {rows.length > 0 &&
          (shown.length === 0 ? (
            <ListState>No repository matches “{query.trim()}”.</ListState>
          ) : (
            <ul className="code-list" aria-label="Repositories">
              {shown.map((row) => (
                <RepositoryRow key={row.id} row={row} current={row.id === wanted} />
              ))}
            </ul>
          ))}
      </section>
    </>
  );
}
