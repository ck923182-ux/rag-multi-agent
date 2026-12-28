import type { Tool } from "../tool.types.js";

import type {
  ExternalInventory,
  ExternalProduct,
  ProductApiAuth,
  ProductApiConnectorConfig,
} from "./product-api.types.js";

interface RawProduct {
  id?: string | number;
  externalId?: string;
  external_id?: string;
  sku?: string;
  name?: string;
  description?: string | null;
  price?: number | string;
  currency?: string;
  status?: string;
}

interface RawInventory {
  sku?: string;
  quantity?: number | string;
  reservedQuantity?: number | string;
  reserved_quantity?: number | string;
  availableQuantity?: number | string;
  available_quantity?: number | string;
}

function mapProduct(raw: RawProduct): ExternalProduct {
  return {
    externalId: String(raw.externalId ?? raw.external_id ?? raw.id ?? ""),
    sku: raw.sku ?? "",
    name: raw.name ?? "",
    description: raw.description ?? null,
    price: Number(raw.price ?? 0),
    currency: raw.currency ?? "INR",
    status: raw.status ?? "active",
  };
}

function mapInventory(raw: RawInventory, fallbackSku: string): ExternalInventory {
  const quantity = Number(raw.quantity ?? 0);
  const reservedQuantity = Number(
    raw.reservedQuantity ?? raw.reserved_quantity ?? 0,
  );
  const rawAvailable = raw.availableQuantity ?? raw.available_quantity;
  const availableQuantity =
    rawAvailable !== undefined
      ? Number(rawAvailable)
      : Math.max(0, quantity - reservedQuantity);

  return {
    sku: raw.sku ?? fallbackSku,
    quantity,
    reservedQuantity,
    availableQuantity,
  };
}

function applyAuthHeaders(
  headers: Record<string, string>,
  auth: ProductApiAuth | undefined,
): void {
  if (!auth) return;

  if (auth.type === "bearer") {
    const token = auth.token.trim();
    if (!token) {
      throw new Error("Product API bearer token cannot be empty.");
    }
    headers["Authorization"] = `Bearer ${token}`;
    return;
  }

  const headerName = auth.headerName.trim();
  const apiKey = auth.apiKey.trim();
  if (!headerName || !apiKey) {
    throw new Error("Product API api_key auth requires headerName and apiKey.");
  }
  headers[headerName] = apiKey;
}

/**
 * Phase 8.5 — Vendor-Agnostic Product & Inventory REST API Connector
 *
 * Uses Node's native fetch (zero external npm packages) and forwards
 * `X-Tenant-Id` on every call. Exposes Phase 8.1 Tool adapters (`product_api.*`).
 */
export class ProductApiConnector {
  private readonly baseUrl: string;
  private readonly pathPrefix: string;
  private readonly auth: ProductApiAuth | undefined;
  private readonly fetchFn: typeof fetch;

  constructor(config: ProductApiConnectorConfig) {
    const trimmed = config.baseUrl.trim();
    if (!trimmed) {
      throw new Error("Product API baseUrl is required.");
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid Product API baseUrl: "${trimmed}".`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(
        `Product API baseUrl must use http or https (received "${parsed.protocol}").`,
      );
    }

    applyAuthHeaders({}, config.auth);

    this.baseUrl = trimmed.replace(/\/+$/, "");
    this.pathPrefix = (config.pathPrefix ?? "/api/v1")
      .replace(/\/+$/, "")
      .replace(/^(?!\/)/, "/");
    this.auth = config.auth;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async getProductBySku(
    tenantId: string,
    sku: string,
    signal?: AbortSignal,
  ): Promise<ExternalProduct | null> {
    const trimmedSku = sku.trim();
    if (!trimmedSku) {
      throw new Error("Product SKU cannot be empty.");
    }

    const url = `${this.baseUrl}${this.pathPrefix}/products/${encodeURIComponent(trimmedSku)}`;
    const response = await this.request(url, tenantId, signal);

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(
        `Product API error (${response.status} ${response.statusText}) while fetching SKU "${trimmedSku}".`,
      );
    }

    return mapProduct((await response.json()) as RawProduct);
  }

  async searchProducts(
    tenantId: string,
    query: string,
    limit = 10,
    signal?: AbortSignal,
  ): Promise<ExternalProduct[]> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new Error("Product search query cannot be empty.");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Product search limit must be an integer between 1 and 100.");
    }

    const params = new URLSearchParams({
      q: trimmed,
      limit: String(limit),
    });
    const url = `${this.baseUrl}${this.pathPrefix}/products?${params.toString()}`;
    const response = await this.request(url, tenantId, signal);

    if (!response.ok) {
      throw new Error(
        `Product API error (${response.status} ${response.statusText}) while searching products.`,
      );
    }

    const rows = (await response.json()) as RawProduct[];
    if (!Array.isArray(rows)) {
      throw new Error("Invalid Product API search response: expected array.");
    }

    return rows.map(mapProduct);
  }

  async getInventory(
    tenantId: string,
    sku: string,
    signal?: AbortSignal,
  ): Promise<ExternalInventory | null> {
    const trimmedSku = sku.trim();
    if (!trimmedSku) {
      throw new Error("Product SKU cannot be empty.");
    }

    const url = `${this.baseUrl}${this.pathPrefix}/products/${encodeURIComponent(trimmedSku)}/inventory`;
    const response = await this.request(url, tenantId, signal);

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(
        `Product API error (${response.status} ${response.statusText}) while fetching inventory for "${trimmedSku}".`,
      );
    }

    return mapInventory((await response.json()) as RawInventory, trimmedSku);
  }

  createTools(): Tool[] {
    const getProductTool: Tool<{ sku: string }, ExternalProduct | null> = {
      definition: {
        name: "product_api.get_product",
        version: 1,
        toolType: "product_api",
        description: "Fetch product details by SKU from external Product API.",
        inputSchema: {
          type: "object",
          properties: {
            sku: { type: "string", description: "Product SKU" },
          },
          required: ["sku"],
        },
      },
      execute: (input, context) =>
        this.getProductBySku(context.tenantId, input.sku, context.signal),
    };

    const searchTool: Tool<
      { query: string; limit?: number },
      ExternalProduct[]
    > = {
      definition: {
        name: "product_api.search_products",
        version: 1,
        toolType: "product_api",
        description: "Search external Product API catalog.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search text" },
            limit: { type: "number", description: "Max items (1–100)" },
          },
          required: ["query"],
        },
      },
      execute: (input, context) =>
        this.searchProducts(
          context.tenantId,
          input.query,
          input.limit,
          context.signal,
        ),
    };

    const inventoryTool: Tool<{ sku: string }, ExternalInventory | null> = {
      definition: {
        name: "product_api.get_inventory",
        version: 1,
        toolType: "product_api",
        description: "Fetch live inventory count by SKU from external Product API.",
        inputSchema: {
          type: "object",
          properties: {
            sku: { type: "string", description: "Product SKU" },
          },
          required: ["sku"],
        },
      },
      execute: (input, context) =>
        this.getInventory(context.tenantId, input.sku, context.signal),
    };

    return [
      getProductTool as unknown as Tool,
      searchTool as unknown as Tool,
      inventoryTool as unknown as Tool,
    ];
  }

  private async request(
    url: string,
    tenantId: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (!tenantId.trim()) {
      throw new Error("Tenant ID is required for Product API requests.");
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Tenant-Id": tenantId.trim(),
    };
    applyAuthHeaders(headers, this.auth);

    const init: RequestInit = { method: "GET", headers };
    if (signal !== undefined) {
      init.signal = signal;
    }

    return this.fetchFn(url, init);
  }
}
