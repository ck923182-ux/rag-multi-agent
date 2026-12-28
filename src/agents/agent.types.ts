import type { SearchEvidenceOutput } from "../search/index.js";

export type AgentType =
  | "customer_support"
  | "user_crm"
  | "product"
  | "inventory"
  | "kb_tracking";

export type AgentStatus = "completed" | "needs_fallback" | "failed";

export interface AgentRequest {
  tenantId: string;
  query: string;
  agentId?: string;
  agentRunId?: string;
  topK?: number;
  context?: Record<string, unknown>;
}

export interface AgentResponse<TData = unknown> {
  agentType: AgentType;
  status: AgentStatus;
  tenantId: string;
  query: string;
  data: TData | null;
  evidence?: SearchEvidenceOutput;
  summary: string;
  confidence: number;
  latencyMs: number;
  warnings: string[];
  error?: string;
}

export interface Agent<TData = unknown> {
  readonly type: AgentType;
  execute(request: AgentRequest): Promise<AgentResponse<TData>>;
}
