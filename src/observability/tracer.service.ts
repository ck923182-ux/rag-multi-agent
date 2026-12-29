import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import type { TraceSpan } from "./observability.types.js";

const DEFAULT_MAX_SPANS = 2000;

export interface StartSpanOptions {
  traceId?: string;
  parentSpanId?: string;
  name: string;
  tenantId?: string;
  attributes?: Record<string, unknown>;
}

export interface ActiveSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly name: string;
  setAttribute(key: string, value: unknown): void;
  end(error?: unknown): TraceSpan;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Phase 11.1 — Request Tracing Service
 *
 * Lightweight, zero-dependency tracer inspired by OpenTelemetry spans.
 * Tracks end-to-end request flows across Orchestrator, Agents, Search, Tools,
 * and LLM Gateway with strict optional tenant filtering.
 */
export class TracerService {
  private readonly spans: TraceSpan[] = [];
  private readonly maxSpans: number;

  constructor(maxSpans: number = DEFAULT_MAX_SPANS) {
    if (!Number.isInteger(maxSpans) || maxSpans < 1) {
      throw new Error("maxSpans must be a positive integer.");
    }
    this.maxSpans = maxSpans;
  }

  createTraceId(): string {
    return randomUUID();
  }

  startSpan(options: StartSpanOptions): ActiveSpan {
    const traceId = options.traceId?.trim() || this.createTraceId();
    const spanId = randomUUID();
    const startedAt = new Date().toISOString();
    const startedAtMs = performance.now();
    const attributes: Record<string, unknown> = { ...options.attributes };
    let ended = false;
    let finalSpan: TraceSpan | undefined;

    return {
      traceId,
      spanId,
      name: options.name,
      setAttribute: (key, value) => {
        if (!ended) {
          attributes[key] = value;
        }
      },
      end: (error) => {
        if (ended && finalSpan) {
          return finalSpan;
        }
        ended = true;

        const span: TraceSpan = {
          traceId,
          spanId,
          name: options.name,
          status: error !== undefined ? "error" : "ok",
          attributes,
          startedAt,
          endedAt: new Date().toISOString(),
          durationMs: round2(Math.max(0, performance.now() - startedAtMs)),
        };

        if (options.parentSpanId !== undefined) {
          span.parentSpanId = options.parentSpanId;
        }
        if (options.tenantId !== undefined) {
          span.tenantId = options.tenantId;
        }
        if (error !== undefined) {
          span.errorMessage =
            error instanceof Error ? error.message : String(error);
        }

        if (this.spans.length >= this.maxSpans) {
          this.spans.shift();
        }
        this.spans.push(span);
        finalSpan = span;
        return span;
      },
    };
  }

  async withSpan<T>(
    options: StartSpanOptions,
    fn: (span: ActiveSpan) => Promise<T>,
  ): Promise<T> {
    const span = this.startSpan(options);
    try {
      const result = await fn(span);
      span.end();
      return result;
    } catch (error) {
      span.end(error);
      throw error;
    }
  }

  getTrace(traceId: string, tenantId?: string): TraceSpan[] {
    return this.spans.filter(
      (span) =>
        span.traceId === traceId &&
        (tenantId === undefined || span.tenantId === tenantId),
    );
  }

  getRecentSpans(limit = 50, tenantId?: string): TraceSpan[] {
    const filtered =
      tenantId === undefined
        ? this.spans
        : this.spans.filter((span) => span.tenantId === tenantId);
    return filtered.slice(-Math.max(0, limit));
  }

  clear(): void {
    this.spans.length = 0;
  }
}

export const tracerService = new TracerService();
