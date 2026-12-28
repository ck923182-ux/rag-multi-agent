import { performance } from "node:perf_hooks";

import type { Agent, AgentRequest, AgentResponse } from "./agent.types.js";
import { productRepository } from "./product.repository.js";
import type {
  ProductData,
  ProductLookupCriteria,
  ProductMatchSource,
  ProductRecord,
  ProductRepository,
} from "./product.types.js";

const DEFAULT_MAX_PRODUCTS = 5;
const MAX_PRODUCTS_LIMIT = 50;

const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const SKU_PATTERN = /\b(SKU[-_][A-Z0-9-]{2,24})\b/i;
const LEADING_FILLER_PATTERN =
  /^(?:please\s+)?(?:show|find|search|get|list|tell me about|what is the price of|price of|details (?:for|of)|info (?:for|on|about))\s+(?:me\s+|for\s+|the\s+)?/i;

export interface ProductAgentOptions {
  maxProducts?: number;
  defaultStatus?: string;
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

function cleanSearchText(rawQuery: string): string {
  return rawQuery
    .replace(/[?.,!]+$/g, "")
    .replace(LEADING_FILLER_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractCriteria(
  request: AgentRequest,
  defaultStatus: string | undefined,
): ProductLookupCriteria {
  const criteria: ProductLookupCriteria = {};
  const ctx = request.context;

  const productId =
    readStringContext(ctx, "productId") ??
    request.query.match(UUID_PATTERN)?.[0];
  if (productId !== undefined) {
    criteria.productId = productId;
  }

  const externalId = readStringContext(ctx, "externalId");
  if (externalId !== undefined) {
    criteria.externalId = externalId;
  }

  const sku =
    readStringContext(ctx, "sku") ??
    request.query.match(SKU_PATTERN)?.[1];
  if (sku !== undefined) {
    criteria.sku = sku.toUpperCase();
  }

  const explicitSearchText = readStringContext(ctx, "searchText");
  const fallbackSearch = cleanSearchText(request.query);
  if (explicitSearchText !== undefined) {
    criteria.searchText = explicitSearchText;
  } else if (fallbackSearch.length > 0) {
    criteria.searchText = fallbackSearch;
  }

  const status = readStringContext(ctx, "status") ?? defaultStatus;
  if (status !== undefined) {
    criteria.status = status;
  }

  return criteria;
}

/**
 * Phase 6.3 — Product Agent
 *
 * Performs deterministic, tenant-scoped product catalog lookups against
 * PostgreSQL (products table). Inventory stock joins are handled in Phase 6.4.
 * No external API or LLM is used here.
 */
export class ProductAgent implements Agent<ProductData> {
  readonly type = "product" as const;

  private readonly repository: ProductRepository;
  private readonly maxProducts: number;
  private readonly defaultStatus: string | undefined;

  constructor(
    repository: ProductRepository = productRepository,
    options: ProductAgentOptions = {},
  ) {
    const maxProducts = options.maxProducts ?? DEFAULT_MAX_PRODUCTS;
    if (
      !Number.isInteger(maxProducts) ||
      maxProducts < 1 ||
      maxProducts > MAX_PRODUCTS_LIMIT
    ) {
      throw new Error(
        `maxProducts must be an integer between 1 and ${MAX_PRODUCTS_LIMIT}.`,
      );
    }

    this.repository = repository;
    this.maxProducts = maxProducts;
    this.defaultStatus = options.defaultStatus;
  }

  async execute(request: AgentRequest): Promise<AgentResponse<ProductData>> {
    this.validateRequest(request);

    const startedAt = performance.now();
    const tenantId = request.tenantId.trim();
    const query = request.query.trim();
    const limit = Math.min(request.topK ?? this.maxProducts, MAX_PRODUCTS_LIMIT);
    const warnings: string[] = [];
    const lookupCriteria = extractCriteria(request, this.defaultStatus);

    try {
      let products: ProductRecord[] = [];
      let matchedBy: ProductMatchSource = "none";

      // 1. Exact SKU lookup (unique per tenant).
      if (lookupCriteria.sku) {
        const product = await this.repository.findBySku(
          tenantId,
          lookupCriteria.sku,
        );
        if (product) {
          matchedBy = "sku";
          products = [product];
        }
      }

      // 2. Product UUID lookup.
      if (matchedBy === "none" && lookupCriteria.productId) {
        const product = await this.repository.findById(
          tenantId,
          lookupCriteria.productId,
        );
        if (product) {
          matchedBy = "product_id";
          products = [product];
        }
      }

      // 3. External ID lookup.
      if (matchedBy === "none" && lookupCriteria.externalId) {
        const product = await this.repository.findByExternalId(
          tenantId,
          lookupCriteria.externalId,
        );
        if (product) {
          matchedBy = "external_id";
          products = [product];
        }
      }

      // 4. Text search across name, SKU, and description.
      if (matchedBy === "none" && lookupCriteria.searchText) {
        const searchOptions =
          lookupCriteria.status !== undefined
            ? { status: lookupCriteria.status, limit }
            : { limit };

        const matches = await this.repository.searchProducts(
          tenantId,
          lookupCriteria.searchText,
          searchOptions,
        );
        if (matches.length > 0) {
          matchedBy = "search";
          products = matches;
        }
      }

      if (matchedBy === "none") {
        warnings.push("No matching products found for this tenant.");
        return {
          agentType: this.type,
          status: "needs_fallback",
          tenantId,
          query,
          data: {
            lookupCriteria,
            matchedBy,
            products: [],
            totalProductsReturned: 0,
          },
          summary: "No matching product record found for this tenant.",
          confidence: 0,
          latencyMs: round2(performance.now() - startedAt),
          warnings,
        };
      }

      const confidence =
        matchedBy === "sku" || matchedBy === "product_id" ? 0.98 : 0.85;

      return {
        agentType: this.type,
        status: "completed",
        tenantId,
        query,
        data: {
          lookupCriteria,
          matchedBy,
          products,
          totalProductsReturned: products.length,
        },
        summary: this.buildSummary(matchedBy, products),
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
        summary: "Product agent failed to query the product catalog.",
        confidence: 0,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
        error: message,
      };
    }
  }

  private buildSummary(
    matchedBy: ProductMatchSource,
    products: ProductRecord[],
  ): string {
    if (products.length === 1 && products[0]) {
      const product = products[0];
      return `Found product ${product.name} (SKU: ${product.sku}, price=${product.price.toFixed(2)}, status=${product.status}) via ${matchedBy}.`;
    }

    return `Found ${products.length} matching product(s) via ${matchedBy}.`;
  }

  private validateRequest(request: AgentRequest): void {
    if (!request.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!request.query.trim()) {
      throw new Error("Agent query cannot be empty.");
    }

    if (request.topK !== undefined) {
      if (
        !Number.isInteger(request.topK) ||
        request.topK < 1 ||
        request.topK > MAX_PRODUCTS_LIMIT
      ) {
        throw new Error(
          `topK must be an integer between 1 and ${MAX_PRODUCTS_LIMIT}.`,
        );
      }
    }
  }
}

export const productAgent = new ProductAgent();
