// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/GitActionsControl.tsx
// The commit dialog: the worktree captured once, and that capture is what the
// commit holds (the picked files as they were shown), refused if any of it
// moved, with Read again. The message is the person's, a draft filling it only
// while it is empty. Git commits as the person's Git does: their hooks and
// signing run; past ten seconds the dialog says so, with Cancel.

import { useCall, useLive, useRead } from "@matter/sdk/window";
import {
  Button,
  FieldRow,
  ListState,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  TextAreaField,
  TextField,
} from "@matter/ui";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { gitService, type Look } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { MembershipId, RepositoryId, ThreadId } from "../../src/stored/ids.ts";
import { asksTrust, pickedAfter, shownPaths } from "./button.ts";
import { DialogFile } from "./DialogFile.tsx";
import { Running } from "./Running.tsx";

export const STILL_WAITING =
  "Still waiting on Git. A signing or hook prompt may be open in another window.";

type Committed = {
  readonly commit: string;
  readonly handed: string;
  readonly hookChanged: Look["files"];
};

export function CommitDialog({
  at,
  repository,
  onClose,
}: {
  at: { readonly threadId: ThreadId; readonly membershipId: MembershipId };
  repository: { readonly id: RepositoryId; readonly title: string };
  /** Closes it, saying what was committed, if anything. */
  onClose: (committed: Committed | null) => void;
}) {
  const heading = useId();
  const reading = useCall(gitService.look);
  const drafting = useCall(gitService.draftCommit);
  const push = useCall(gitService.push);
  const [pushAfter, setPushAfter] = useState(false);
  const trust = useCall(repositoriesService.trust);
  const [look, setLook] = useState<Look | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState("");
  const [typed, setTyped] = useState(false);
  const [onNewBranch, setOnNewBranch] = useState(false);
  const [newBranch, setNewBranch] = useState("");
  const [committing, setCommitting] = useState(false);
  const [failure, setFailure] = useState<{
    readonly _tag: string;
    readonly message: string;
    readonly guidance?: string;
    readonly output?: string;
  } | null>(null);
  const [done, setDone] = useState<Committed | null>(null);
  const waiting = useLive(gitService.stillWaiting, (ids) => ids.includes(at.membershipId));
  // Known untrusted (committing runs its hooks): asked before Commit, not after.
  const commandsTrust = useRead(repositoriesService.commandsTrust, { id: repository.id });
  const knownUntrusted = useLive(
    repositoriesService.repositories,
    (rows) => rows.find((row) => row.id === repository.id)?.trust._tag === "untrusted",
  );
  const untrusted =
    knownUntrusted && !(commandsTrust.kind === "ready" && commandsTrust.value?.trusted === true);
  const { run: read } = reading;
  const { run: draft } = drafting;

  /** The paths of the last capture, against which a new one keeps what was picked. */
  const seen = useRef<readonly string[] | null>(null);
  /** Shows a capture, keeping what was picked and the message. */
  const shownAnew = (now: Look) => {
    const paths = now.files.map((file) => file.path);
    const before = seen.current;
    seen.current = paths;
    setLook(now);
    if (
      before === null &&
      (now.branch === now.defaultBranch || now.branch === now.startBranch || now.branch === null)
    ) {
      setOnNewBranch(true);
      setNewBranch(now.newBranch ?? "");
    }
    setPicked((was) => (before === null ? new Set(paths) : pickedAfter(was, before, paths)));
  };
  /** Captures the worktree anew. */
  const readAgain = () =>
    void read(at).then((ran) => {
      if (!ran.ok) return;
      setFailure(null);
      shownAnew(ran.value);
    });
  /** After a commit on a new branch failed: where Git was left on that branch
   * (a hook refused the commit after the branch was made), the worktree is
   * shown as it is now, the failure still said, and the branch isn't asked
   * for again. Anywhere else the capture stays, for the stale gate. */
  const afterNewBranch = (asked: string, was: string | null) =>
    void read(at).then((ran) => {
      if (!ran.ok || ran.value.branch !== asked || ran.value.branch === was) return;
      shownAnew(ran.value);
      setOnNewBranch(false);
      setNewBranch("");
    });
  // Captured once as it opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, as the dialog opens
  useEffect(readAgain, []);

  // Drafted once, from the first capture's files, filling the message only while it is empty.
  const asked = useRef(false);
  useEffect(() => {
    if (look === null || asked.current) return;
    const [one, ...rest] = shownPaths(look.files);
    if (one === undefined) return;
    asked.current = true;
    void draft({
      threadId: at.threadId,
      membershipId: at.membershipId,
      shown: { head: look.head, branch: look.branch, tree: look.tree, files: [one, ...rest] },
    }).then((ran) => {
      if (ran.ok && ran.value !== null) {
        const text = ran.value;
        setMessage((now) => (now === "" ? text : now));
      }
    });
  }, [look, draft, at.threadId, at.membershipId]);

  const files = look?.files ?? [];
  const { threadId, membershipId } = at;
  // Kept while the person types, or every key draws every file again.
  const rows = useMemo(
    () =>
      look?.files.map((file) => (
        <DialogFile
          key={file.path}
          at={{ threadId, membershipId }}
          from={look.head}
          to={look.tree}
          file={file}
          picked={picked.has(file.path)}
          disabled={committing}
          onPick={(on) =>
            setPicked((was) => {
              const next = new Set(was);
              if (on) next.add(file.path);
              else next.delete(file.path);
              return next;
            })
          }
        />
      )),
    [look, picked, committing, threadId, membershipId],
  );
  const chosen = files.filter((file) => picked.has(file.path));
  const [one, ...rest] = shownPaths(chosen);
  const branchRefused =
    failure?._tag === "COMMIT_ON_DEFAULT_BRANCH" || failure?._tag === "COMMIT_DETACHED";
  const ready =
    look !== null &&
    one !== undefined &&
    message.trim() !== "" &&
    (!(onNewBranch || branchRefused) || newBranch.trim() !== "") &&
    // A capture on its way (after a failed commit on a new branch) is what
    // the next commit holds: it waits for it.
    !reading.busy &&
    !committing &&
    !trust.busy;
  const commit = async (andPush: boolean) => {
    if (!ready) return;
    if (untrusted || (failure !== null && asksTrust(failure._tag))) {
      const ran = await trust.run({ id: repository.id });
      if (!ran.ok) return;
    }
    setPushAfter(andPush);
    setFailure(null);
    setCommitting(true);
  };
  const close = () => onClose(done);

  if (done !== null)
    return (
      <ModalBackdrop onClose={close} label="Close" dismissible={!push.busy}>
        <ModalPanel
          width="medium"
          aria-labelledby={heading}
          className="code-git-dialog code-commit-dialog"
        >
          <h2 id={heading}>Committed</h2>
          {push.busy && <ListState tone="loading">Pushing the committed changes…</ListState>}
          {push.busy && waiting && <p className="code-hint">{STILL_WAITING}</p>}
          <ProblemNotice problem={push.problem} />
          {push.problem && (
            <Button
              busy={push.busy}
              onClick={() =>
                void push.run({ ...at, head: done.commit }).then((ran) => {
                  if (ran.ok) onClose(done);
                })
              }
            >
              Push committed changes
            </Button>
          )}
          {done.hookChanged.length > 0 && (
            <p className="code-hint">
              A hook changed {done.hookChanged.length}{" "}
              {done.hookChanged.length === 1 ? "file" : "files"}:
            </p>
          )}
          <div className="code-git-files">
            {done.hookChanged.map((file) => (
              <DialogFile key={file.path} at={at} from={done.handed} to={done.commit} file={file} />
            ))}
          </div>
          <div className="code-actions code-git-footer">
            {/* Closing ends the push, as leaving a component ends its call. */}
            <Button variant={push.busy ? undefined : "primary"} onClick={close}>
              {push.busy ? "Cancel" : "Done"}
            </Button>
          </div>
        </ModalPanel>
      </ModalBackdrop>
    );

  return (
    <ModalBackdrop onClose={close} label="Close" dismissible={!committing}>
      <ModalPanel
        as="form"
        width="medium"
        aria-labelledby={heading}
        className="code-git-dialog code-commit-dialog"
        onSubmit={async (event) => {
          event.preventDefault();
          await commit(false);
        }}
      >
        <h2 id={heading}>Commit to {repository.title}</h2>
        <ProblemNotice problem={reading.problem} />
        {look === null && reading.busy && (
          <ListState tone="loading">Reading the changes…</ListState>
        )}
        {look !== null && files.length === 0 && <ListState>Nothing to commit.</ListState>}
        {look !== null && (
          <dl className="code-git-summary">
            <dt>Branch</dt>
            <dd title={look.branch ?? undefined}>{look.branch ?? "Detached HEAD"}</dd>
          </dl>
        )}
        {look !== null && files.length > 0 && (
          // The files list outside the fieldset: a file's diff part is a size
          // container, which Chromium sometimes leaves unlaid out inside one
          // (`ui/diff/diff.css`). Its boxes are disabled while committing instead.
          <div className="code-git-files">{rows}</div>
        )}
        {look !== null && files.length > 0 && (
          <fieldset className="code-git-dialog-body" disabled={committing}>
            <FieldRow label="Message">
              <TextAreaField
                rows={5}
                value={message}
                placeholder={
                  drafting.busy && !typed ? "Drafting a message…" : "What this commit does"
                }
                onChange={(event) => {
                  setTyped(true);
                  setMessage(event.target.value);
                }}
              />
            </FieldRow>
            <label className="code-git-new-branch">
              <input
                type="checkbox"
                className="matter-checkbox"
                checked={onNewBranch || branchRefused}
                onChange={(event) => setOnNewBranch(event.target.checked)}
              />
              Commit on a new branch
            </label>
            {(onNewBranch || branchRefused) && (
              <TextField
                aria-label="New branch"
                value={newBranch}
                placeholder="code/the-change"
                onChange={(event) => {
                  setOnNewBranch(true);
                  setNewBranch(event.target.value);
                }}
              />
            )}
          </fieldset>
        )}
        {failure !== null && (
          <div className="code-git-failure">
            <ProblemNotice problem={failure} />
            {failure.output !== undefined && failure.output !== "" && (
              <pre className="code-git-output">{failure.output}</pre>
            )}
          </div>
        )}
        <ProblemNotice problem={trust.problem?.code === "DECLINED" ? undefined : trust.problem} />
        {committing && look !== null && one !== undefined && (
          <Running
            method={gitService.commit}
            input={{
              ...at,
              shown: {
                head: look.head,
                branch: look.branch,
                tree: look.tree,
                files: [one, ...rest],
              },
              message: message.trim(),
              ...(onNewBranch || branchRefused ? { newBranch: newBranch.trim() } : {}),
            }}
            onEnd={(ran) => {
              setCommitting(false);
              if (ran.ok) {
                if (pushAfter) {
                  setDone(ran.value);
                  void push.run({ ...at, head: ran.value.commit }).then((pushed) => {
                    if (pushed.ok && ran.value.hookChanged.length === 0) onClose(ran.value);
                  });
                } else if (ran.value.hookChanged.length === 0) onClose(ran.value);
                else setDone(ran.value);
              } else if (ran.problem !== undefined) {
                setFailure(ran.problem);
                if (onNewBranch || branchRefused) afterNewBranch(newBranch.trim(), look.branch);
              }
            }}
          />
        )}
        {committing && waiting && <p className="code-hint">{STILL_WAITING}</p>}
        <div className="code-actions code-git-footer">
          {failure?._tag === "COMMIT_STALE" && (
            <Button busy={reading.busy} onClick={readAgain}>
              Read again
            </Button>
          )}
          <Button onClick={committing ? () => setCommitting(false) : close}>Cancel</Button>
          <Button
            type="submit"
            variant={look?.remote ? undefined : "primary"}
            busy={committing || trust.busy}
            disabled={!ready}
          >
            {failure?._tag === "COMMIT_FAILED"
              ? "Try again"
              : chosen.length === files.length || files.length === 0
                ? "Commit"
                : `Commit ${chosen.length} of ${files.length}`}
          </Button>
          {look?.remote && (
            <Button
              variant="primary"
              disabled={!ready}
              busy={committing || trust.busy}
              onClick={() => void commit(true)}
            >
              Commit and push
            </Button>
          )}
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
