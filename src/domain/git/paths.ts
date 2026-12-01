/** Keep path arguments below Windows' 32,767 UTF-16-unit command line.
 * Reserve room for quoting, cache-info metadata, Git's safety flags. */
export const pathBatches = (paths: readonly string[]): readonly (readonly string[])[] => {
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  for (const path of paths) {
    const cost = path.length * 2 + 128;
    if (batch.length > 0 && size + cost > 8000) {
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
