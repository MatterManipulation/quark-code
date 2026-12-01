# Repository setup

Put `.matter/code.json` on the repository’s default branch. Code offers its
exact commands in Review commands… before running them. Review extra Git
settings in Review its Git settings… too.

- `setup` runs for each new worktree; `waitForSetup` holds its first message until setup succeeds.
- `teardown` runs before a worktree is removed; `settle` runs when its thread settles.
- `submodules` checks out submodules not set up yet.
- `preview` adds a dev-server page to Open in.

The published shape is [schemas/code.json](../schemas/code.json). Try again
retries a failed setup. Ignored files named in `.worktreeinclude`, such as
`.env`, are copied from Code’s clone into new worktrees; use Open folder on
Repositories to put them there.
