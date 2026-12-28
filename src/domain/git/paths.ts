/** What a batch of path arguments may take of Windows' 32,767 UTF-16-unit
 * command line. The rest is room for Git's own path, its safety flags and the
 * caller's options. */
const BATCH_UNITS = 28_000;

/** Keep path arguments below Windows' command line, each path counted at its
 * worst: every character escaped, and its quotes, prefix or cache-info. */
export const pathBatches = (paths: readonly string[]): readonly (readonly string[])[] => {
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  for (const path of paths) {
    const cost = path.length * 2 + 128;
    if (batch.length > 0 && size + cost > BATCH_UNITS) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(path);
    size += cost;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
};
