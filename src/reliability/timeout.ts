import { TimeoutError } from "./reliability.types.js";
import type { TimeoutOptions } from "./reliability.types.js";

/**
 * Phase 9.2 — Timeout Guard with AbortController
 *
 * Runs an async operation with a bounded timeout and propagates cancellation
 * via AbortSignal. Always clears its timer so no dangling handles leak.
 */
export async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options: TimeoutOptions,
): Promise<T> {
  const { timeoutMs, signal: parentSignal } = options;
  const operationName = options.operationName?.trim() || "operation";

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive number.");
  }

  if (parentSignal?.aborted) {
    throw parentSignal.reason ?? new Error(`Operation "${operationName}" was aborted.`);
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };

  parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new TimeoutError(operationName, timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      operation(controller.signal),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}
