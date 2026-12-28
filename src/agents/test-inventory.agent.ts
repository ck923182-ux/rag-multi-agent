import { InventoryAgent } from "./inventory.agent.js";
import type { InventoryRecord, InventoryRepository } from "./inventory.types.js";
import { ProductAgent } from "./product.agent.js";
import type { ProductRecord, ProductRepository } from "./product.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

const now = new Date("2026-12-28T13:00:00Z");

const PRODUCTS: ProductRecord[] = [
  {
    id: "p1",
    tenantId: "tenant-1",
    externalId: null,
    sku: "SKU-IN-STOCK",
    name: "ProBook Laptop",
    description: "In stock laptop",
    price: 55000,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "p2",
    tenantId: "tenant-1",
    externalId: null,
    sku: "SKU-LOW",
    name: "USB-C Dock",
    description: "Low stock dock",
    price: 4500,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "p3",
    tenantId: "tenant-1",
    externalId: null,
    sku: "SKU-OOS",
    name: "Mechanical Keyboard",
    description: "Out of stock keyboard",
    price: 3500,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "p4",
    tenantId: "tenant-1",
    externalId: null,
    sku: "SKU-NO-INV",
    name: "Monitor Stand",
    description: "No inventory row yet",
    price: 2200,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
];

const INVENTORY: InventoryRecord[] = [
  {
    id: "i1",
    tenantId: "tenant-1",
    productId: "p1",
    quantity: 20,
    reservedQuantity: 4,
    availableQuantity: 16,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "i2",
    tenantId: "tenant-1",
    productId: "p2",
    quantity: 8,
    reservedQuantity: 5,
    availableQuantity: 3,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "i3",
    tenantId: "tenant-1",
    productId: "p3",
    quantity: 5,
    reservedQuantity: 5,
    availableQuantity: 0,
    createdAt: now,
    updatedAt: now,
  },
];

function createProductRepo(): ProductRepository {
  return {
    async findById(tenantId, id) {
      return PRODUCTS.find((p) => p.tenantId === tenantId && p.id === id) ?? null;
    },
    async findBySku(tenantId, sku) {
      return (
        PRODUCTS.find(
          (p) => p.tenantId === tenantId && p.sku.toUpperCase() === sku.toUpperCase(),
        ) ?? null
      );
    },
    async findByExternalId(tenantId, externalId) {
      return (
        PRODUCTS.find((p) => p.tenantId === tenantId && p.externalId === externalId) ??
        null
      );
    },
    async searchProducts(tenantId, searchText, options) {
      const needle = searchText.toLowerCase();
      return PRODUCTS.filter(
        (p) =>
          p.tenantId === tenantId &&
          (p.name.toLowerCase().includes(needle) ||
            p.sku.toLowerCase().includes(needle) ||
            (p.description ?? "").toLowerCase().includes(needle)),
      ).slice(0, options.limit);
    },
  };
}

function createInventoryRepo(
  overrides: Partial<InventoryRepository> = {},
): InventoryRepository {
  return {
    async findByProductId(tenantId, productId) {
      return (
        INVENTORY.find(
          (r) => r.tenantId === tenantId && r.productId === productId,
        ) ?? null
      );
    },
    async findByProductIds(tenantId, productIds) {
      return INVENTORY.filter(
        (r) => r.tenantId === tenantId && productIds.includes(r.productId),
      );
    },
    ...overrides,
  };
}

async function testStockStatusClassification(): Promise<void> {
  console.log("\nTest: Classifies in_stock, low_stock, out_of_stock, and unknown");

  const agent = new InventoryAgent(
    {
      products: new ProductAgent(createProductRepo()),
      inventory: createInventoryRepo(),
    },
    { lowStockThreshold: 5 },
  );

  const inStock = await agent.execute({
    tenantId: "tenant-1",
    query: "Is SKU-IN-STOCK available?",
  });
  assert(inStock.status === "completed", "Expected completed.");
  assert(inStock.data?.items[0]?.stockStatus === "in_stock", "Expected in_stock.");
  assert(inStock.data?.items[0]?.availableQuantity === 16, "Expected 20 - 4 = 16.");

  const lowStock = await agent.execute({
    tenantId: "tenant-1",
    query: "Stock for SKU-LOW",
  });
  assert(lowStock.data?.items[0]?.stockStatus === "low_stock", "Expected low_stock.");
  assert(lowStock.data?.items[0]?.availableQuantity === 3, "Expected 8 - 5 = 3.");
  assert(
    lowStock.warnings.some((w) => w.includes("Low stock")),
    "Expected low stock warning.",
  );

  const outOfStock = await agent.execute({
    tenantId: "tenant-1",
    query: "Stock for SKU-OOS",
  });
  assert(outOfStock.data?.items[0]?.stockStatus === "out_of_stock", "Expected out_of_stock.");
  assert(outOfStock.data?.items[0]?.availableQuantity === 0, "Expected 5 - 5 = 0.");
  assert(
    outOfStock.warnings.some((w) => w.includes("Out of stock")),
    "Expected out of stock warning.",
  );

  const unknown = await agent.execute({
    tenantId: "tenant-1",
    query: "Stock for SKU-NO-INV",
  });
  assert(unknown.data?.items[0]?.stockStatus === "unknown", "Expected unknown.");
  assert(
    unknown.warnings.some((w) => w.includes("No inventory record")),
    "Expected missing inventory warning.",
  );

  console.log("PASS: Classifies in_stock, low_stock, out_of_stock, and unknown");
}

async function testMultiProductSummaryAndCounts(): Promise<void> {
  console.log("\nTest: Aggregates counts across multiple matching products");

  const agent = new InventoryAgent(
    {
      products: new ProductAgent(createProductRepo()),
      inventory: createInventoryRepo(),
    },
    { lowStockThreshold: 5 },
  );

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "stock",
    topK: 10,
  });

  assert(response.status === "completed", "Expected completed.");
  assert(response.data?.totalItems === 3, "Expected 3 products matching 'stock'.");
  assert(response.data?.inStockCount === 1, "Expected inStockCount=1.");
  assert(response.data?.lowStockCount === 1, "Expected lowStockCount=1.");
  assert(response.data?.outOfStockCount === 1, "Expected outOfStockCount=1.");

  console.log("PASS: Aggregates counts across multiple matching products");
}

async function testProductNotFoundAndTenantIsolation(): Promise<void> {
  console.log("\nTest: Missing product or other tenant returns needs_fallback");

  const agent = new InventoryAgent({
    products: new ProductAgent(createProductRepo()),
    inventory: createInventoryRepo(),
  });

  const missing = await agent.execute({
    tenantId: "tenant-1",
    query: "SKU-DOES-NOT-EXIST",
  });
  assert(missing.status === "needs_fallback", "Expected needs_fallback.");
  assert(missing.data?.totalItems === 0, "Expected 0 items.");

  const otherTenant = await agent.execute({
    tenantId: "tenant-2",
    query: "SKU-IN-STOCK",
  });
  assert(otherTenant.status === "needs_fallback", "Expected needs_fallback for tenant-2.");

  console.log("PASS: Missing product or other tenant returns needs_fallback");
}

async function testInventoryErrorReturnsFailed(): Promise<void> {
  console.log("\nTest: Inventory repository error returns failed cleanly");

  const agent = new InventoryAgent({
    products: new ProductAgent(createProductRepo()),
    inventory: createInventoryRepo({
      async findByProductIds() {
        throw new Error("Inventory query timeout");
      },
    }),
  });

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "SKU-IN-STOCK",
  });

  assert(response.status === "failed", "Expected failed status.");
  assert(response.data === null, "Expected null data.");
  assert(response.error === "Inventory query timeout", "Expected error message preserved.");

  console.log("PASS: Inventory repository error returns failed cleanly");
}

async function testValidation(): Promise<void> {
  console.log("\nTest: Request and constructor validation");

  const agent = new InventoryAgent({
    products: new ProductAgent(createProductRepo()),
    inventory: createInventoryRepo(),
  });

  let threwTenant = false;
  try {
    await agent.execute({ tenantId: "   ", query: "SKU-IN-STOCK" });
  } catch {
    threwTenant = true;
  }
  assert(threwTenant, "Expected error for blank tenantId.");

  let threwThreshold = false;
  try {
    new InventoryAgent({}, { lowStockThreshold: -1 });
  } catch {
    threwThreshold = true;
  }
  assert(threwThreshold, "Expected error for negative lowStockThreshold.");

  console.log("PASS: Request and constructor validation");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 6.4 Inventory Integration Unit Tests ===");
  await testStockStatusClassification();
  await testMultiProductSummaryAndCounts();
  await testProductNotFoundAndTenantIsolation();
  await testInventoryErrorReturnsFailed();
  await testValidation();
  console.log("\nALL PHASE 6.4 INVENTORY INTEGRATION TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
