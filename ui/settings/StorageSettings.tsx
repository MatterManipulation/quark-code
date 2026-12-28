// Settings → Storage: the cleanup rules, the last run and Clean up now (T3's
// Storage page, with Code's two rules: settling already does T3's others).
// "Clean up now" where T3 says "Delete now": Worktrees' Delete now removes
// one kept worktree changes and all, a different act.
import type { QuarkViewProps } from "@matter/sdk/window";
import { useCall, useLive } from "@matter/sdk/window";
import {
  Button,
  Icon,
  MenuField,
  ProblemNotice,
  SettingRow,
  SettingsCard,
  Switch,
  useCompact,
  useNow,
} from "@matter/ui";
import { useEffect, useState } from "react";
import type { StorageRules } from "../../src/list/cleanup-rules.ts";
import { threadsService } from "../../src/threads/service.ts";
import { bytesWords } from "../worktrees/words.ts";
import {
  DAY_CHOICES,
  type DayChoice,
  dayChoiceOf,
  daysOf,
  KEEP_CHOICES,
  keepWords,
  lastRunWords,
} from "./storage-words.ts";

function LastRun() {
  const report = useLive(threadsService.cleanupReport);
  const run = useCall(threadsService.cleanUpNow);
  const now = useNow();
  // On a phone it ends the card, beside Details, rather than its title.
  const phone = useCompact();
  const clean = (
    <Button size="sm" className="code-cleanup-now" busy={run.busy} onClick={() => void run.run()}>
      Clean up now
    </Button>
  );
  const details = report !== null && report.entries.length > 0 && (
    <details className="code-cleanup-details">
      <summary>
        Details
        {phone && <Icon name="chevronDown" className="code-cleanup-chevron" />}
      </summary>
      <ul aria-label="What the last run did">
        {report.entries.map((entry, at) => (
          // Entries have no id of their own: a run's list is drawn whole.
          // biome-ignore lint/suspicious/noArrayIndexKey: a report is replaced, never reordered
          <li key={at}>
            <span className="code-cleanup-what">
              {[
                entry.title,
                entry.repository,
                entry.branch,
                entry.subagent === undefined ? "" : `Subagent · ${entry.subagent}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span className="code-cleanup-why">
              {entry.why}
              {entry.bytes === null ? "" : ` ${bytesWords(entry.bytes)}`}
            </span>
          </li>
        ))}
        {report.omitted > 0 && <li>{report.omitted} more.</li>}
      </ul>
    </details>
  );
  return (
    <SettingsCard title="Last run" action={phone ? undefined : clean}>
      <p className="code-cleanup-last" role="status">
        {lastRunWords(report, now)}
      </p>
      <ProblemNotice problem={run.problem} />
      {phone ? (
        <div className="code-cleanup-foot">
          {details}
          {clean}
        </div>
      ) : (
        details
      )}
    </SettingsCard>
  );
}

export function Storage() {
  const saved = useLive(threadsService.storageRules);
  // A change not saved yet is what the next change goes on from, so two
  // quick changes both land; each save is the whole rules, and the last wins.
  const [unsaved, setUnsaved] = useState<StorageRules | null>(null);
  useEffect(() => setUnsaved(null), [saved]);
  const rules = unsaved ?? saved;
  const set = useCall(threadsService.setStorageRules, { latest: true });
  // A phone says it after the last run, under everything cleanup does.
  const phone = useCompact();
  const hint = (
    <p className="code-cleanup-hint">Cleanup keeps every branch and every thread's conversation.</p>
  );
  const save = (change: Partial<StorageRules>) => {
    const next = { ...rules, ...change };
    setUnsaved(next);
    void set.run({ rules: next });
  };
  return (
    <>
      <SettingsCard>
        <SettingRow
          name="Delete merged subagent worktrees"
          description="Once merged into its thread's branch, with the thread quiet an hour and no uncommitted changes or commits on no branch. A new message makes it again."
          {...(set.problem === undefined ? {} : { note: set.problem.message })}
        >
          <Switch
            label="Delete merged subagent worktrees"
            checked={rules.mergedCopies}
            onChange={(on) => save({ mergedCopies: on })}
          />
        </SettingRow>
        <SettingRow
          name="Delete kept worktrees"
          description="Worktrees that settling kept, this long after their thread settled."
        >
          <MenuField<DayChoice>
            size="sm"
            label="Delete kept worktrees"
            value={dayChoiceOf(rules.keptAfterDays)}
            options={DAY_CHOICES}
            onChange={(choice) => save({ keptAfterDays: daysOf(choice) })}
          />
        </SettingRow>
        <SettingRow name="Keep a worktree with" description={keepWords(rules.keepWhen)}>
          <MenuField
            size="sm"
            label="Keep a worktree with"
            disabled={rules.keptAfterDays === null}
            value={rules.keepWhen}
            options={KEEP_CHOICES}
            onChange={(keepWhen) => save({ keepWhen })}
          />
        </SettingRow>
      </SettingsCard>
      {!phone && hint}
      <LastRun />
      {phone && hint}
    </>
  );
}

export function StorageSettings(_: QuarkViewProps) {
  return <Storage />;
}
