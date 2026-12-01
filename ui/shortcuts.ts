// Where Code's thread shortcuts go in the list, as plain functions: the
// thread above or below the one shown, and the nth.

/** The thread `by` places from `current` in `order`: none past an end. From
 * no thread, down is the first and up the last. */
export const threadBeside = <Id extends string>(
  order: readonly Id[],
  current: Id | undefined,
  by: 1 | -1,
): Id | undefined => {
  const at = current === undefined ? -1 : order.indexOf(current);
  if (at === -1) return by === 1 ? order[0] : order[order.length - 1];
  return order[at + by];
};

/** The nth thread in `order`, counting from one. */
export const nthThread = <Id extends string>(order: readonly Id[], n: number): Id | undefined =>
  order[n - 1];
