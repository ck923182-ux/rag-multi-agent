import { UserCrmAgent } from "./user-crm.agent.js";
import type {
  CustomerRecord,
  OrderWithItems,
  UserCrmRepository,
} from "./user-crm.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

const now = new Date("2026-12-28T10:00:00Z");

const SAMPLE_CUSTOMER: CustomerRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  tenantId: "tenant-1",
  externalId: "CRM-42",
  firstName: "Priya",
  lastName: "Sharma",
  email: "priya@example.com",
  phone: "+91-9876543210",
  status: "active",
  createdAt: now,
  updatedAt: now,
};

const SAMPLE_ORDER: OrderWithItems = {
  id: "22222222-2222-4222-8222-222222222222",
  tenantId: "tenant-1",
  customerId: SAMPLE_CUSTOMER.id,
  externalId: "EXT-ORD-1001",
  orderNumber: "ORD-1001",
  status: "shipped",
  totalAmount: 54999.5,
  currency: "INR",
  createdAt: now,
  updatedAt: now,
  items: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      orderId: "22222222-2222-4222-8222-222222222222",
      productId: "44444444-4444-4444-8444-444444444444",
      quantity: 1,
      unitPrice: 54999.5,
      createdAt: now,
    },
  ],
};

function createMockRepository(
  overrides: Partial<UserCrmRepository> = {},
): UserCrmRepository {
  return {
    async findCustomerById(tenantId, customerId) {
      if (tenantId === SAMPLE_CUSTOMER.tenantId && customerId === SAMPLE_CUSTOMER.id) {
        return SAMPLE_CUSTOMER;
      }
      return null;
    },
    async findCustomerByEmail(tenantId, email) {
      if (
        tenantId === SAMPLE_CUSTOMER.tenantId &&
        email.toLowerCase() === SAMPLE_CUSTOMER.email?.toLowerCase()
      ) {
        return SAMPLE_CUSTOMER;
      }
      return null;
    },
    async findCustomerByExternalId(tenantId, externalId) {
      if (
        tenantId === SAMPLE_CUSTOMER.tenantId &&
        externalId === SAMPLE_CUSTOMER.externalId
      ) {
        return SAMPLE_CUSTOMER;
      }
      return null;
    },
    async findOrderByNumber(tenantId, orderNumber) {
      if (
        tenantId === SAMPLE_ORDER.tenantId &&
        orderNumber.toUpperCase() === SAMPLE_ORDER.orderNumber.toUpperCase()
      ) {
        return SAMPLE_ORDER;
      }
      return null;
    },
    async findOrdersByCustomerId(tenantId, customerId) {
      if (
        tenantId === SAMPLE_ORDER.tenantId &&
        customerId === SAMPLE_CUSTOMER.id
      ) {
        return [SAMPLE_ORDER];
      }
      return [];
    },
    ...overrides,
  };
}

async function testOrderNumberLookupFromQuery(): Promise<void> {
  console.log("\nTest: Order number extracted from query returns order + customer");

  const agent = new UserCrmAgent(createMockRepository());
  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Where is my order ord-1001?",
  });

  assert(response.agentType === "user_crm", "Expected user_crm type.");
  assert(response.status === "completed", `Expected completed, got ${response.status}.`);
  assert(response.data?.matchedBy === "order_number", "Expected matchedBy=order_number.");
  assert(response.data?.orders[0]?.orderNumber === "ORD-1001", "Expected ORD-1001.");
  assert(response.data?.orders[0]?.items.length === 1, "Expected 1 order item.");
  assert(response.data?.customer?.email === "priya@example.com", "Expected order owner.");
  assert(response.summary.includes("ORD-1001"), "Expected summary to mention ORD-1001.");

  console.log("PASS: Order number extracted from query returns order + customer");
}

async function testEmailLookupCaseInsensitive(): Promise<void> {
  console.log("\nTest: Case-insensitive email lookup returns customer and orders");

  const agent = new UserCrmAgent(createMockRepository());
  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Check recent orders for PRIYA@EXAMPLE.COM",
  });

  assert(response.status === "completed", `Expected completed, got ${response.status}.`);
  assert(response.data?.matchedBy === "email", "Expected matchedBy=email.");
  assert(response.data?.customer?.firstName === "Priya", "Expected Priya.");
  assert(response.data?.totalOrdersReturned === 1, "Expected 1 order returned.");

  console.log("PASS: Case-insensitive email lookup returns customer and orders");
}

async function testContextCustomerIdLookupAndTenantIsolation(): Promise<void> {
  console.log("\nTest: Context customerId lookup respects tenant isolation");

  const agent = new UserCrmAgent(createMockRepository());
  const found = await agent.execute({
    tenantId: "tenant-1",
    query: "Show my profile",
    context: { customerId: SAMPLE_CUSTOMER.id },
  });
  assert(found.status === "completed", "Expected completed for matching tenant.");
  assert(found.data?.matchedBy === "customer_id", "Expected matchedBy=customer_id.");

  const otherTenant = await agent.execute({
    tenantId: "tenant-2",
    query: "Show my profile",
    context: { customerId: SAMPLE_CUSTOMER.id },
  });
  assert(otherTenant.status === "needs_fallback", "Expected needs_fallback for other tenant.");
  assert(otherTenant.data?.customer === null, "Expected no cross-tenant customer leak.");

  console.log("PASS: Context customerId lookup respects tenant isolation");
}

async function testExternalIdLookup(): Promise<void> {
  console.log("\nTest: Context externalId lookup");

  const agent = new UserCrmAgent(createMockRepository());
  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Fetch CRM profile",
    context: { externalId: "CRM-42" },
  });

  assert(response.status === "completed", "Expected completed for externalId.");
  assert(response.data?.matchedBy === "external_id", "Expected matchedBy=external_id.");

  console.log("PASS: Context externalId lookup");
}

async function testNoIdentifierReturnsNeedsFallback(): Promise<void> {
  console.log("\nTest: No identifier in query or context returns needs_fallback");

  const agent = new UserCrmAgent(createMockRepository());
  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "What is your return policy?",
  });

  assert(response.status === "needs_fallback", "Expected needs_fallback.");
  assert(response.data?.matchedBy === "none", "Expected matchedBy=none.");
  assert(response.warnings.length > 0, "Expected warning message.");

  console.log("PASS: No identifier in query or context returns needs_fallback");
}

async function testRepositoryErrorReturnsFailed(): Promise<void> {
  console.log("\nTest: Repository error returns failed response cleanly");

  const agent = new UserCrmAgent(
    createMockRepository({
      async findOrderByNumber() {
        throw new Error("Connection reset by peer");
      },
    }),
  );

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Status of ORD-1001",
  });

  assert(response.status === "failed", "Expected failed status.");
  assert(response.data === null, "Expected null data.");
  assert(response.error === "Connection reset by peer", "Expected error message preserved.");

  console.log("PASS: Repository error returns failed response cleanly");
}

async function testValidation(): Promise<void> {
  console.log("\nTest: Request and constructor validation");

  const agent = new UserCrmAgent(createMockRepository());

  const cases: Array<() => Promise<unknown>> = [
    () => agent.execute({ tenantId: "   ", query: "ORD-1001" }),
    () => agent.execute({ tenantId: "tenant-1", query: "   " }),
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

  let threwMax = false;
  try {
    new UserCrmAgent(createMockRepository(), { maxOrders: 0 });
  } catch {
    threwMax = true;
  }
  assert(threwMax, "Expected constructor error for invalid maxOrders.");

  console.log("PASS: Request and constructor validation");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 6.2 User/CRM Agent Unit Tests ===");
  await testOrderNumberLookupFromQuery();
  await testEmailLookupCaseInsensitive();
  await testContextCustomerIdLookupAndTenantIsolation();
  await testExternalIdLookup();
  await testNoIdentifierReturnsNeedsFallback();
  await testRepositoryErrorReturnsFailed();
  await testValidation();
  console.log("\nALL PHASE 6.2 USER/CRM AGENT TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
