import type { AgentType } from "../agents/index.js";

export interface AgentRouteReason {
  agentType: AgentType;
  score: number;
  reason: string;
}

export interface AgentRoutingOptions {
  /** Restrict routing to agents registered in the orchestrator. */
  availableAgents?: readonly AgentType[];
  /** Include kb_tracking whenever customer_support is routed. Defaults to true. */
  includeKbTracking?: boolean;
  /** Optional upper bound on total selected agents (1–10). */
  maxAgents?: number;
}

export interface AgentRoutingResult {
  query: string;
  selectedAgents: AgentType[];
  reasons: AgentRouteReason[];
  router: string;
  wasDefaulted: boolean;
}

export interface AgentRouterProvider {
  readonly name: string;
  route(
    query: string,
    context?: Record<string, unknown>,
    options?: AgentRoutingOptions,
  ): Promise<AgentRoutingResult>;
}
