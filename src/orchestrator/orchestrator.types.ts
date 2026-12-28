import type { Agent, AgentResponse, AgentType } from "../agents/index.js";
import type { AgentRoutingResult } from "./agent-router.types.js";
import type { SynthesizedResponse } from "./synthesizer.types.js";

export type OrchestratorStatus =
  | "completed"
  | "partial"
  | "failed"
  | "no_agents";

export type OrchestratorExecutionMode = "sequential" | "parallel";

export type AgentRegistry = Partial<Record<AgentType, Agent>>;

export interface OrchestratorInput {
  tenantId: string;
  query: string;
  requestId?: string;
  agentId?: string;
  agentRunId?: string;
  topK?: number;
  /** Explicit agents to run (bypasses Phase 7.2 automatic routing). */
  targetAgents?: AgentType[];
  /** Override whether kb_tracking is automatically included when customer_support runs. */
  includeKbTracking?: boolean;
  /** Override execution mode ("sequential" or "parallel") for this request. */
  executionMode?: OrchestratorExecutionMode;
  /** Max concurrent agents when running in parallel mode. */
  maxConcurrency?: number;
  context?: Record<string, unknown>;
}

export interface OrchestratorStepResult {
  agentType: AgentType;
  status: AgentResponse["status"] | "skipped";
  response: AgentResponse | null;
  durationMs: number;
  skipReason?: string;
}

export interface OrchestratorOutput {
  requestId: string;
  tenantId: string;
  query: string;
  status: OrchestratorStatus;
  executionMode: OrchestratorExecutionMode;
  selectedAgents: AgentType[];
  executionWaves?: AgentType[][];
  routing?: AgentRoutingResult;
  stepResults: OrchestratorStepResult[];
  synthesized?: SynthesizedResponse;
  totalLatencyMs: number;
  warnings: string[];
  errors: string[];
}
