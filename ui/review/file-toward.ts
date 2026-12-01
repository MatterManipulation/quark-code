/** Less than this off the top, a file is the one a press went to: a scroll
 * lands on whole pixels. */
const THERE = 2;

/** Which of the files is the next (`1`) or the one before (`-1`): its
 * distance from the top, of `tops`, each file's in the order they are drawn. */
export const fileToward = (tops: readonly number[], step: 1 | -1): number | undefined =>
  step === 1 ? tops.find((top) => top >= THERE) : tops.findLast((top) => top <= -THERE);
