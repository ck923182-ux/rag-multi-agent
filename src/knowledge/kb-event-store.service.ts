import type {
  KbTrackingEvent,
  KbTrackingEventSink,
  KbTrackingEventType,
} from "../agents/index.js";

const DEFAULT_MAX_EVENTS = 5000;

export interface KbEventQueryOptions {
  eventType?: KbTrackingEventType;
  since?: Date | string;
  limit?: number;
}

/**
 * Phase 12.1 — KB Events Store
 *
 * Implements Phase 6.5 `KbTrackingEventSink` so `KbTrackingAgent` writes
 * directly into KB Intelligence with tenant-scoped querying.
 * Swap with a PostgreSQL-backed implementation when adding a `kb_events` migration.
 */
export class KbEventStoreService implements KbTrackingEventSink {
  private readonly events: KbTrackingEvent[] = [];
  private readonly maxEvents: number;

  constructor(maxEvents: number = DEFAULT_MAX_EVENTS) {
    if (!Number.isInteger(maxEvents) || maxEvents < 1) {
      throw new Error("maxEvents must be a positive integer.");
    }
    this.maxEvents = maxEvents;
  }

  async record(event: KbTrackingEvent): Promise<void> {
    if (!event.tenantId.trim()) {
      throw new Error("KB event tenantId is required.");
    }

    if (this.events.length >= this.maxEvents) {
      this.events.shift();
    }
    this.events.push({
      ...event,
      topChunkIds: [...event.topChunkIds],
      reasons: [...event.reasons],
    });
  }

  listByTenant(
    tenantId: string,
    options: KbEventQueryOptions = {},
  ): KbTrackingEvent[] {
    const sinceMs =
      options.since !== undefined
        ? new Date(options.since).getTime()
        : undefined;

    let filtered = this.events.filter((event) => {
      if (event.tenantId !== tenantId) return false;
      if (options.eventType && event.eventType !== options.eventType) {
        return false;
      }
      if (sinceMs !== undefined && Number.isFinite(sinceMs)) {
        const recordedMs = new Date(event.recordedAt).getTime();
        if (recordedMs < sinceMs) return false;
      }
      return true;
    });

    if (options.limit !== undefined && options.limit >= 0) {
      filtered = filtered.slice(-options.limit);
    }

    return filtered;
  }

  clear(tenantId?: string): void {
    if (tenantId === undefined) {
      this.events.length = 0;
      return;
    }

    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      if (this.events[i]?.tenantId === tenantId) {
        this.events.splice(i, 1);
      }
    }
  }
}

export const kbEventStore = new KbEventStoreService();
