import { performance } from "node:perf_hooks";

import type { Agent, AgentRequest, AgentResponse } from "./agent.types.js";
import { inventoryRepository } from "./inventory.repository.js";
import type {
  InventoryData,
  InventoryRecord,
  InventoryRepository,
  ProductWithInventory,
  StockStatus,
} from "./inventory.types.js";
import { productAgent } from "./product.agent.js";
import type { ProductData } from "./product.types.js";

const DEFAULT_LOW_STOCK_THRESHOLD = 5;

export interface InventoryAgentDependencies {
  products?: Pick<Agent<ProductData>, "execute">;
  inventory?: InventoryRepository;
}

export interface InventoryAgentOptions {
  lowStockThreshold?: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function classifyStockStatus(
  inventory: InventoryRecord | null,
  lowStockThreshold: number,
): StockStatus {
  if (!inventory) {
    return "unknown";
  }

  const available = Math.max(0, inventory.quantity - inventory.reservedQuantity);
  if (available === 0) {
    return "out_of_stock";
  }

  if (available <= lowStockThreshold) {
    return "low_stock";
  }

  return "in_stock";
}

/**
 * Phase 6.4 — Inventory Integration Agent
 *
 * Composes ProductAgent (Phase 6.3) with the tenant-scoped inventory table
 * to compute real-time available stock and low/out-of-stock statuses.
 * No external API or LLM is used here.
 */
export class InventoryAgent implements Agent<InventoryData> {
  readonly type = "inventory" as const;

  private readonly products: Pick<Agent<ProductData>, "execute">;
  private readonly inventory: InventoryRepository;
  private readonly lowStockThreshold: number;

  constructor(
    deps: InventoryAgentDependencies = {},
    options: InventoryAgentOptions = {},
  ) {
    const lowStockThreshold =
      options.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD;
    if (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0) {
      throw new Error("lowStockThreshold must be a non-negative integer.");
    }

    this.products = deps.products ?? productAgent;
    this.inventory = deps.inventory ?? inventoryRepository;
    this.lowStockThreshold = lowStockThreshold;
  }

  async execute(request: AgentRequest): Promise<AgentResponse<InventoryData>> {
    this.validateRequest(request);

    const startedAt = performance.now();
    const tenantId = request.tenantId.trim();
    const query = request.query.trim();
    const warnings: string[] = [];

    try {
      // 1. Resolve matching product(s) using Phase 6.3 ProductAgent.
      const productResponse = await this.products.execute(request);

      if (productResponse.status === "failed" || !productResponse.data) {
        return {
          agentType: this.type,
          status: "failed",
          tenantId,
          query,
          data: null,
          summary: "Inventory agent failed while resolving matching products.",
          confidence: 0,
          latencyMs: round2(performance.now() - startedAt),
          warnings: [...productResponse.warnings],
          ...(productResponse.error !== undefined
            ? { error: productResponse.error }
            : {}),
        };
      }

      if (
        productResponse.status === "needs_fallback" ||
        productResponse.data.products.length === 0
      ) {
        return {
          agentType: this.type,
          status: "needs_fallback",
          tenantId,
          query,
          data: {
            lowStockThreshold: this.lowStockThreshold,
            productLookupMatchedBy: productResponse.data.matchedBy,
            items: [],
            totalItems: 0,
            inStockCount: 0,
            lowStockCount: 0,
            outOfStockCount: 0,
            unknownCount: 0,
          },
          summary: "No matching product found to check inventory.",
          confidence: 0,
          latencyMs: round2(performance.now() - startedAt),
          warnings: [
            ...productResponse.warnings,
            "No product matched; inventory lookup skipped.",
          ],
        };
      }

      // 2. Batch-fetch tenant-scoped inventory records.
      const productIds = productResponse.data.products.map((p) => p.id);
      const records = await this.inventory.findByProductIds(tenantId, productIds);
      const byProductId = new Map<string, InventoryRecord>();
      for (const record of records) {
        byProductId.set(record.productId, record);
      }

      let inStockCount = 0;
      let lowStockCount = 0;
      let outOfStockCount = 0;
      let unknownCount = 0;

      const items: ProductWithInventory[] = productResponse.data.products.map(
        (product) => {
          const inventory = byProductId.get(product.id) ?? null;
          const availableQuantity = inventory
            ? Math.max(0, inventory.quantity - inventory.reservedQuantity)
            : 0;
          const stockStatus = classifyStockStatus(
            inventory,
            this.lowStockThreshold,
          );

          switch (stockStatus) {
            case "in_stock":
              inStockCount += 1;
              break;
            case "low_stock":
              lowStockCount += 1;
              warnings.push(
                `Low stock for ${product.sku}: ${availableQuantity} available.`,
              );
              break;
            case "out_of_stock":
              outOfStockCount += 1;
              warnings.push(`Out of stock for ${product.sku}.`);
              break;
            case "unknown":
              unknownCount += 1;
              warnings.push(`No inventory record found for ${product.sku}.`);
              break;
          }

          return {
            product,
            inventory,
            availableQuantity,
            stockStatus,
          };
        },
      );

      const summary = this.buildSummary(
        items,
        inStockCount,
        lowStockCount,
        outOfStockCount,
        unknownCount,
      );

      const confidence =
        unknownCount === items.length
          ? Math.max(0, round2(productResponse.confidence * 0.5))
          : productResponse.confidence;

      return {
        agentType: this.type,
        status: "completed",
        tenantId,
        query,
        data: {
          lowStockThreshold: this.lowStockThreshold,
          productLookupMatchedBy: productResponse.data.matchedBy,
          items,
          totalItems: items.length,
          inStockCount,
          lowStockCount,
          outOfStockCount,
          unknownCount,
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
        summary: "Inventory agent failed to query stock availability.",
        confidence: 0,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
        error: message,
      };
    }
  }

  private buildSummary(
    items: ProductWithInventory[],
    inStockCount: number,
    lowStockCount: number,
    outOfStockCount: number,
    unknownCount: number,
  ): string {
    if (items.length === 1 && items[0]) {
      const item = items[0];
      if (!item.inventory) {
        return `No inventory record found for ${item.product.name} (${item.product.sku}).`;
      }
      return `${item.product.name} (${item.product.sku}): ${item.stockStatus}, available=${item.availableQuantity} (onHand=${item.inventory.quantity}, reserved=${item.inventory.reservedQuantity}).`;
    }

    return `Checked inventory for ${items.length} product(s): in_stock=${inStockCount}, low_stock=${lowStockCount}, out_of_stock=${outOfStockCount}, unknown=${unknownCount}.`;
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

export const inventoryAgent = new InventoryAgent();
