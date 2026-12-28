import type { AgentType } from "../agents/index.js";

import type {
  AgentRouteReason,
  AgentRouterProvider,
  AgentRoutingOptions,
  AgentRoutingResult,
} from "./agent-router.types.js";

const ORDER_NUMBER_PATTERN = /\bORD[-_][A-Z0-9-]{2,20}\b/i;
const SKU_PATTERN = /\bSKU[-_][A-Z0-9-]{2,24}\b/i;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;

const CRM_PATTERN =
  /\b(order|orders|shipment|shipping|tracking|track|delivery|delivered|invoice|receipt|account|profile|customer|cancel(?:led|lation)?|status of my)\b/i;

const INVENTORY_PATTERN =
  /\b(in stock|out of stock|stock|available|availability|inventory|quantity|how many left|restock|warehouse)\b/i;

const PRODUCT_PATTERN =
  /\b(product|products|catalog|price|pricing|cost|spec|specs|specification|specifications|features?|compare|model|details?|buy|laptop|mouse|keyboard|monitor|dock)\b/i;

const PRODUCT_DETAIL_PATTERN =
  /\b(price|pricing|cost|spec|specs|specification|specifications|features?|compare|description|details?)\b/i;

const SUPPORT_PATTERN =
  /\b(return|returns|refund|refunds|warranty|guarantee|policy|policies|exchange|replace|replacement|damaged|defective|defect|broken|support|help|faq|issue|problem|complaint|how do i|how can i|can i|what is|why is|when can)\b/i;

function hasStringContext(
  context: Record<string, unknown> | undefined,
  keys: readonly string[],
): boolean {
  if (!context) return false;
  return keys.some((key) => {
    const value = context[key];
    return typeof value === "string" && value.trim().length > 0;
  });
}

/**
 * Phase 7.2 — Rule-Based Multi-Agent Router
 *
 * Deterministically maps a query + optional context to one or more Phase 6
 * agents. Implements AgentRouterProvider so an LLM-backed router can be
 * plugged in later (Phase 10 — LLM Gateway) without changing the orchestrator.
 */
export class RuleBasedAgentRouter implements AgentRouterProvider {
  readonly name = "rule-based-agent-router";

  async route(
    query: string,
    context?: Record<string, unknown>,
    options: AgentRoutingOptions = {},
  ): Promise<AgentRoutingResult> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new Error("Routing query cannot be empty.");
    }

    const maxAgents = options.maxAgents;
    if (
      maxAgents !== undefined &&
      (!Number.isInteger(maxAgents) || maxAgents < 1 || maxAgents > 10)
    ) {
      throw new Error("maxAgents must be an integer between 1 and 10.");
    }

    const includeKbTracking = options.includeKbTracking ?? true;
    const allowed = options.availableAgents
      ? new Set<AgentType>(options.availableAgents)
      : null;

    const isAllowed = (type: AgentType): boolean =>
      allowed === null || allowed.has(type);

    const reasons: AgentRouteReason[] = [];
    const selected: AgentType[] = [];

    const addAgent = (type: AgentType, score: number, reason: string): void => {
      if (!isAllowed(type)) return;
      if (selected.includes(type)) return;
      selected.push(type);
      reasons.push({ agentType: type, score, reason });
    };

    // 1. User / CRM signals.
    const hasCrmId =
      ORDER_NUMBER_PATTERN.test(trimmed) ||
      EMAIL_PATTERN.test(trimmed) ||
      hasStringContext(context, [
        "customerId",
        "orderNumber",
        "externalId",
        "email",
      ]);
    const hasCrmKeyword = CRM_PATTERN.test(trimmed);

    if (hasCrmId) {
      addAgent(
        "user_crm",
        0.95,
        "Query or context contains a customer/order identifier.",
      );
    } else if (hasCrmKeyword) {
      addAgent("user_crm", 0.78, "Query mentions order/account/delivery terms.");
    }

    // 2. Inventory & Product signals.
    const hasInventory = INVENTORY_PATTERN.test(trimmed);
    const hasProductId =
      SKU_PATTERN.test(trimmed) ||
      hasStringContext(context, ["productId", "sku", "searchText"]);
    const hasProductKeyword = PRODUCT_PATTERN.test(trimmed);
    const hasProductDetail = PRODUCT_DETAIL_PATTERN.test(trimmed);

    if (hasInventory) {
      addAgent(
        "inventory",
        0.9,
        "Query asks about stock availability or inventory quantity.",
      );
      // Include ProductAgent only when catalog details/price/specs are also requested,
      // because InventoryAgent already resolves the underlying product internally.
      if (hasProductDetail) {
        addAgent(
          "product",
          0.8,
          "Query also asks for product details, specs, or pricing.",
        );
      }
    } else if (hasProductId) {
      addAgent(
        "product",
        0.92,
        "Query or context contains a product identifier (SKU/productId).",
      );
    } else if (hasProductKeyword) {
      addAgent("product", 0.75, "Query mentions product/catalog/pricing terms.");
    }

    // 3. Customer Support (KB / RAG) signals.
    const hasSupport = SUPPORT_PATTERN.test(trimmed);
    if (hasSupport) {
      addAgent(
        "customer_support",
        0.88,
        "Query asks a policy, warranty, return, or support question.",
      );
    }

    // 4. Default fallback when no agent matched.
    let wasDefaulted = false;
    if (selected.length === 0) {
      wasDefaulted = true;
      addAgent(
        "customer_support",
        0.5,
        "No specialized domain signals detected; defaulted to customer_support.",
      );
    }

    // 5. Attach KB tracking when customer_support is selected.
    if (includeKbTracking && selected.includes("customer_support")) {
      addAgent(
        "kb_tracking",
        0.65,
        "Tracks unanswered or low-confidence KB queries after customer_support.",
      );
    }

    const finalAgents =
      maxAgents !== undefined ? selected.slice(0, maxAgents) : selected;
    const finalReasons = reasons.filter((entry) =>
      finalAgents.includes(entry.agentType),
    );

    return {
      query: trimmed,
      selectedAgents: finalAgents,
      reasons: finalReasons,
      router: this.name,
      wasDefaulted,
    };
  }
}

export class AgentRouterService {
  constructor(
    private readonly provider: AgentRouterProvider = new RuleBasedAgentRouter(),
  ) {}

  async route(
    query: string,
    context?: Record<string, unknown>,
    options?: AgentRoutingOptions,
  ): Promise<AgentRoutingResult> {
    return this.provider.route(query, context, options);
  }
}

export const agentRouterService = new AgentRouterService();
