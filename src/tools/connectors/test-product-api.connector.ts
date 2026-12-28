import { ToolRegistryService } from "../tool-registry.service.js";

import { ProductApiConnector } from "./product-api.connector.js";
import type { ExternalInventory, ExternalProduct } from "./product-api.types.js";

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

async function testProductAndInventoryLookups(): Promise<void> {
  console.log("\nTest: Product API lookups normalize fields and forward X-Tenant-Id");

  const capturedHeaders: Array<{ tenant: string; auth: string }> = [];

  const connector = new ProductApiConnector({
    baseUrl: "https://catalog.example.com",
    auth: { type: "bearer", token: "cat-token" },
    fetchFn: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      capturedHeaders.push({
        tenant: headers.get("X-Tenant-Id") ?? "",
        auth: headers.get("Authorization") ?? "",
      });

      if (url.endsWith("/products/SKU-404")) {
        return makeJsonResponse({ error: "Not found" }, 404, "Not Found");
      }
      if (url.endsWith("/products/SKU-LP-100/inventory")) {
        return makeJsonResponse({
          sku: "SKU-LP-100",
          quantity: "15",
          reserved_quantity: "3",
        });
      }
      if (url.includes("/products?q=")) {
        return makeJsonResponse([
          {
            external_id: "p1",
            sku: "SKU-LP-100",
            name: "ProBook Laptop 14",
            price: "54999.50",
            currency: "INR",
            status: "active",
          },
        ]);
      }
      return makeJsonResponse({
        external_id: "p1",
        sku: "SKU-LP-100",
        name: "ProBook Laptop 14",
        price: "54999.50",
        currency: "INR",
        status: "active",
      });
    },
  });

  const registry = new ToolRegistryService();
  for (const tool of connector.createTools()) {
    registry.register(tool);
  }
  assert(
    registry.listDefinitions("product_api").length === 3,
    "Expected 3 product_api tools registered.",
  );

  const product = await registry.execute<ExternalProduct | null>(
    "product_api.get_product",
    { sku: "SKU-LP-100" },
    { tenantId: "tenant-1" },
  );
  assert(product.status === "succeeded", "Expected succeeded.");
  assert(product.data?.price === 54999.5, "Expected numeric price.");

  const inv = await registry.execute<ExternalInventory | null>(
    "product_api.get_inventory",
    { sku: "SKU-LP-100" },
    { tenantId: "tenant-1" },
  );
  assert(inv.status === "succeeded", "Expected succeeded.");
  assert(inv.data?.availableQuantity === 12, `Expected 15-3=12, got ${inv.data?.availableQuantity}.`);

  const search = await registry.execute<ExternalProduct[]>(
    "product_api.search_products",
    { query: "ProBook", limit: 5 },
    { tenantId: "tenant-1" },
  );
  assert(search.status === "succeeded" && search.data?.length === 1, "Expected 1 product.");

  const missing = await connector.getProductBySku("tenant-1", "SKU-404");
  assert(missing === null, "Expected null on 404.");

  assert(
    capturedHeaders.every(
      (h) => h.tenant === "tenant-1" && h.auth === "Bearer cat-token",
    ),
    "Expected X-Tenant-Id and Bearer token on every call.",
  );

  console.log("PASS: Product API lookups normalize fields and forward X-Tenant-Id");
}

function testValidation(): void {
  console.log("\nTest: Validates Product API baseUrl and auth");

  for (const badUrl of ["", "ftp://catalog.example.com", "not-a-url"]) {
    let threw = false;
    try {
      new ProductApiConnector({ baseUrl: badUrl });
    } catch {
      threw = true;
    }
    assert(threw, `Expected error for "${badUrl}".`);
  }

  let threwAuth = false;
  try {
    new ProductApiConnector({
      baseUrl: "https://catalog.example.com",
      auth: { type: "bearer", token: "  " },
    });
  } catch {
    threwAuth = true;
  }
  assert(threwAuth, "Expected error for blank bearer token.");

  console.log("PASS: Validates Product API baseUrl and auth");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 8.5 Product/API Connector Unit Tests ===");
  await testProductAndInventoryLookups();
  testValidation();
  console.log("\nALL PHASE 8.5 PRODUCT/API CONNECTOR TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
