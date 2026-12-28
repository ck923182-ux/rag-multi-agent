import { performance } from "node:perf_hooks";

import type { Agent, AgentRequest, AgentResponse } from "./agent.types.js";
import { userCrmRepository } from "./user-crm.repository.js";
import type {
  CustomerRecord,
  OrderWithItems,
  UserCrmData,
  UserCrmLookupCriteria,
  UserCrmMatchSource,
  UserCrmRepository,
} from "./user-crm.types.js";

const DEFAULT_MAX_ORDERS = 10;
const MAX_ORDERS_LIMIT = 50;

const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const ORDER_NUMBER_PATTERN = /\b(ORD[-_][A-Z0-9-]{2,20})\b/i;

export interface UserCrmAgentOptions {
  maxOrders?: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function readStringContext(
  context: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = context?.[key];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

function extractCriteria(request: AgentRequest): UserCrmLookupCriteria {
  const criteria: UserCrmLookupCriteria = {};
  const ctx = request.context;

  const customerId =
    readStringContext(ctx, "customerId") ??
    request.query.match(UUID_PATTERN)?.[0];
  if (customerId !== undefined) {
    criteria.customerId = customerId;
  }

  const externalId = readStringContext(ctx, "externalId");
  if (externalId !== undefined) {
    criteria.externalId = externalId;
  }

  const email =
    readStringContext(ctx, "email") ??
    request.query.match(EMAIL_PATTERN)?.[0];
  if (email !== undefined) {
    criteria.email = email;
  }

  const orderNumber =
    readStringContext(ctx, "orderNumber") ??
    request.query.match(ORDER_NUMBER_PATTERN)?.[1];
  if (orderNumber !== undefined) {
    criteria.orderNumber = orderNumber.toUpperCase();
  }

  return criteria;
}

function hasAnyCriteria(criteria: UserCrmLookupCriteria): boolean {
  return Boolean(
    criteria.orderNumber ||
      criteria.customerId ||
      criteria.externalId ||
      criteria.email,
  );
}

function formatCustomerName(customer: CustomerRecord): string {
  return [customer.firstName, customer.lastName].filter(Boolean).join(" ");
}

/**
 * Phase 6.2 — User / CRM Agent
 *
 * Performs deterministic, tenant-scoped lookups across customers, orders,
 * and order_items using PostgreSQL. No external CRM API or LLM is used here.
 */
export class UserCrmAgent implements Agent<UserCrmData> {
  readonly type = "user_crm" as const;

  private readonly repository: UserCrmRepository;
  private readonly maxOrders: number;

  constructor(
    repository: UserCrmRepository = userCrmRepository,
    options: UserCrmAgentOptions = {},
  ) {
    const maxOrders = options.maxOrders ?? DEFAULT_MAX_ORDERS;
    if (!Number.isInteger(maxOrders) || maxOrders < 1 || maxOrders > MAX_ORDERS_LIMIT) {
      throw new Error(
        `maxOrders must be an integer between 1 and ${MAX_ORDERS_LIMIT}.`,
      );
    }

    this.repository = repository;
    this.maxOrders = maxOrders;
  }

  async execute(request: AgentRequest): Promise<AgentResponse<UserCrmData>> {
    this.validateRequest(request);

    const startedAt = performance.now();
    const tenantId = request.tenantId.trim();
    const query = request.query.trim();
    const warnings: string[] = [];
    const lookupCriteria = extractCriteria(request);

    if (!hasAnyCriteria(lookupCriteria)) {
      warnings.push(
        "No customer identifier (customerId, externalId, email, or orderNumber) found.",
      );
      return {
        agentType: this.type,
        status: "needs_fallback",
        tenantId,
        query,
        data: {
          lookupCriteria,
          matchedBy: "none",
          customer: null,
          orders: [],
          totalOrdersReturned: 0,
        },
        summary: "No customer or order identifier found in the request.",
        confidence: 0,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
      };
    }

    try {
      let customer: CustomerRecord | null = null;
      let orders: OrderWithItems[] = [];
      let matchedBy: UserCrmMatchSource = "none";

      // 1. Exact order number lookup (unique per tenant).
      if (lookupCriteria.orderNumber) {
        const order = await this.repository.findOrderByNumber(
          tenantId,
          lookupCriteria.orderNumber,
        );
        if (order) {
          matchedBy = "order_number";
          orders = [order];
          customer = await this.repository.findCustomerById(
            tenantId,
            order.customerId,
          );
        }
      }

      // 2. Customer ID lookup.
      if (matchedBy === "none" && lookupCriteria.customerId) {
        customer = await this.repository.findCustomerById(
          tenantId,
          lookupCriteria.customerId,
        );
        if (customer) {
          matchedBy = "customer_id";
          orders = await this.repository.findOrdersByCustomerId(
            tenantId,
            customer.id,
            this.maxOrders,
          );
        }
      }

      // 3. External ID lookup.
      if (matchedBy === "none" && lookupCriteria.externalId) {
        customer = await this.repository.findCustomerByExternalId(
          tenantId,
          lookupCriteria.externalId,
        );
        if (customer) {
          matchedBy = "external_id";
          orders = await this.repository.findOrdersByCustomerId(
            tenantId,
            customer.id,
            this.maxOrders,
          );
        }
      }

      // 4. Case-insensitive email lookup.
      if (matchedBy === "none" && lookupCriteria.email) {
        customer = await this.repository.findCustomerByEmail(
          tenantId,
          lookupCriteria.email,
        );
        if (customer) {
          matchedBy = "email";
          orders = await this.repository.findOrdersByCustomerId(
            tenantId,
            customer.id,
            this.maxOrders,
          );
        }
      }

      if (matchedBy === "none") {
        warnings.push("No matching customer or order found for this tenant.");
        return {
          agentType: this.type,
          status: "needs_fallback",
          tenantId,
          query,
          data: {
            lookupCriteria,
            matchedBy,
            customer: null,
            orders: [],
            totalOrdersReturned: 0,
          },
          summary: "No matching customer or order record found for this tenant.",
          confidence: 0,
          latencyMs: round2(performance.now() - startedAt),
          warnings,
        };
      }

      const summary = this.buildSummary(matchedBy, customer, orders);
      const confidence = matchedBy === "order_number" || matchedBy === "customer_id"
        ? 0.98
        : 0.92;

      return {
        agentType: this.type,
        status: "completed",
        tenantId,
        query,
        data: {
          lookupCriteria,
          matchedBy,
          customer,
          orders,
          totalOrdersReturned: orders.length,
        },
        summary,
        confidence,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);

      return {
        agentType: this.type,
        status: "failed",
        tenantId,
        query,
        data: null,
        summary: "User/CRM agent failed to query customer or order records.",
        confidence: 0,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
        error: message,
      };
    }
  }

  private buildSummary(
    matchedBy: UserCrmMatchSource,
    customer: CustomerRecord | null,
    orders: OrderWithItems[],
  ): string {
    if (matchedBy === "order_number" && orders[0]) {
      const order = orders[0];
      const owner = customer ? ` for ${formatCustomerName(customer)}` : "";
      return `Found order ${order.orderNumber}${owner}: status=${order.status}, total=${order.currency} ${order.totalAmount.toFixed(2)}, items=${order.items.length}.`;
    }

    if (customer) {
      return `Found customer ${formatCustomerName(customer)} (status=${customer.status}) with ${orders.length} order(s).`;
    }

    return `Found ${orders.length} matching order(s).`;
  }

  private validateRequest(request: AgentRequest): void {
    if (!request.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!request.query.trim()) {
      throw new Error("Agent query cannot be empty.");
    }
  }
}

export const userCrmAgent = new UserCrmAgent();
