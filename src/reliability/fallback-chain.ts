import { performance } from "node:perf_hooks";

import type { Agent, AgentRequest, AgentResponse } from "../agents/index.js";
import type { ProductionSearchProfile } from "../knowledge-base/search/index.js";

import type {
  FallbackAttempt,
  FallbackChainResult,
  RetryPolicy,
} from "./reliability.types.js";
import { withRetry } from "./retry.js";
import { withTimeout } from "./timeout.js";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface NamedCandidate<T> {
  name: string;
  value: T;
}

export interface FallbackChainOptions<TResult> {
  /** Return a reason string to trigger fallback even if the call did not throw. */
  fallbackWhen?: (result: TResult) => string | null;
  /** Optional per-candidate retry policy. */
  retry?: RetryPolicy;
  /** Optional per-candidate timeout in ms. */
  timeoutMs?: number;
}

/**
 * Generic ordered fallback chain shared by Phases 9.3–9.6.
 * Always tries candidates in order until one succeeds (and does not match fallbackWhen).
 */
export async function executeWithFallback<TCandidate, TResult>(
  candidates: readonly NamedCandidate<TCandidate>[],
  operation: (candidate: TCandidate, signal?: AbortSignal) => Promise<TResult>,
  options: FallbackChainOptions<TResult> = {},
): Promise<FallbackChainResult<TResult>> {
  if (candidates.length === 0) {
    throw new Error("Fallback chain requires at least one candidate.");
  }

  const startedAt = performance.now();
  const attempts: FallbackAttempt[] = [];
  let lastResult: TResult | undefined;
  let hasLastResult = false;
  let lastError: unknown;

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    const attemptStart = performance.now();

    const invoke = async (): Promise<TResult> => {
      if (options.timeoutMs !== undefined) {
        return withTimeout(
          (signal) => operation(candidate.value, signal),
          {
            timeoutMs: options.timeoutMs,
            operationName: candidate.name,
            ...(options.retry?.signal !== undefined
              ? { signal: options.retry.signal }
              : {}),
          },
        );
      }
      return operation(candidate.value, options.retry?.signal);
    };

    try {
      const value = options.retry
        ? (await withRetry(() => invoke(), options.retry)).value
        : await invoke();

      const fallbackReason = options.fallbackWhen?.(value) ?? null;
      const latencyMs = round2(performance.now() - attemptStart);

      if (fallbackReason !== null && index < candidates.length - 1) {
        lastResult = value;
        hasLastResult = true;
        attempts.push({
          name: candidate.name,
          succeeded: false,
          latencyMs,
          reason: fallbackReason,
        });
        continue;
      }

      attempts.push({
        name: candidate.name,
        succeeded: fallbackReason === null,
        latencyMs,
        ...(fallbackReason !== null ? { reason: fallbackReason } : {}),
      });

      return {
        value,
        selectedName: candidate.name,
        usedFallback: index > 0,
        attempts,
        totalLatencyMs: round2(performance.now() - startedAt),
      };
    } catch (error) {
      lastError = error;
      attempts.push({
        name: candidate.name,
        succeeded: false,
        latencyMs: round2(performance.now() - attemptStart),
        error: errorMessage(error),
      });
    }
  }

  if (hasLastResult) {
    const lastCandidate = candidates[candidates.length - 1]!;
    return {
      value: lastResult as TResult,
      selectedName: lastCandidate.name,
      usedFallback: candidates.length > 1,
      attempts,
      totalLatencyMs: round2(performance.now() - startedAt),
    };
  }

  const summary = attempts
    .map((a) => `${a.name}: ${a.error ?? a.reason ?? "failed"}`)
    .join("; ");
  throw new Error(
    `All ${candidates.length} fallback candidate(s) failed (${summary}).`,
    lastError !== undefined ? { cause: lastError } : undefined,
  );
}

/* -------------------------------------------------------------------------- */
/* Phase 9.3 — Agent Fallback                                                 */
/* -------------------------------------------------------------------------- */

export interface AgentFallbackOptions {
  /** Also try the next agent when status is "needs_fallback". Defaults to true. */
  fallbackOnNeedsFallback?: boolean;
  retry?: RetryPolicy;
  timeoutMs?: number;
}

export async function executeAgentWithFallback(
  agents: readonly Agent[],
  request: AgentRequest,
  options: AgentFallbackOptions = {},
): Promise<FallbackChainResult<AgentResponse>> {
  const fallbackOnNeedsFallback = options.fallbackOnNeedsFallback ?? true;

  const candidates = agents.map((agent) => ({
    name: agent.type,
    value: agent,
  }));

  const chainOptions: FallbackChainOptions<AgentResponse> = {
    fallbackWhen: (response) => {
      if (response.status === "failed") {
        return response.error ?? "agent returned failed status";
      }
      if (fallbackOnNeedsFallback && response.status === "needs_fallback") {
        return "agent returned needs_fallback";
      }
      return null;
    },
  };
  if (options.retry !== undefined) {
    chainOptions.retry = options.retry;
  }
  if (options.timeoutMs !== undefined) {
    chainOptions.timeoutMs = options.timeoutMs;
  }

  return executeWithFallback(
    candidates,
    (agent) => agent.execute(request),
    chainOptions,
  );
}

/* -------------------------------------------------------------------------- */
/* Phase 9.4 — API Fallback                                                   */
/* -------------------------------------------------------------------------- */

export interface ApiFallbackOptions<TResult> {
  retry?: RetryPolicy;
  timeoutMs?: number;
  fallbackWhen?: (result: TResult) => string | null;
}

export async function executeApiWithFallback<TEndpoint, TResult>(
  endpoints: readonly NamedCandidate<TEndpoint>[],
  operation: (endpoint: TEndpoint, signal?: AbortSignal) => Promise<TResult>,
  options: ApiFallbackOptions<TResult> = {},
): Promise<FallbackChainResult<TResult>> {
  const chainOptions: FallbackChainOptions<TResult> = {};
  if (options.retry !== undefined) {
    chainOptions.retry = options.retry;
  }
  if (options.timeoutMs !== undefined) {
    chainOptions.timeoutMs = options.timeoutMs;
  }
  if (options.fallbackWhen !== undefined) {
    chainOptions.fallbackWhen = options.fallbackWhen;
  }

  return executeWithFallback(endpoints, operation, chainOptions);
}

/* -------------------------------------------------------------------------- */
/* Phase 9.5 — Model Fallback (ready for Phase 10 LLM Gateway)                */
/* -------------------------------------------------------------------------- */

export interface ModelCandidate {
  provider: string;
  model: string;
}

export interface ModelFallbackOptions<TResult> {
  retry?: RetryPolicy;
  timeoutMs?: number;
  fallbackWhen?: (result: TResult) => string | null;
}

export async function executeModelWithFallback<TResult>(
  models: readonly ModelCandidate[],
  invoke: (candidate: ModelCandidate, signal?: AbortSignal) => Promise<TResult>,
  options: ModelFallbackOptions<TResult> = {},
): Promise<FallbackChainResult<TResult>> {
  const candidates = models.map((candidate) => ({
    name: `${candidate.provider}/${candidate.model}`,
    value: candidate,
  }));

  const chainOptions: FallbackChainOptions<TResult> = {};
  if (options.retry !== undefined) {
    chainOptions.retry = options.retry;
  }
  if (options.timeoutMs !== undefined) {
    chainOptions.timeoutMs = options.timeoutMs;
  }
  if (options.fallbackWhen !== undefined) {
    chainOptions.fallbackWhen = options.fallbackWhen;
  }

  return executeWithFallback(candidates, invoke, chainOptions);
}

/* -------------------------------------------------------------------------- */
/* Phase 9.6 — Search Fallback                                                */
/* -------------------------------------------------------------------------- */

export const DEFAULT_SEARCH_FALLBACK_PROFILES: readonly ProductionSearchProfile[] = [
  "production_default",
  "hybrid_rrf",
  "keyword",
  "fuzzy",
];

export interface SearchFallbackOptions<TResponse> {
  /** Treat empty results as a fallback trigger. Defaults to true. */
  fallbackOnEmpty?: boolean;
  /** Inspect response to determine result count. Defaults to checking `totalResults` or `results.length`. */
  getResultCount?: (response: TResponse) => number;
  retry?: RetryPolicy;
  timeoutMs?: number;
}

function defaultResultCount(response: unknown): number {
  if (typeof response !== "object" || response === null) {
    return 0;
  }
  const candidate = response as {
    totalResults?: number;
    results?: unknown[];
  };
  if (typeof candidate.totalResults === "number") {
    return candidate.totalResults;
  }
  if (Array.isArray(candidate.results)) {
    return candidate.results.length;
  }
  return 0;
}

export async function executeSearchWithFallback<TResponse>(
  profiles: readonly ProductionSearchProfile[],
  runSearch: (
    profile: ProductionSearchProfile,
    signal?: AbortSignal,
  ) => Promise<TResponse>,
  options: SearchFallbackOptions<TResponse> = {},
): Promise<FallbackChainResult<TResponse>> {
  const fallbackOnEmpty = options.fallbackOnEmpty ?? true;
  const getResultCount = options.getResultCount ?? defaultResultCount;

  const candidates = profiles.map((profile) => ({
    name: profile,
    value: profile,
  }));

  const chainOptions: FallbackChainOptions<TResponse> = {};
  if (fallbackOnEmpty) {
    chainOptions.fallbackWhen = (response) =>
      getResultCount(response) === 0 ? "search returned 0 results" : null;
  }
  if (options.retry !== undefined) {
    chainOptions.retry = options.retry;
  }
  if (options.timeoutMs !== undefined) {
    chainOptions.timeoutMs = options.timeoutMs;
  }

  return executeWithFallback(candidates, runSearch, chainOptions);
}
