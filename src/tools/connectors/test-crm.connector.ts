import { ToolRegistryService } from "../tool-registry.service.js";

import { CrmConnector } from "./crm.connector.js";
import type { CrmCustomer, CrmOrderSummary } from "./crm.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeJsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });
}

async function testCustomerAndOrderLookupsWithTenantHeader(): Promise<void> {
  console.log("\nTest: CRM lookups send auth + X-Tenant-Id and normalize fields");

  const captured: Array<{ url: string; tenant: string; auth: string }> = [];

  const connector = new CrmConnector({
    baseUrl: "https://crm.example.com/",
    auth: { type: "api_key", headerName: "X-API-Key", apiKey: "crm-secret" },
    fetchFn: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      captured.push({
        url,
        tenant: headers.get("X-Tenant-Id") ?? "",
        auth: headers.get("X-API-Key") ?? "",
      });

      if (url.endsWith("/customers/C-99")) {
        return makeJsonResponse({ message: "Not found" }, 404, "Not Found");
      }
      if (url.includes("/customers/C-42/orders")) {
        return makeJsonResponse([
          {
            id: "o1",
            order_number: "ORD-500",
            status: "delivered",
            total_amount: "1299.50",
            currency: "INR",
            created_at: "2026-12-20T08:00:00Z",
          },
        ]);
      }
      if (url.includes("/customers?email=")) {
        return makeJsonResponse([
          {
            external_id: "C-42",
            first_name: "Priya",
            last_name: "Sharma",
            email: "priya@example.com",
            status: "active",
          },
        ]);
      }
      return makeJsonResponse({
        external_id: "C-42",
        first_name: "Priya",
        last_name: "Sharma",
        email: "priya@example.com",
        status: "active",
      });
    },
  });

  const registry = new ToolRegistryService();
  for (const tool of connector.createTools()) {
    registry.register(tool);
  }
  assert(
    registry.listDefinitions("crm").length === 3,
    "Expected 3 CRM tools registered.",
  );

  const byEmail = await registry.execute<CrmCustomer | null>(
    "crm.find_customer_by_email",
    { email: "priya@example.com" },
    { tenantId: "tenant-1" },
  );
  assert(byEmail.status === "succeeded", "Expected succeeded.");
  assert(byEmail.data?.externalId === "C-42", "Expected C-42.");

  const orders = await registry.execute<CrmOrderSummary[]>(
    "crm.list_orders",
    { customerExternalId: "C-42", limit: 5 },
    { tenantId: "tenant-1" },
  );
  assert(orders.status === "succeeded", "Expected succeeded.");
  assert(orders.data?.[0]?.totalAmount === 1299.5, "Expected numeric totalAmount.");

  const missing = await connector.getCustomer("tenant-1", "C-99");
  assert(missing === null, "Expected null on 404.");

  assert(
    captured.every((c) => c.tenant === "tenant-1" && c.auth === "crm-secret"),
    "Expected X-Tenant-Id and X-API-Key on every request.",
  );

  console.log("PASS: CRM lookups send auth + X-Tenant-Id and normalize fields");
}

function testValidation(): void {
  console.log("\nTest: Validates CRM baseUrl and auth");

  for (const badUrl of ["", "ftp://crm.example.com", "bad-url"]) {
    let threw = false;
    try {
      new CrmConnector({ baseUrl: badUrl });
    } catch {
      threw = true;
    }
    assert(threw, `Expected error for "${badUrl}".`);
  }

  let threwAuth = false;
  try {
    new CrmConnector({
      baseUrl: "https://crm.example.com",
      auth: { type: "api_key", headerName: "X-API-Key", apiKey: "  " },
    });
  } catch {
    threwAuth = true;
  }
  assert(threwAuth, "Expected error for blank apiKey.");

  console.log("PASS: Validates CRM baseUrl and auth");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 8.4 CRM Connector Unit Tests ===");
  await testCustomerAndOrderLookupsWithTenantHeader();
  testValidation();
  console.log("\nALL PHASE 8.4 CRM CONNECTOR TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
