// Settings → Storage: the cleanup rules, the last run and Clean up now (T3's
// Storage page, with Code's two rules: settling already does T3's others).
// "Clean up now" where T3 says "Delete now": Worktrees' Delete now removes
// one kept worktree changes and all, a different act.
import type { QuarkViewProps } from "@matter/sdk/window";
import { useCall, useLive } from "@matter/sdk/window";
import {
  Button,
  MenuField,
  ProblemNotice,
  SettingRow,
  SettingsCard,
  Switch,
  useNow,
} from "@matter/ui";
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
  return (
    <SettingsCard
      title="Last run"
      action={
        <Button size="sm" busy={run.busy} onClick={() => void run.run()}>
          Clean up now
        </Button>
      }
    >
      <p className="code-cleanup-last" role="status">
        {lastRunWords(report, now)}
      </p>
      <ProblemNotice problem={run.problem} />
      {report !== null && report.entries.length > 0 && (
        <details className="code-cleanup-details">
          <summary>Details</summary>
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
      )}
    </SettingsCard>
  );
}

export function Storage() {
  const rules = useLive(threadsService.storageRules);
  const set = useCall(threadsService.setStorageRules);
  const save = (next: StorageRules) => void set.run({ rules: next });
  return (
    <>
      <SettingsCard>
        <SettingRow
          name="Delete merged subagent worktrees"
          description="Once merged into its thread's branch and quiet for an hour. A new message makes it again."
          {...(set.problem === undefined ? {} : { note: set.problem.message })}
        >
          <Switch
            label="Delete merged subagent worktrees"
            checked={rules.mergedCopies}
            onChange={(on) => save({ ...rules, mergedCopies: on })}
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
            onChange={(choice) => save({ ...rules, keptAfterDays: daysOf(choice) })}
          />
        </SettingRow>
        <SettingRow name="Keep a worktree with" description={keepWords(rules.keepWhen)}>
          <MenuField
            size="sm"
            label="Keep a worktree with"
            disabled={rules.keptAfterDays === null}
            value={rules.keepWhen}
            options={KEEP_CHOICES}
            onChange={(keepWhen) => save({ ...rules, keepWhen })}
          />
        </SettingRow>
      </SettingsCard>
      <p className="code-cleanup-hint">
        Settling removes a thread's clean worktrees, and Delete thread removes all of them. Branches
        and thread history are kept.
      </p>
      <LastRun />
    </>
  );
}

export function StorageSettings(_: QuarkViewProps) {
  return <Storage />;
}
