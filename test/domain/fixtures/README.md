# Recorded host answers

`bitbucket/lacks-scopes-reported.json` preserves a refusal Bitbucket gave, as the Connections row showed it. Its outer error envelope follows Bitbucket's documented shape. `github/permissions-refused-documented.json` uses GitHub's documented [insufficient-permission refusal](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#resource-not-accessible). Neither was captured with an account's token. Connection tests replay them as 403 account answers; they do not claim GitHub's `/user` requires repository permissions.

Except for the hand-built fixtures labelled below, each file is a host's answer body, recorded once by hand with `curl` and no token from the public projects named below (`cli/cli` on GitHub; `atlassian/aui`, `atlassian/atlassian-clientside-extensions` and `atlassian/bamboo-specs` on Bitbucket), in the response's own shape, with its people and internal hosts replaced. Every person's name, nickname, login, email and avatar address is an invented one (`Sam Example`, `sam-example`, `sam@example.invalid`, `https://avatars.example.invalid/sam-example.png`), the same in every file and in the tests that read it. Hosts inside the project's own network are `*.example.invalid`, and one pull request's link to an internal code search keeps only its search phrase. Every account's identifiers are invented too, in the same shape: GitHub's numeric ids, node ids and no-reply addresses; Bitbucket's uuids and account ids, in the links and mentions that carry them; and bots' ids, emails and avatar addresses. Bots keep their names. The projects' own organisations and GitHub Apps keep their names and ids, as `octocat` does. A personal build plan's key and two video links are invented values of the same shape. Nothing was posted. Tests replay them by the address the code asks for.

GitHub (`https://api.github.com/repos/cli/cli`, headers `accept: application/vnd.github+json`, `x-github-api-version: 2022-11-28`):

| File | Address |
|---|---|
| `pull-14998.json` (merged), `pull-15001.json` (open), `pull-14927.json` (draft), `pull-14997.json` (closed) | `/pulls/<n>` |
| `checkruns-14998-p1.json`, `-p2.json` | `/commits/<head>/check-runs?per_page=20`, then its `Link: rel="next"` (`https://api.github.com/repositories/212613049/commits/5508161b…/check-runs?per_page=20&page=2`) |
| `checkruns-15001.json`, `status-<n>.json` | `/commits/<head>/check-runs?per_page=100`, `/commits/<head>/status?per_page=100` |
| `issuecomments-<n>.json`, `reviewcomments-<n>.json`, `reviews-<n>.json` | `/issues/<n>/comments`, `/pulls/<n>/comments`, `/pulls/<n>/reviews`, each `?per_page=100` |
| `pulls-list.json` | `/pulls?state=all&per_page=30`, its first item kept |
| `pull-missing.json` (404) | `/pulls/99999999` |
| `user-octocat.json` | `https://api.github.com/users/octocat`: `/user` answers the same user object for the signed-in account, which a tokenless read can't reach |

Recorded the same way on 2026-11-17: `pull-14373.json` (open, from a fork, with labels and reviewers asked) from `/pulls/14373`; and for 15001, since merged, `commits-15001.json` (`/pulls/15001/commits?per_page=100`), `reviewcomments-15001-replies.json` (`/pulls/15001/comments?per_page=100`, now with replies and an outdated comment) and `reviews-15001-verdicts.json` (`/pulls/15001/reviews?per_page=100`, with an approval on a later head).

Bitbucket (`https://api.bitbucket.org/2.0/repositories/…`):

| File | Address |
|---|---|
| `pull-1115.json` (merged), `statuses-1115.json`, `comments-1115.json`, `tasks-1115.json` | `atlassian/atlassian-clientside-extensions/pullrequests/1115`, then `/statuses`, `/comments`, `/tasks`, each `?pagelen=100` |
| `comments-1115-p1.json`, `-p2.json`, `-p3.json` | `…/1115/comments?pagelen=3`, then each page's `next` |
| `pull-5486.json` (open), `statuses-5486.json`, `comments-5486.json`, `tasks-5486.json` | `atlassian/aui/pullrequests/5486` and its lists |
| `pull-5520.json` (draft) | `atlassian/aui/pullrequests/5520` |
| `pull-669.json` (declined) | `atlassian/bamboo-specs/pullrequests/669` |
| `pull-missing.txt` (404, a plain-text body) | `…/atlassian-clientside-extensions/pullrequests/99999999` |

Recorded the same way on 2026-11-17, from `atlassian/aui`:

| File | Address |
|---|---|
| `pulls-open.json` | `…/aui/pullrequests?pagelen=1`: a list answer's items carry no `participants` or `reviewers` |
| `pulls-by-branch.json` | `…/aui/pullrequests?pagelen=1&q=source.branch.name="issue/renovate-master-yargs-18.n" AND state="OPEN"`, the lookup Code makes for a branch |
| `pull-5512.json`, `comments-5512.json`, `commits-5512.json` | `…/aui/pullrequests/5512`, then `/comments?pagelen=50` (every comment on one page) and `/commits?pagelen=50` |
| `mergeability-5512.json` | `…/aui/pullrequests/5512/mergeability/checks`, which answers without a token for a public repository |
| `diffstat-5512.json` | `…/aui/diffstat/0d2876c12425..62a30f5236e2?pagelen=50`, recorded 2026-11-18: where `…/pullrequests/5512/diffstat` redirects, for the pull request's head and its base's commit |

Recorded the same way on 2026-11-18, from `atlassian/aui`, as the Pull requests page reads it, naming as viewer one of its reviewers (`{e9c176b0-d88f-4e03-ab3c-fd7472391e5a}`):

| File | Address |
|---|---|
| `pulls-involving-open.json` | `…/aui/pullrequests?pagelen=50&sort=-updated_on&fields=%2Bvalues.reviewers&q=(author.uuid="<uuid>" OR reviewers.uuid="<uuid>") AND state="OPEN"`: items with `reviewers` and no `participants` |
| `pulls-involving-open-next.json` | the same `q` and ` AND updated_on < 2026-11-17T17:26:14.219Z AND id != 5511`, where a read of five stops |
| `pulls-involving-merged.json` | the same with `state="MERGED"`: Bitbucket answers some pull requests once per reviewer (5554 three times). With `state=OPEN` as its own parameter beside `q=`, Bitbucket ignored it and answered every state |

GitHub's GraphQL, recorded 2026-11-18 with `gh api graphql` from a test account's private repositories, with `github-list.ts`'s `PullRequestSearch` query. The account, its repositories, its numeric id and the commits' SHAs are replaced by invented ones (`pat-example`, `review-sandbox` and `review-sandbox-2`, `1000001`), the same in every file and test: `search-authored.json` (`q: "is:pr is:open author:pat-example sort:updated-desc"`, `first: 100`), `search-authored-p1.json` (`first: 4`), `search-authored-next.json` (`updated:<=2026-11-18T01:46:21Z` added, `first: 5`), `search-review-requested.json` (`review-requested:`, empty: nobody asked the account's review) and `stats-with-missing.json` (the aliased `PullRequestStats` for `review-sandbox#11`, `-2#2` and a `#999` that doesn't exist). Nothing was posted. They name no person.

From the same repository's pull request #12, as `test/domain/hosts/review.test.ts` asks for them, the Code tab's reads, with the same invented names and every SHA (commits' and blobs') replaced by an invented one consistently: `diff-12.diff` (`/repos/pat-example/review-sandbox/pulls/12` with `accept: application/vnd.github.diff`), `files-12-p1.json` (`/pulls/12/files?per_page=100`), `files-viewed-12.json` (the `PullRequestFilesViewed` query for #12) and `commit-12-681bbb2.json` (`/commits/681bbb254bad3786271090dc2c12493d352500e5`, which holds only its `sha` and `files`). They name no person.

Not recordable without a token, so built in the tests from the hosts' documented shapes and named there: GitHub's GraphQL merge message (`viewerMergeBodyText`, from GitHub's published schema), a rate-limit answer's headers, and every write's answer (a write's answer is the same pull request object as a read's, so writes replay a read's file).

`github/checkruns-failing-hand-built.json` and `github/annotations-41-hand-built.json` are hand-built from GitHub's documented shapes of a [check run](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference) (its `output`: `title`, `summary`, `annotations_count`) and of [its annotations](https://docs.github.com/en/rest/checks/runs#list-check-run-annotations) (`GET /check-runs/{id}/annotations?per_page=10`: `path`, `start_line`, `message`), for a private repository's failed check, which a tokenless read can't reach: one failing run with twelve annotations (ten answered), one failing with no output, one passing. No token was used.

`bitbucket/memberships-hand-built.json` is hand-built from Atlassian’s [Get user membership for a workspace](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-workspaces/#api-workspaces-workspace-members-member-get) response shape (`GET /workspaces/{workspace}/members/{member}`, 200 membership with `user`, 404 for a non-member). It assigns membership to the recorded commenters for replay tests; it is no evidence of their real membership. No token was used. Membership reads run sequentially inside the PR read lane and are cached per sign-in, workspace and commenter for the run.

`github/permissions-hand-built.json` supplies repository permissions for the
recorded commenters. It is hand-built from GitHub’s [Get repository permissions
for a user](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user)
shape; it is not evidence of those accounts’ actual access. `permission` is the
base role (maintain maps to write; triage maps to read). Replay regressions vary
it independently of `author_association`. No token or live permission query was used.

## The GitHub CLI (`gh/`)

What gh 2.88.1 prints, recorded on Linux on 2026-11-14 with a throwaway `GH_CONFIG_DIR`, no session bus or keyring, and its input closed, as Code starts it; nothing was approved or declined on GitHub. Real output: `version.txt` (`gh --version`); `login-waiting.txt`, the error stream of `gh auth login --hostname github.com --web` until its code is out; `login-coloured.txt`, the same with `CLICOLOR_FORCE=1` (in both, the one-time code is replaced by an invented one of its shape); `login-expired.txt`, its last line after the code's 15 minutes ran out (exit 1). Built from gh 2.88.1's source, since recording them needs an account: `login-approved.txt` (`pkg/cmd/auth/shared/login_flow.go`, exit 0), `login-declined.txt` (gh's `failed to authenticate via web browser:` before GitHub's documented device-flow error `access_denied` in cli/oauth's `<description> (<code>)` form, exit 1), `login-offline.txt` (`internal/ghcmd/cmd.go`'s DNS failure), and `version-2.16.1.txt` (the format above, for the last release without `gh auth token`). `../gh-stand-in.mjs` replays them as a process.

`github/viewer-permissions-hand-built.json` is GitHub's GraphQL answer to T3's `ViewerPermissions` query, built from GitHub's published schema (`Repository.viewerPermission`, `mergeCommitAllowed`, `squashMergeAllowed`, `rebaseMergeAllowed`, `autoMergeAllowed`; `PullRequest.state`, `viewerCanUpdate`, `viewerDidAuthor`, `viewerCanUpdateBranch`, `headRepository`): an account with write access that opened the pull request. `github/review-threads-15001-hand-built.json` answers the `ReviewThreads` query for 15001, built from the same schema (`PullRequestReviewThread`'s `isResolved`, `isOutdated`, `path`, `line`, `diffSide`, `comments`) with the recorded `reviewcomments-15001-replies.json`'s comments; which thread is resolved is made up. `bitbucket/permissions-hand-built.json` is Bitbucket's documented example for `GET /user/workspaces/{workspace}/permissions/repositories`, its repository changed to `atlassian/aui` and its permission to `read`. None was read with a token.

`github/action-state-15001-hand-built.json` is hand-built from GitHub's GraphQL schema (`PullRequest.id`, `headRefOid`, `baseRefName`, `isMergeQueueEnabled`, `mergeStateStatus`, `baseRef.compare`), as `viewer-permissions-hand-built.json` is; the query itself was checked live against a private test repository on 2026-11-18.
