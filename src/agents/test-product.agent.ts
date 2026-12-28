import { ProductAgent } from "./product.agent.js";
import type { ProductRecord, ProductRepository } from "./product.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

const now = new Date("2026-12-28T12:00:00Z");

const SAMPLE_LAPTOP: ProductRecord = {
  id: "aaaa1111-1111-4111-8111-111111111111",
  tenantId: "tenant-1",
  externalId: "EXT-PROD-1",
  sku: "SKU-LP-100",
  name: "ProBook Laptop 14",
  description: "14-inch business laptop with 16GB RAM and 512GB SSD.",
  price: 54999.5,
  status: "active",
  createdAt: now,
  updatedAt: now,
};

const SAMPLE_MOUSE: ProductRecord = {
  id: "bbbb2222-2222-4222-8222-222222222222",
  tenantId: "tenant-1",
  externalId: "EXT-PROD-2",
  sku: "SKU-MS-200",
  name: "Wireless Mouse",
  description: "Ergonomic Bluetooth mouse.",
  price: 1299,
  status: "archived",
  createdAt: now,
  updatedAt: now,
};

const CATALOG = [SAMPLE_LAPTOP, SAMPLE_MOUSE];

function createMockRepository(
  overrides: Partial<ProductRepository> = {},
): ProductRepository {
  return {
    async findById(tenantId, productId) {
      return (
        CATALOG.find((p) => p.tenantId === tenantId && p.id === productId) ??
        null
      );
    },
    async findBySku(tenantId, sku) {
      return (
        CATALOG.find(
          (p) =>
            p.tenantId === tenantId &&
            p.sku.toUpperCase() === sku.toUpperCase(),
        ) ?? null
      );
    },
    async findByExternalId(tenantId, externalId) {
      return (
        CATALOG.find(
          (p) => p.tenantId === tenantId && p.externalId === externalId,
        ) ?? null
      );
    },
    async searchProducts(tenantId, searchText, options) {
      const needle = searchText.toLowerCase();
      return CATALOG.filter((p) => {
        if (p.tenantId !== tenantId) return false;
        if (options.status && p.status !== options.status) return false;
        return (
          p.name.toLowerCase().includes(needle) ||
          p.sku.toLowerCase().includes(needle) ||
          (p.description ?? "").toLowerCase().includes(needle)
        );
      }).slice(0, options.limit);
    },
    ...overrides,
  };
}

async function testSkuLookupFromQuery(): Promise<void> {
  console.log("\nTest: SKU extracted from query returns exact product");

  const agent = new ProductAgent(createMockRepository());
  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Tell me details for sku-lp-100?",
  });

  assert(response.agentType === "product", "Expected product agentType.");
  assert(response.status === "completed", `Expected completed, got ${response.status}.`);
  assert(response.data?.matchedBy === "sku", "Expected matchedBy=sku.");
  assert(response.data?.products[0]?.sku === "SKU-LP-100", "Expected SKU-LP-100.");
  assert(response.summary.includes("ProBook Laptop 14"), "Expected summary to include product name.");

  console.log("PASS: SKU extracted from query returns exact product");
}

async function testProductIdLookupAndTenantIsolation(): Promise<void> {
  console.log("\nTest: productId lookup respects tenant isolation");

  const agent = new ProductAgent(createMockRepository());
  const found = await agent.execute({
    tenantId: "tenant-1",
    query: "Check product",
    context: { productId: SAMPLE_LAPTOP.id },
  });
  assert(found.status === "completed", "Expected completed for tenant-1.");
  assert(found.data?.matchedBy === "product_id", "Expected matchedBy=product_id.");

  const otherTenant = await agent.execute({
    tenantId: "tenant-2",
    query: "Check product",
    context: { productId: SAMPLE_LAPTOP.id },
  });
  assert(otherTenant.status === "needs_fallback", "Expected needs_fallback for tenant-2.");
  assert(otherTenant.data?.totalProductsReturned === 0, "Expected no cross-tenant leak.");

  console.log("PASS: productId lookup respects tenant isolation");
}

async function testExternalIdLookup(): Promise<void> {
  console.log("\nTest: Context externalId lookup");

  const agent = new ProductAgent(createMockRepository());
  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Fetch external product",
    context: { externalId: "EXT-PROD-1" },
  });

  assert(response.status === "completed", "Expected completed.");
  assert(response.data?.matchedBy === "external_id", "Expected matchedBy=external_id.");

  console.log("PASS: Context externalId lookup");
}

async function testSearchAndStatusFilter(): Promise<void> {
  console.log("\nTest: Keyword search strips filler and respects status filter");

  const agent = new ProductAgent(createMockRepository(), {
    defaultStatus: "active",
  });

  const laptop = await agent.execute({
    tenantId: "tenant-1",
    query: "What is the price of ProBook Laptop?",
  });
  assert(laptop.status === "completed", "Expected laptop match.");
  assert(laptop.data?.matchedBy === "search", "Expected matchedBy=search.");
  assert(laptop.data?.products[0]?.id === SAMPLE_LAPTOP.id, "Expected ProBook Laptop 14.");

  const archivedFilteredOut = await agent.execute({
    tenantId: "tenant-1",
    query: "Wireless Mouse",
  });
  assert(
    archivedFilteredOut.status === "needs_fallback",
    "Expected archived mouse to be excluded when defaultStatus=active.",
  );

  const archivedIncluded = await agent.execute({
    tenantId: "tenant-1",
    query: "Wireless Mouse",
    context: { status: "archived" },
  });
  assert(
    archivedIncluded.status === "completed",
    "Expected archived mouse when context.status=archived.",
  );

  console.log("PASS: Keyword search strips filler and respects status filter");
}

async function testRepositoryErrorReturnsFailed(): Promise<void> {
  console.log("\nTest: Repository error returns failed response cleanly");

  const agent = new ProductAgent(
    createMockRepository({
      async findBySku() {
        throw new Error("PostgreSQL read timeout");
      },
    }),
  );

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Price of SKU-LP-100",
  });

  assert(response.status === "failed", "Expected failed status.");
  assert(response.data === null, "Expected null data.");
  assert(response.error === "PostgreSQL read timeout", "Expected original error preserved.");

  console.log("PASS: Repository error returns failed response cleanly");
}

async function testValidation(): Promise<void> {
  console.log("\nTest: Request and constructor validation");

  const agent = new ProductAgent(createMockRepository());

  const cases: Array<() => Promise<unknown>> = [
    () => agent.execute({ tenantId: "  ", query: "laptop" }),
    () => agent.execute({ tenantId: "tenant-1", query: "  " }),
    () => agent.execute({ tenantId: "tenant-1", query: "laptop", topK: 0 }),
    () => agent.execute({ tenantId: "tenant-1", query: "laptop", topK: 51 }),
  ];

  for (const run of cases) {
    let threw = false;
    try {
      await run();
    } catch {
      threw = true;
    }
    assert(threw, "Expected validation error.");
  }

  let threwCtor = false;
  try {
    new ProductAgent(createMockRepository(), { maxProducts: 0 });
  } catch {
    threwCtor = true;
  }
  assert(threwCtor, "Expected constructor error for invalid maxProducts.");

  console.log("PASS: Request and constructor validation");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 6.3 Product Agent Unit Tests ===");
  await testSkuLookupFromQuery();
  await testProductIdLookupAndTenantIsolation();
  await testExternalIdLookup();
  await testSearchAndStatusFilter();
  await testRepositoryErrorReturnsFailed();
  await testValidation();
  console.log("\nALL PHASE 6.3 PRODUCT AGENT TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
