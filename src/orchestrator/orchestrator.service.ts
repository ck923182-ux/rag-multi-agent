import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import {
  customerSupportAgent,
  inventoryAgent,
  kbTrackingAgent,
  productAgent,
  userCrmAgent,
} from "../agents/index.js";
import type { Agent, AgentRequest, AgentResponse, AgentType } from "../agents/index.js";

import { agentRouterService } from "./agent-router.service.js";
import type { AgentRouterService } from "./agent-router.service.js";
import type { AgentRoutingResult } from "./agent-router.types.js";
import {
  DEFAULT_AGENT_DEPENDENCIES,
  buildAgentContext,
  buildExecutionWaves,
} from "./dependency-planner.js";
import type { AgentDependencyMap } from "./dependency-planner.js";
import { executeInParallel } from "./parallel-executor.js";
import { synthesizerService } from "./synthesizer.service.js";
import type { SynthesizerService } from "./synthesizer.service.js";
import type {
  AgentRegistry,
  OrchestratorExecutionMode,
  OrchestratorInput,
  OrchestratorOutput,
  OrchestratorStatus,
  OrchestratorStepResult,
} from "./orchestrator.types.js";

const DEFAULT_AGENT_TYPES: AgentType[] = ["customer_support"];
const MAX_TOP_K = 100;

export interface OrchestratorOptions {
  /** Enable Phase 7.2 automatic routing when targetAgents is omitted. Defaults to false for bare instances; createDefaultOrchestrator enables it. */
  enableRouting?: boolean;
  router?: Pick<AgentRouterService, "route">;
  /** Phase 7.3 execution mode. Defaults to "sequential" on bare instances; createDefaultOrchestrator uses "parallel". */
  executionMode?: OrchestratorExecutionMode;
  /** Default concurrency cap when executionMode is "parallel". */
  maxConcurrency?: number;
  /** Enable Phase 7.4 dependency wave ordering and upstream context handoff. Defaults to false on bare instances; createDefaultOrchestrator enables it. */
  enableDependencies?: boolean;
  /** Override the dependency map used when enableDependencies is true. */
  dependencies?: AgentDependencyMap;
  /** Enable Phase 7.5 response synthesis. Defaults to false on bare instances; createDefaultOrchestrator enables it. */
  enableSynthesis?: boolean;
  synthesizer?: Pick<SynthesizerService, "synthesize">;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function deduplicateAgents(agentTypes: readonly AgentType[]): AgentType[] {
  const seen = new Set<AgentType>();
  const result: AgentType[] = [];

  for (const agentType of agentTypes) {
    if (!seen.has(agentType)) {
      seen.add(agentType);
      result.push(agentType);
    }
  }

  return result;
}

/**
 * Phase 7.1 — Core Orchestrator
 *
 * Manages the Phase 6 agent registry and executes requested agents with
 * structured step tracking, status aggregation, and error isolation.
 *
 * Subsequent Phase 7 sub-steps will plug into this core:
 *   7.2 Multi-agent routing
 *   7.3 Parallel execution
 *   7.4 Dependency ordering & data handoff
 *   7.5 Response synthesizer
 */
export class OrchestratorService {
  private readonly registry: Map<AgentType, Agent>;
  private readonly enableRouting: boolean;
  private readonly router: Pick<AgentRouterService, "route">;
  private readonly defaultExecutionMode: OrchestratorExecutionMode;
  private readonly defaultMaxConcurrency: number | undefined;
  private readonly enableDependencies: boolean;
  private readonly dependencies: AgentDependencyMap;
  private readonly enableSynthesis: boolean;
  private readonly synthesizer: Pick<SynthesizerService, "synthesize">;

  constructor(
    initialAgents: AgentRegistry = {},
    options: OrchestratorOptions = {},
  ) {
    if (
      options.maxConcurrency !== undefined &&
      (!Number.isInteger(options.maxConcurrency) || options.maxConcurrency < 1)
    ) {
      throw new Error("maxConcurrency must be a positive integer.");
    }

    this.registry = new Map<AgentType, Agent>();
    this.enableRouting = options.enableRouting ?? false;
    this.router = options.router ?? agentRouterService;
    this.defaultExecutionMode = options.executionMode ?? "sequential";
    this.defaultMaxConcurrency = options.maxConcurrency;
    this.enableDependencies = options.enableDependencies ?? false;
    this.dependencies = options.dependencies ?? DEFAULT_AGENT_DEPENDENCIES;
    this.enableSynthesis = options.enableSynthesis ?? false;
    this.synthesizer = options.synthesizer ?? synthesizerService;

    for (const [agentType, agent] of Object.entries(initialAgents)) {
      if (agent) {
        this.registry.set(agentType as AgentType, agent);
      }
    }
  }

  registerAgent(agent: Agent): void {
    this.registry.set(agent.type, agent);
  }

  getAgent(agentType: AgentType): Agent | undefined {
    return this.registry.get(agentType);
  }

  listAgents(): AgentType[] {
    return [...this.registry.keys()];
  }

  async run(input: OrchestratorInput): Promise<OrchestratorOutput> {
    this.validateInput(input);

    const startedAt = performance.now();
    const requestId = input.requestId?.trim() || randomUUID();
    const tenantId = input.tenantId.trim();
    const query = input.query.trim();
    const warnings: string[] = [];
    const errors: string[] = [];

    let routing: AgentRoutingResult | undefined;
    let selectedAgents: AgentType[];

    if (input.targetAgents !== undefined) {
      selectedAgents = deduplicateAgents(input.targetAgents);
    } else if (this.enableRouting) {
      const routingOptions: {
        availableAgents: AgentType[];
        includeKbTracking?: boolean;
      } = {
        availableAgents: this.listAgents(),
      };
      if (input.includeKbTracking !== undefined) {
        routingOptions.includeKbTracking = input.includeKbTracking;
      }

      routing = await this.router.route(query, input.context, routingOptions);
      selectedAgents = deduplicateAgents(routing.selectedAgents);
    } else {
      selectedAgents = deduplicateAgents(DEFAULT_AGENT_TYPES);
    }

    const executionMode = input.executionMode ?? this.defaultExecutionMode;
    const maxConcurrency = input.maxConcurrency ?? this.defaultMaxConcurrency;

    if (selectedAgents.length === 0) {
      warnings.push("No agents were selected for execution.");
      return {
        requestId,
        tenantId,
        query,
        status: "no_agents",
        executionMode,
        selectedAgents: [],
        ...(routing !== undefined ? { routing } : {}),
        stepResults: [],
        totalLatencyMs: round2(performance.now() - startedAt),
        warnings,
        errors,
      };
    }

    const baseRequest: AgentRequest = {
      tenantId,
      query,
    };
    if (input.agentId !== undefined) {
      baseRequest.agentId = input.agentId;
    }
    if (input.agentRunId !== undefined) {
      baseRequest.agentRunId = input.agentRunId;
    }
    if (input.topK !== undefined) {
      baseRequest.topK = input.topK;
    }
    if (input.context !== undefined) {
      baseRequest.context = { ...input.context };
    }

    const stepResultsByAgent = new Map<AgentType, OrchestratorStepResult>();
    const completedResponses = new Map<AgentType, AgentResponse | null>();
    let executionWaves: AgentType[][] | undefined;

    const runBatch = async (
      agents: readonly AgentType[],
    ): Promise<OrchestratorStepResult[]> => {
      const executeOne = (agentType: AgentType) => {
        const requestForAgent: AgentRequest = { ...baseRequest };
        if (this.enableDependencies) {
          const enrichedContext = buildAgentContext(
            agentType,
            baseRequest.context,
            completedResponses,
          );
          if (enrichedContext !== undefined) {
            requestForAgent.context = enrichedContext;
          }
        }
        return this.executeAgentStep(agentType, requestForAgent, tenantId, query);
      };

      if (executionMode === "parallel" && agents.length > 1) {
        const parallelOptions =
          maxConcurrency !== undefined ? { maxConcurrency } : {};
        return executeInParallel(agents, executeOne, parallelOptions);
      }

      const results: OrchestratorStepResult[] = [];
      for (const agentType of agents) {
        results.push(await executeOne(agentType));
      }
      return results;
    };

    if (this.enableDependencies) {
      executionWaves = buildExecutionWaves(selectedAgents, this.dependencies);
      for (const wave of executionWaves) {
        const waveResults = await runBatch(wave);
        for (const step of waveResults) {
          stepResultsByAgent.set(step.agentType, step);
          completedResponses.set(step.agentType, step.response);
        }
      }
    } else {
      const batchResults = await runBatch(selectedAgents);
      for (const step of batchResults) {
        stepResultsByAgent.set(step.agentType, step);
        completedResponses.set(step.agentType, step.response);
      }
    }

    // Keep stepResults, warnings, and errors in deterministic selectedAgents order.
    const stepResults = selectedAgents
      .map((agentType) => stepResultsByAgent.get(agentType))
      .filter((step): step is OrchestratorStepResult => step !== undefined);

    for (const step of stepResults) {
      if (step.status === "skipped" && step.skipReason) {
        warnings.push(step.skipReason);
        continue;
      }
      if (step.response) {
        for (const warning of step.response.warnings) {
          warnings.push(`[${step.agentType}] ${warning}`);
        }
        if (step.response.status === "failed" && step.response.error) {
          errors.push(`[${step.agentType}] ${step.response.error}`);
        }
      }
    }

    const status = this.resolveOverallStatus(stepResults);

    const output: OrchestratorOutput = {
      requestId,
      tenantId,
      query,
      status,
      executionMode,
      selectedAgents,
      ...(executionWaves !== undefined ? { executionWaves } : {}),
      ...(routing !== undefined ? { routing } : {}),
      stepResults,
      totalLatencyMs: round2(performance.now() - startedAt),
      warnings,
      errors,
    };

    if (this.enableSynthesis) {
      output.synthesized = await this.synthesizer.synthesize(output);
    }

    return output;
  }

  private async executeAgentStep(
    agentType: AgentType,
    baseRequest: AgentRequest,
    tenantId: string,
    query: string,
  ): Promise<OrchestratorStepResult> {
    const agent = this.registry.get(agentType);
    if (!agent) {
      return {
        agentType,
        status: "skipped",
        response: null,
        durationMs: 0,
        skipReason: `Agent "${agentType}" is not registered.`,
      };
    }

    const stepStartedAt = performance.now();
    try {
      const response = await agent.execute(baseRequest);
      return {
        agentType,
        status: response.status,
        response,
        durationMs: round2(performance.now() - stepStartedAt),
      };
    } catch (error) {
      const durationMs = round2(performance.now() - stepStartedAt);
      const message = error instanceof Error ? error.message : String(error);

      return {
        agentType,
        status: "failed",
        response: {
          agentType,
          status: "failed",
          tenantId,
          query,
          data: null,
          summary: `Agent "${agentType}" threw an unexpected error.`,
          confidence: 0,
          latencyMs: durationMs,
          warnings: [],
          error: message,
        },
        durationMs,
      };
    }
  }

  private resolveOverallStatus(
    stepResults: readonly OrchestratorStepResult[],
  ): OrchestratorStatus {
    const executed = stepResults.filter((step) => step.status !== "skipped");
    if (executed.length === 0) {
      return "no_agents";
    }

    const failedCount = executed.filter((step) => step.status === "failed").length;
    if (failedCount === executed.length) {
      return "failed";
    }

    if (failedCount > 0) {
      return "partial";
    }

    return "completed";
  }

  private validateInput(input: OrchestratorInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!input.query.trim()) {
      throw new Error("Orchestrator query cannot be empty.");
    }

    if (input.topK !== undefined) {
      if (
        !Number.isInteger(input.topK) ||
        input.topK < 1 ||
        input.topK > MAX_TOP_K
      ) {
        throw new Error(`topK must be an integer between 1 and ${MAX_TOP_K}.`);
      }
    }
    if (input.maxConcurrency !== undefined) {
      if (
        !Number.isInteger(input.maxConcurrency) ||
        input.maxConcurrency < 1
      ) {
        throw new Error("maxConcurrency must be a positive integer.");
      }
    }
  }
}

export function createDefaultOrchestrator(): OrchestratorService {
  return new OrchestratorService(
    {
      customer_support: customerSupportAgent,
      user_crm: userCrmAgent,
      product: productAgent,
      inventory: inventoryAgent,
      kb_tracking: kbTrackingAgent,
    },
    {
      enableRouting: true,
      executionMode: "parallel",
      enableDependencies: true,
      enableSynthesis: true,
    },
  );
}

export const orchestratorService = createDefaultOrchestrator();
