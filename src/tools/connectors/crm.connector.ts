import type { Tool } from "../tool.types.js";

import type {
  CrmAuth,
  CrmConnectorConfig,
  CrmCustomer,
  CrmOrderSummary,
} from "./crm.types.js";

interface RawCrmCustomer {
  id?: string | number;
  externalId?: string;
  external_id?: string;
  firstName?: string;
  first_name?: string;
  lastName?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  status?: string;
}

interface RawCrmOrder {
  id?: string | number;
  externalId?: string;
  external_id?: string;
  orderNumber?: string;
  order_number?: string;
  status?: string;
  totalAmount?: number | string;
  total_amount?: number | string;
  currency?: string;
  createdAt?: string;
  created_at?: string;
}

function mapCustomer(raw: RawCrmCustomer): CrmCustomer {
  return {
    externalId: String(raw.externalId ?? raw.external_id ?? raw.id ?? ""),
    firstName: raw.firstName ?? raw.first_name ?? "",
    lastName: raw.lastName ?? raw.last_name ?? null,
    email: raw.email ?? null,
    phone: raw.phone ?? null,
    status: raw.status ?? "active",
  };
}

function mapOrder(raw: RawCrmOrder): CrmOrderSummary {
  return {
    externalId: String(raw.externalId ?? raw.external_id ?? raw.id ?? ""),
    orderNumber: raw.orderNumber ?? raw.order_number ?? "",
    status: raw.status ?? "pending",
    totalAmount: Number(raw.totalAmount ?? raw.total_amount ?? 0),
    currency: raw.currency ?? "INR",
    createdAt: raw.createdAt ?? raw.created_at ?? "",
  };
}

function applyAuthHeaders(
  headers: Record<string, string>,
  auth: CrmAuth | undefined,
): void {
  if (!auth) return;

  if (auth.type === "bearer") {
    const token = auth.token.trim();
    if (!token) {
      throw new Error("CRM bearer token cannot be empty.");
    }
    headers["Authorization"] = `Bearer ${token}`;
    return;
  }

  const headerName = auth.headerName.trim();
  const apiKey = auth.apiKey.trim();
  if (!headerName || !apiKey) {
    throw new Error("CRM api_key auth requires headerName and apiKey.");
  }
  headers[headerName] = apiKey;
}

/**
 * Phase 8.4 — Vendor-Agnostic REST CRM Connector
 *
 * Uses Node's native fetch (zero external npm packages) and forwards the
 * tenantId via `X-Tenant-Id` header so multi-tenant CRM gateways can enforce
 * isolation. Exposes Phase 8.1 Tool adapters (`crm.*`).
 */
export class CrmConnector {
  private readonly baseUrl: string;
  private readonly pathPrefix: string;
  private readonly auth: CrmAuth | undefined;
  private readonly fetchFn: typeof fetch;

  constructor(config: CrmConnectorConfig) {
    const trimmed = config.baseUrl.trim();
    if (!trimmed) {
      throw new Error("CRM baseUrl is required.");
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid CRM baseUrl: "${trimmed}".`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(
        `CRM baseUrl must use http or https (received "${parsed.protocol}").`,
      );
    }

    // Validate auth eagerly on construction.
    applyAuthHeaders({}, config.auth);

    this.baseUrl = trimmed.replace(/\/+$/, "");
    this.pathPrefix = (config.pathPrefix ?? "/api/v1")
      .replace(/\/+$/, "")
      .replace(/^(?!\/)/, "/");
    this.auth = config.auth;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async getCustomer(
    tenantId: string,
    externalId: string,
    signal?: AbortSignal,
  ): Promise<CrmCustomer | null> {
    if (!externalId.trim()) {
      throw new Error("CRM externalId cannot be empty.");
    }

    const url = `${this.baseUrl}${this.pathPrefix}/customers/${encodeURIComponent(externalId.trim())}`;
    const response = await this.request(url, tenantId, signal);

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(
        `CRM API error (${response.status} ${response.statusText}) while fetching customer.`,
      );
    }

    return mapCustomer((await response.json()) as RawCrmCustomer);
  }

  async findCustomerByEmail(
    tenantId: string,
    email: string,
    signal?: AbortSignal,
  ): Promise<CrmCustomer | null> {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      throw new Error("CRM email cannot be empty.");
    }

    const params = new URLSearchParams({ email: trimmedEmail });
    const url = `${this.baseUrl}${this.pathPrefix}/customers?${params.toString()}`;
    const response = await this.request(url, tenantId, signal);

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(
        `CRM API error (${response.status} ${response.statusText}) while searching customer by email.`,
      );
    }

    const payload = (await response.json()) as RawCrmCustomer | RawCrmCustomer[];
    if (Array.isArray(payload)) {
      return payload[0] ? mapCustomer(payload[0]) : null;
    }
    return payload ? mapCustomer(payload) : null;
  }

  async listOrders(
    tenantId: string,
    customerExternalId: string,
    limit = 10,
    signal?: AbortSignal,
  ): Promise<CrmOrderSummary[]> {
    if (!customerExternalId.trim()) {
      throw new Error("CRM customerExternalId cannot be empty.");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("CRM order limit must be an integer between 1 and 100.");
    }

    const params = new URLSearchParams({ limit: String(limit) });
    const url = `${this.baseUrl}${this.pathPrefix}/customers/${encodeURIComponent(customerExternalId.trim())}/orders?${params.toString()}`;
    const response = await this.request(url, tenantId, signal);

    if (response.status === 404) {
      return [];
    }

    if (!response.ok) {
      throw new Error(
        `CRM API error (${response.status} ${response.statusText}) while listing orders.`,
      );
    }

    const rows = (await response.json()) as RawCrmOrder[];
    if (!Array.isArray(rows)) {
      throw new Error("Invalid CRM orders response: expected array.");
    }

    return rows.map(mapOrder);
  }

  createTools(): Tool[] {
    const getCustomerTool: Tool<
      { externalId: string },
      CrmCustomer | null
    > = {
      definition: {
        name: "crm.get_customer",
        version: 1,
        toolType: "crm",
        description: "Fetch a CRM customer by external ID.",
        inputSchema: {
          type: "object",
          properties: {
            externalId: { type: "string", description: "CRM customer ID" },
          },
          required: ["externalId"],
        },
      },
      execute: (input, context) =>
        this.getCustomer(context.tenantId, input.externalId, context.signal),
    };

    const findByEmailTool: Tool<{ email: string }, CrmCustomer | null> = {
      definition: {
        name: "crm.find_customer_by_email",
        version: 1,
        toolType: "crm",
        description: "Find a CRM customer by email address.",
        inputSchema: {
          type: "object",
          properties: {
            email: { type: "string", description: "Customer email" },
          },
          required: ["email"],
        },
      },
      execute: (input, context) =>
        this.findCustomerByEmail(context.tenantId, input.email, context.signal),
    };

    const listOrdersTool: Tool<
      { customerExternalId: string; limit?: number },
      CrmOrderSummary[]
    > = {
      definition: {
        name: "crm.list_orders",
        version: 1,
        toolType: "crm",
        description: "List recent CRM orders for a customer.",
        inputSchema: {
          type: "object",
          properties: {
            customerExternalId: {
              type: "string",
              description: "CRM customer ID",
            },
            limit: { type: "number", description: "Max orders (1–100)" },
          },
          required: ["customerExternalId"],
        },
      },
      execute: (input, context) =>
        this.listOrders(
          context.tenantId,
          input.customerExternalId,
          input.limit,
          context.signal,
        ),
    };

    return [
      getCustomerTool as unknown as Tool,
      findByEmailTool as unknown as Tool,
      listOrdersTool as unknown as Tool,
    ];
  }

  private async request(
    url: string,
    tenantId: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (!tenantId.trim()) {
      throw new Error("Tenant ID is required for CRM API requests.");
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
