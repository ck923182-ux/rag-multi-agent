export class TimeoutError extends Error {
  readonly code = "TIMEOUT";
  readonly timeoutMs: number;
  readonly operationName: string;

  constructor(operationName: string, timeoutMs: number) {
    super(`Operation "${operationName}" timed out after ${timeoutMs}ms.`);
    this.name = "TimeoutError";
    this.timeoutMs = timeoutMs;
    this.operationName = operationName;
  }
}

export interface RetryAttemptInfo {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  error: unknown;
}

export interface RetryPolicy {
  /** Total attempts including the initial try (>= 1). Defaults to 3. */
  maxAttempts?: number;
  /** Initial backoff delay in ms (>= 0). Defaults to 100. */
  baseDelayMs?: number;
  /** Maximum backoff delay cap in ms (>= baseDelayMs). Defaults to 2000. */
  maxDelayMs?: number;
  /** Exponential multiplier (>= 1). Defaults to 2. */
  backoffMultiplier?: number;
  /** Random jitter ratio in [0, 1]. Defaults to 0. */
  jitterRatio?: number;
  /** Return false to abort retrying immediately for non-transient errors. */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Optional abort signal to cancel pending retries. */
  signal?: AbortSignal;
  /** Optional hook called right before waiting to retry. */
  onRetry?: (info: RetryAttemptInfo) => void;
  /** Injectable sleep implementation (used by tests). */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable random source returning [0, 1) (used by tests). */
  randomFn?: () => number;
}

export interface RetryResult<T> {
  value: T;
  attempts: number;
  totalDelayMs: number;
  totalLatencyMs: number;
}

export interface TimeoutOptions {
  /** Timeout duration in milliseconds (positive integer). */
  timeoutMs: number;
  /** Human-readable label included in TimeoutError messages. */
  operationName?: string;
  /** Optional parent abort signal linked to the timeout controller. */
  signal?: AbortSignal;
}

export interface FallbackAttempt {
  name: string;
  succeeded: boolean;
  latencyMs: number;
  reason?: string;
  error?: string;
}

export interface FallbackChainResult<T> {
  value: T;
  selectedName: string;
  usedFallback: boolean;
  attempts: FallbackAttempt[];
  totalLatencyMs: number;
}
