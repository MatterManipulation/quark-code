// Create PR: a title and body drafted from the branch's commits (following the
// repository's template where the person said to), theirs to edit before
// anything is sent; Draft or Ready, as they last chose. The pull request goes
// from the branch as it was pushed into the default branch.
import { useCall, useSetting } from "@matter/sdk/window";
import {
  Button,
  FieldRow,
  ListState,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  Segmented,
  TextAreaField,
  TextField,
} from "@matter/ui";
import { useEffect, useId, useRef, useState } from "react";
import { gitService } from "../../src/git/service.ts";
import { settings } from "../../src/service.ts";
import type { MembershipId, ThreadId } from "../../src/stored/ids.ts";

export function PrDialog({
  at,
  head,
  currentHead,
  onClose,
}: {
  at: { readonly threadId: ThreadId; readonly membershipId: MembershipId };
  /** The commit the button showed pushed. */
  head: string;
  currentHead: string | null;
  /** Closes it, saying the pull request made or taken, if any. */
  onClose: (made: { readonly number: number; readonly made: boolean } | null) => void;
}) {
  const heading = useId();
  const drafting = useCall(gitService.draftPr);
  const subjectOf = useCall(gitService.prSubject);
  const create = useCall(gitService.createPr);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [summary, setSummary] = useState<{ branch?: string; base?: string; commits?: number }>({});
  /** No draft could be made: the person writes it, from the commit's subject. */
  const [undrafted, setUndrafted] = useState(false);
  /** The title Code put there, which a draft may still replace: not the person's. */
  const given = useRef("");
  const [kind, setKind] = useSetting(settings.prKind);
  const { run: draft } = drafting;
  // biome-ignore lint/correctness/useExhaustiveDependencies: drafted once, as the dialog opens
  useEffect(() => {
    // The commit's subject at once, for the person to keep or edit.
    void subjectOf.run(at).then((ran) => {
      if (!ran.ok) return;
      setTitle((now) => {
        if (now !== "") return now;
        given.current = ran.value;
        return ran.value;
      });
    });
    void draft(at).then((ran) => {
      if (!ran.ok) return setUndrafted(true);
      setSummary(ran.value);
      setUndrafted(!ran.value.drafted);
      setTitle((now) => (now === "" || now === given.current ? ran.value.title : now));
      setBody((now) => (now === "" ? ran.value.body : now));
    });
  }, []);
  const moved = currentHead !== head;
  const ready = title.trim() !== "" && !create.busy && !moved;
  return (
    <ModalBackdrop onClose={() => onClose(null)} label="Close" dismissible={!create.busy}>
      <ModalPanel
        as="form"
        width="medium"
        aria-labelledby={heading}
        className="code-git-dialog code-pr-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          void create
            .run({ ...at, head, title: title.trim(), body, draft: kind === "draft" })
            .then((ran) => {
              if (ran.ok) onClose(ran.value);
            });
        }}
      >
        <h2 id={heading}>Create a pull request</h2>
        <p className="code-hint">
          {summary.branch && summary.base
            ? `${summary.branch} → ${summary.base} · ${summary.commits ?? "…"} ${summary.commits === 1 ? "commit" : "commits"} · `
            : ""}
          Commit {head.slice(0, 7)}.
        </p>
        {moved && <p role="status">The branch changed; close and open this again.</p>}
        {drafting.busy && <ListState tone="loading">Drafting from the branch's commits…</ListState>}
        <ProblemNotice problem={drafting.problem} />
        {undrafted && !drafting.problem && (
          <p className="code-hint" role="status">
            No draft was available: the title is the commit's subject. Write the description
            yourself.
          </p>
        )}
        <fieldset className="code-git-dialog-body" disabled={create.busy}>
          <FieldRow label="Title">
            <TextField value={title} onChange={(event) => setTitle(event.target.value)} />
          </FieldRow>
          <FieldRow label="Description">
            <TextAreaField
              rows={10}
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </FieldRow>
          <Segmented<"draft" | "ready">
            label="Kind"
            value={kind}
            options={[
              { value: "ready", label: "Ready for review" },
              { value: "draft", label: "Draft" },
            ]}
            onChange={setKind}
          />
        </fieldset>
        <ProblemNotice problem={create.problem} />
        <div className="code-actions code-git-footer">
          <Button onClick={() => onClose(null)}>Cancel</Button>
          <Button type="submit" variant="primary" busy={create.busy} disabled={!ready}>
            Create pull request
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
