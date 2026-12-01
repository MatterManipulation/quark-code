# A stand-in for Browser

Code's tests that hold Browser's tabs run this quark beside Code, so a clone of Code alone runs
them. It serves Browser's contract from `public/`, a copy of Browser's own `public/browser.ts` and
`public/errors.ts`, from Browser's repository, `quark-browser`.

`copied.json` records what was copied: the contract's package (`@matter/browser`), its version,
and each copied file's SHA-256. `test/around/holds-tools.test.ts` checks both copies against those
hashes and against the contract the kit links into Code (`node_modules/@matter/browser`). When
Browser's contract changes, that test fails and names the file: copy Browser's `public/browser.ts`
and `public/errors.ts` here again, and record their version and hashes in `copied.json`.
