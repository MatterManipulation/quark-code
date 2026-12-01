# Code domain contracts

Callers resolve a thread's stored worktree before passing it to the domain.
Reviewed revisions never carry a folder; they are Git object IDs.

Watch owns whether a wake is in flight. Its driver persists a step before
sending its wake, then reports Busy and Idle from the agent's lifecycle.
A crash between storing and sending loses that wake. Restart never replays it.
Only completed reads supply timestamps; cached reads keep their original time.

Backend functions compose Effects. Promise boundaries each wrap one Node or
library call where it is made. Files, temporary restore writes and HTTP bodies
release their resources with their scope; expected refusals stay typed.

## What a caller owes

Each is a part of the domain nothing outside it calls yet; whoever binds it
owes this.

- **`Diffs`, `Commits`:** resolve the `Worktree` from the stored membership
  and pass it beside the `Comparison` or `Shown`, which carry object IDs and
  never a folder. Decode what comes from a window with the schemas in `diffs/shapes.ts`;
  the domain checks again. `Diffs.commit` takes an object ID: resolve a
  symbolic name first. A restore's target is a schema union of classes.
- **`Commits`' failures:** `COMMIT_STALE`, `REPOSITORY_UNTRUSTED` and
  `COMMIT_TIMED_OUT` carry `branch` as `COMMIT_FAILED` does: a commit on a new
  branch that failed left the worktree on it, and the window says so.
  `COMMIT_FAILED` carries no command: Code commits through an index of its
  own, so a commit typed in a terminal isn't the same operation.
- **`Pushes.push`:** resolve the `Worktree` from the stored membership and
  pass the `head` the button showed; the domain decodes it as an object ID
  and pushes that commit to the worktree's branch as it is when Git runs,
  never forced (no parameter can ask for it), never with a token of Code's:
  Git's own sign-in, `credential.interactive=false`, no terminal. Refused
  before Git starts: `PUSH_STALE` (HEAD moved or detached),
  `PUSH_ON_DEFAULT_BRANCH` (the default branch, or the one the worktree
  started from), `NO_REMOTE`, `PUSH_REDIRECTED` (the clone's own
  `remote.origin.url`, `pushurl`, `receivepack`, `mirror` or a `url.*`
  rewrite: in an untrusted clone Git's gate refuses first, in a trusted one
  this does), `REPOSITORY_UNTRUSTED` (the pre-push hook runs as the person's
  commit hooks do). By the remote, in its own words: `PUSH_DIVERGED` (the
  button then says Diverged; no retry, no force), `PUSH_REJECTED`; a pre-push
  hook that fails is `PUSH_FAILED` with its output, never read as Git's.
  `GIT_AUTH` is a sign-in that can't write: the window names the one command.
- **`Commits`' event:** `committed.handed` is the tree Code handed Git; a
  commit whose tree differs was changed by a hook, and the window shows how.
- **`PrLane.refresh`:** declare `PR_REFRESH_WAIT`: the host still answered
  the head a push replaced, or 64 unheld pull requests are in backoff; its
  `retryAt` says when to ask again. Held rows still answer their last status.
- **Watch's driver:** supply the completed read's `at`, the agent's Busy and
  Idle, and `TurnOn.busy`. Store, then send.
- **`RepositoryInUse.branches`** (Clone again refused): branches whose
  commits no remote has. The window names them, so the person saves or
  removes them knowingly.
- **`.worktreeinclude`:** the domain copies the ignored files it names from
  the clone. The person puts them there through **Open folder** on the
  Repositories page (`repositories.folder`); nothing lists which files those
  are. Once copying starts, its bounded sequence finishes before interruption
  releases its owner. The first copy refusal still stops the sequence.
- **`Git.version`:** probed once at start, a failed probe included. Nothing
  shows it yet.

## Not verified

Run on Linux with real Git and recorded host answers. Not run: macOS, live
GitHub, Bitbucket and `gh` (no push has reached a real host: pushes are to
local bare repositories), and a real Git 2.43 (its behaviour is tested by
turning the newer setting off).

A limit, not a gap to retry: `git commit` with nothing staged prints its
status, and that status looks into a repository nested in the worktree when
`.gitmodules` (a file in the worktree) says `ignore = none`, running the
nested repository's own filters. Code's commit reaches that path only when a
pre-commit hook the person trusted empties the commit (Code refuses an
unchanged tree before Git runs). Tried on Git 2.54, none stops it:
`--no-status`, `--untracked-files=no`, `-c status.submoduleSummary=false`,
`-c submodule.active=…`, `-c submodule.recurse=false`, `--porcelain`, and
`-c diff.ignoreSubmodules=all` (which `.gitmodules` overrides); `commit` has
no `--ignore-submodules`. Only `-c submodule.<name>.ignore=all` per name does,
and the names come from `.gitmodules`, which the agent writes.

On Windows nothing here has run. Known to need work or a look there:
`cmd.exe` quoting of setup and teardown commands (the SDK's command options
need verbatim arguments first); restores where Git converts line endings
(refused today, by design); `core.hooksPath=NUL`; failure messages outside
the C locale; ending a command's descendants and hiding its console; renames
of a file or a clone another program holds open; paths past 260 characters
and `cmd.exe`'s working folder; `git` and `gh` as `.cmd` shims; Credential
Manager's expired-login behaviour; taking a port exclusively.
