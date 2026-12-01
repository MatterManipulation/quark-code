// A thread's branch, `<prefix>/<name>`: the prefix is the person's setting
// (`code` by default), the name a few words a model drew from the first
// message, made into what Git takes. `Worktrees.create` checks it with Git
// and takes the next free `-2`, `-3` when it is taken.

/** Past this, a name is cut. */
const NAME_LENGTH = 48;

const slug = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** The branch for a thread named `words` under `prefix`; `work` when the words leave nothing. */
export function branchName(prefix: string, words: string): string {
  const parts = prefix.split("/").map(slug).filter(Boolean);
  const name = slug(words).slice(0, NAME_LENGTH).replace(/-+$/, "") || "work";
  return [...parts, name].join("/");
}
