export interface ParallelExecutionOptions {
  /** Maximum number of concurrent tasks. Omit for unbounded parallelism. */
  maxConcurrency?: number;
}

/**
 * Phase 7.3 — Parallel Execution Helper
 *
 * Executes an async worker over items concurrently (optionally bounded by
 * maxConcurrency) while preserving the original input order in the output array.
 */
export async function executeInParallel<TItem, TResult>(
  items: readonly TItem[],
  worker: (item: TItem, index: number) => Promise<TResult>,
  options: ParallelExecutionOptions = {},
): Promise<TResult[]> {
  if (items.length === 0) {
    return [];
  }

  const maxConcurrency = options.maxConcurrency ?? items.length;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new Error("maxConcurrency must be a positive integer.");
  }

  const results = new Array<TResult>(items.length);
  const workerCount = Math.min(maxConcurrency, items.length);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      const currentIndex = nextIndex;
      if (currentIndex >= items.length) {
        return;
      }
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex]!, currentIndex);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
