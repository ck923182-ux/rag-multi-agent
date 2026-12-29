import { performance } from "node:perf_hooks";

import { TimeoutError } from "./reliability.types.js";
import type { RetryPolicy, RetryResult } from "./reliability.types.js";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 100;
const DEFAULT_MAX_DELAY_MS = 2000;
const DEFAULT_BACKOFF_MULTIPLIER = 2;
const DEFAULT_JITTER_RATIO = 0;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Retry aborted."));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Retry aborted."));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Default retry predicate matching common transient infrastructure failures
 * (timeouts, network resets, HTTP 429 / 5xx messages).
 */
export function isTransientError(error: unknown): boolean {
  if (error instanceof TimeoutError) {
    return true;
  }

  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();

  return (
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("econnreset") ||
    message.includes("econnrefused") ||
    message.includes("etimedout") ||
    message.includes("rate limit") ||
    message.includes("429") ||
    message.includes("502") ||
    message.includes("503") ||
    message.includes("504")
  );
}

/**
 * Computes exponential backoff delay with optional jitter capped at maxDelayMs.
 */
export function calculateBackoffDelay(
  attempt: number,
  options: {
    baseDelayMs: number;
    maxDelayMs: number;
    backoffMultiplier: number;
    jitterRatio: number;
    randomFn?: () => number;
  },
): number {
  const exponential =
    options.baseDelayMs * Math.pow(options.backoffMultiplier, attempt - 1);
  const capped = Math.min(options.maxDelayMs, exponential);

  if (options.jitterRatio <= 0) {
    return Math.round(capped);
  }

  const random = (options.randomFn ?? Math.random)();
  const jitterSpread = capped * options.jitterRatio;
  const jittered = capped - jitterSpread / 2 + random * jitterSpread;
  return Math.max(0, Math.min(options.maxDelayMs, Math.round(jittered)));
}

/**
 * Phase 9.1 — Retry with Exponential Backoff
 */
export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  policy: RetryPolicy = {},
): Promise<RetryResult<T>> {
  const maxAttempts = policy.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const baseDelayMs = policy.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = policy.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const backoffMultiplier =
    policy.backoffMultiplier ?? DEFAULT_BACKOFF_MULTIPLIER;
  const jitterRatio = policy.jitterRatio ?? DEFAULT_JITTER_RATIO;
  const shouldRetry = policy.shouldRetry ?? isTransientError;
  const sleepFn = policy.sleepFn ?? defaultSleep;

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error("maxAttempts must be a positive integer.");
  }
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0) {
    throw new Error("baseDelayMs must be a non-negative number.");
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw new Error("maxDelayMs must be >= baseDelayMs.");
  }
  if (!Number.isFinite(backoffMultiplier) || backoffMultiplier < 1) {
    throw new Error("backoffMultiplier must be >= 1.");
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new Error("jitterRatio must be between 0 and 1.");
  }

  const startedAt = performance.now();
  let totalDelayMs = 0;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (policy.signal?.aborted) {
      throw policy.signal.reason ?? new Error("Operation aborted before retry.");
    }

    try {
      const value = await operation(attempt);
      return {
        value,
        attempts: attempt,
        totalDelayMs,
        totalLatencyMs: round2(performance.now() - startedAt),
      };
    } catch (error) {
      lastError = error;

      const isLastAttempt = attempt >= maxAttempts;
      if (isLastAttempt || !shouldRetry(error, attempt)) {
        throw error;
      }

      const backoffOptions: {
        baseDelayMs: number;
        maxDelayMs: number;
        backoffMultiplier: number;
        jitterRatio: number;
        randomFn?: () => number;
      } = {
        baseDelayMs,
        maxDelayMs,
        backoffMultiplier,
        jitterRatio,
      };
      if (policy.randomFn !== undefined) {
        backoffOptions.randomFn = policy.randomFn;
      }

      const delayMs = calculateBackoffDelay(attempt, backoffOptions);

      policy.onRetry?.({
        attempt,
        maxAttempts,
        delayMs,
        error,
      });

      totalDelayMs += delayMs;
      await sleepFn(delayMs, policy.signal);
    }
  }

  throw lastError;
}
