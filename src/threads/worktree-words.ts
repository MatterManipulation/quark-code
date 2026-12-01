export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A worktree's commits that go with it. */
export const looseWords = (loose: number): string => `${count(loose, "commit")} on no branch`;

/** What Delete now takes with it, as its question names it. */
export const deletionWords = (facts: {
  readonly changed: number;
  readonly untracked: number;
  readonly loose: number;
}): string => {
  const parts = [
    facts.changed > 0 ? count(facts.changed, "changed file") : "",
    facts.untracked > 0 ? count(facts.untracked, "untracked file") : "",
    facts.loose > 0 ? looseWords(facts.loose) : "",
  ].filter(Boolean);
  const last = parts.pop();
  if (last === undefined) return "It has no changed or untracked files.";
  return `${parts.length === 0 ? last : `${parts.join(", ")} and ${last}`} will be deleted for good.`;
};
