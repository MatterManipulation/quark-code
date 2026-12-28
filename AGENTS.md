# Code

Code's own clones of Git repositories and coding-agent threads in worktrees. Code, types, Biome, and tests are the reference.

- **No agent-facing prose docs:** do not create or expand `AGENTS.md`, `DESIGN.md`, or internal `docs/` maps or checklists without checking with Alex first.

## Working here

- With npm 12+ and `~/.matter/bin` on `PATH`: `npm install`, `npm run validate` (`npm test` while iterating; `matter-quark link` after installs or Matter updates). Kit docs live under `node_modules/@matter/sdk/.kit/docs/` (`quark-contract.md`, `building-quarks.md`).
- **Throwaway Matter only:** `home=$(matter-quark home)`, start Matter with `MATTER_HOME="$home"`, then `MATTER_HOME="$home" "$home/bin/matter-quark" dev` and `"$home/bin/matter-quark" mcp`. Never touch `~/.matter` or the person's Matter; stop only processes you started, by PID; never print secrets or trace a shell (`set -x`).
- **Contracts:** `contracts/terminal/` and `contracts/browser/` are byte copies of Terminal's and Browser's `public/` (`v1`). To update one, re-copy `public/` and run `npm install`.
- **Tests:** real Git in temp folders, no network (`test/harness.ts`). Cap parallel runs with `VITEST_MAX_WORKERS=4` when sharing CPU. Biome ignores `test/domain/fixtures`.

## Non-obvious traps

- Every Git command goes through `domain/git/git.ts` with its repository trust check (hooks off and unsigned except the person's own commit; untrusted repo config/hooks refuse).
- Host tokens go only to fixed API constants in `domain/hosts/api.ts`, with no redirects and no token in failures.
- `effect/http` is not shared by Matter; use `domain/hosts/http.ts`.
- `submit_pull_request_guide` is `ownAgents: true` (guide writer only).
- New keyboard shortcuts need explicit approval.

## Git and publishing

- Work on a branch; commit locally, push only when asked. Keep tool descriptions, failure guidance, and `skills/` updated with behavior changes.
- `MatterManipulation/quarks` pins a commit: raise `version`, merge to `main`, then move the pin.
