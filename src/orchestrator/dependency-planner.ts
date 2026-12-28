import type {
  AgentResponse,
  AgentType,
  ProductData,
} from "../agents/index.js";

export type AgentDependencyMap = Partial<Record<AgentType, readonly AgentType[]>>;

/**
 * Default dependency rules for Phase 6 agents:
 * - kb_tracking waits for customer_support so it receives SearchEvidenceOutput.
 * - inventory waits for product when both are selected so it can reuse resolved productId.
 */
export const DEFAULT_AGENT_DEPENDENCIES: AgentDependencyMap = {
  kb_tracking: ["customer_support"],
  inventory: ["product"],
};

/**
 * Phase 7.4 — Topological Wave Planner
 *
 * Groups selected agents into ordered execution waves. Only dependencies that
 * are also present in selectedAgents are enforced. Throws on dependency cycles.
 */
export function buildExecutionWaves(
  selectedAgents: readonly AgentType[],
  dependencyMap: AgentDependencyMap = DEFAULT_AGENT_DEPENDENCIES,
): AgentType[][] {
  if (selectedAgents.length === 0) {
    return [];
  }

  const selectedSet = new Set<AgentType>(selectedAgents);
  const remaining = new Set<AgentType>(selectedAgents);
  const completed = new Set<AgentType>();
  const waves: AgentType[][] = [];

  while (remaining.size > 0) {
    const wave: AgentType[] = [];

    for (const agentType of selectedAgents) {
      if (!remaining.has(agentType)) {
        continue;
      }

      const activeDeps = (dependencyMap[agentType] ?? []).filter(
        (dep) => dep !== agentType && selectedSet.has(dep),
      );

      if (activeDeps.every((dep) => completed.has(dep))) {
        wave.push(agentType);
      }
    }

    if (wave.length === 0) {
      const cycleAgents = [...remaining].join(", ");
      throw new Error(
        `Circular agent dependency detected among: ${cycleAgents}.`,
      );
    }

    for (const agentType of wave) {
      remaining.delete(agentType);
      completed.add(agentType);
    }

    waves.push(wave);
  }

  return waves;
}

/**
 * Builds a per-agent context copy enriched with outputs from completed upstream
 * dependencies without mutating the caller's original context object.
 */
export function buildAgentContext(
  agentType: AgentType,
  baseContext: Record<string, unknown> | undefined,
  completedResponses: ReadonlyMap<AgentType, AgentResponse | null>,
): Record<string, unknown> | undefined {
  const nextContext: Record<string, unknown> | undefined = baseContext
    ? { ...baseContext }
    : undefined;

  if (agentType === "kb_tracking") {
    const hasExplicitEvidence = nextContext?.["evidence"] !== undefined;
    const supportEvidence = completedResponses.get("customer_support")?.evidence;

    if (!hasExplicitEvidence && supportEvidence !== undefined) {
      return {
        ...(nextContext ?? {}),
        evidence: supportEvidence,
      };
    }
  }

  if (agentType === "inventory") {
    const hasExplicitProductId =
      typeof nextContext?.["productId"] === "string" &&
      nextContext["productId"].trim().length > 0;
    const productResponse = completedResponses.get("product");
    const productData = productResponse?.data as ProductData | null | undefined;
    const products = productData?.products;

    if (
      !hasExplicitProductId &&
      productResponse?.status === "completed" &&
      Array.isArray(products) &&
      products.length === 1 &&
      products[0]?.id
    ) {
      return {
        ...(nextContext ?? {}),
        productId: products[0].id,
      };
    }
  }

  return nextContext;
}
