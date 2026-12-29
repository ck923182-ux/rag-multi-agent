import type {
  CustomerRecord,
  InventoryRecord,
  InventoryRepository,
  OrderWithItems,
  ProductRecord,
  ProductRepository,
  UserCrmRepository,
} from "../src/agents/index.js";
import type { KbDocumentFreshnessInput } from "../src/knowledge/index.js";
import type { SearchServiceResult } from "../src/search/index.js";

export const DEMO_TENANT_ID = "shopeasy-india";
export const DEMO_TENANT_NAME = "ShopEasy India";

const now = new Date("2026-12-29T09:00:00Z");

export const DEMO_CUSTOMERS: CustomerRecord[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    tenantId: DEMO_TENANT_ID,
    externalId: "CRM-PRIYA-01",
    firstName: "Priya",
    lastName: "Sharma",
    email: "priya@shopeasy.in",
    phone: "+91-9876543210",
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "11111111-1111-4111-8111-222222222222",
    tenantId: DEMO_TENANT_ID,
    externalId: "CRM-ARJUN-02",
    firstName: "Arjun",
    lastName: "Mehta",
    email: "arjun@shopeasy.in",
    phone: "+91-9811122233",
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
];

export const DEMO_PRODUCTS: ProductRecord[] = [
  {
    id: "aaaa1111-1111-4111-8111-111111111111",
    tenantId: DEMO_TENANT_ID,
    externalId: "EXT-LP-100",
    sku: "SKU-LP-100",
    name: "ProBook Laptop 14",
    description: "14-inch business laptop with 16GB RAM, 512GB SSD, 1-year warranty.",
    price: 54999.5,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "bbbb2222-2222-4222-8222-222222222222",
    tenantId: DEMO_TENANT_ID,
    externalId: "EXT-DC-200",
    sku: "SKU-DC-200",
    name: "USB-C Pro Dock",
    description: "Dual-4K USB-C docking station with 100W power delivery.",
    price: 4499,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "cccc3333-3333-4333-8333-333333333333",
    tenantId: DEMO_TENANT_ID,
    externalId: "EXT-KB-300",
    sku: "SKU-KB-300",
    name: "Mechanical Keyboard K8",
    description: "Wireless tactile mechanical keyboard with RGB backlight.",
    price: 3499,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
];

export const DEMO_INVENTORY: InventoryRecord[] = [
  {
    id: "inv-1",
    tenantId: DEMO_TENANT_ID,
    productId: DEMO_PRODUCTS[0]!.id,
    quantity: 22,
    reservedQuantity: 4,
    availableQuantity: 18,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "inv-2",
    tenantId: DEMO_TENANT_ID,
    productId: DEMO_PRODUCTS[1]!.id,
    quantity: 7,
    reservedQuantity: 4,
    availableQuantity: 3,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "inv-3",
    tenantId: DEMO_TENANT_ID,
    productId: DEMO_PRODUCTS[2]!.id,
    quantity: 5,
    reservedQuantity: 5,
    availableQuantity: 0,
    createdAt: now,
    updatedAt: now,
  },
];

export const DEMO_ORDERS: OrderWithItems[] = [
  {
    id: "22222222-2222-4222-8222-111111111111",
    tenantId: DEMO_TENANT_ID,
    customerId: DEMO_CUSTOMERS[0]!.id,
    externalId: "EXT-ORD-1001",
    orderNumber: "ORD-1001",
    status: "shipped",
    totalAmount: 54999.5,
    currency: "INR",
    createdAt: new Date("2026-12-26T08:00:00Z"),
    updatedAt: new Date("2026-12-28T14:30:00Z"),
    items: [
      {
        id: "oi-1",
        orderId: "22222222-2222-4222-8222-111111111111",
        productId: DEMO_PRODUCTS[0]!.id,
        quantity: 1,
        unitPrice: 54999.5,
        createdAt: new Date("2026-12-26T08:00:00Z"),
      },
    ],
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    tenantId: DEMO_TENANT_ID,
    customerId: DEMO_CUSTOMERS[1]!.id,
    externalId: "EXT-ORD-1002",
    orderNumber: "ORD-1002",
    status: "delivered",
    totalAmount: 4499,
    currency: "INR",
    createdAt: new Date("2026-12-20T10:00:00Z"),
    updatedAt: new Date("2026-12-23T17:15:00Z"),
    items: [
      {
        id: "oi-2",
        orderId: "22222222-2222-4222-8222-222222222222",
        productId: DEMO_PRODUCTS[1]!.id,
        quantity: 1,
        unitPrice: 4499,
        createdAt: new Date("2026-12-20T10:00:00Z"),
      },
    ],
  },
];

export interface DemoKbChunk {
  chunkId: string;
  documentId: string;
  title: string;
  sourceType: string;
  sourceUrl: string;
  content: string;
  keywords: string[];
}

export const DEMO_KB_CHUNKS: DemoKbChunk[] = [
  {
    chunkId: "kb-ret-1",
    documentId: "doc-returns",
    title: "Laptop Return & Refund Policy",
    sourceType: "markdown",
    sourceUrl: "https://help.shopeasy.in/returns",
    content:
      "Unopened laptops can be returned within 7 days of delivery for a full refund. Opened laptops are eligible only for replacement if a hardware defect is reported within 48 hours of delivery. Refunds are processed within 5 business days to the original payment method.",
    keywords: ["return", "returns", "refund", "refunds", "opened", "unopened", "laptop", "policy", "7", "days", "cancel"],
  },
  {
    chunkId: "kb-war-1",
    documentId: "doc-warranty",
    title: "Hardware Warranty Coverage",
    sourceType: "markdown",
    sourceUrl: "https://help.shopeasy.in/warranty",
    content:
      "All ProBook laptops include a 1-year limited hardware warranty covering manufacturing defects. To file a warranty claim, contact support@shopeasy.in with your order number (ORD-xxxx) and serial number. Accidental and liquid damage are excluded.",
    keywords: ["warranty", "guarantee", "defect", "defective", "hardware", "claim", "repair", "broken", "damaged", "support"],
  },
  {
    chunkId: "kb-ship-1",
    documentId: "doc-shipping",
    title: "Domestic Shipping & Delivery SLA",
    sourceType: "markdown",
    sourceUrl: "https://help.shopeasy.in/shipping",
    content:
      "Standard domestic delivery across India takes 3 to 5 business days after dispatch. Express shipping takes 1 to 2 business days in metro cities. Tracking links are emailed automatically once an order ships.",
    keywords: ["shipping", "delivery", "dispatch", "track", "tracking", "shipped", "order", "sla", "express"],
  },
  {
    chunkId: "kb-pay-1",
    documentId: "doc-payments",
    title: "Payment Methods & GST Invoices",
    sourceType: "wordpress",
    sourceUrl: "https://help.shopeasy.in/invoices",
    content:
      "ShopEasy India accepts UPI, credit/debit cards, net banking, and no-cost EMI. Download GST-compliant tax invoices anytime from My Orders once your shipment is delivered.",
    keywords: ["payment", "invoice", "invoices", "gst", "upi", "emi", "card", "receipt", "billing"],
  },
];

export const DEMO_KB_DOCUMENTS: KbDocumentFreshnessInput[] = [
  {
    documentId: "doc-returns",
    title: "Laptop Return & Refund Policy",
    sourceType: "markdown",
    sourceUrl: "https://help.shopeasy.in/returns",
    updatedAt: "2026-12-20T00:00:00Z",
  },
  {
    documentId: "doc-warranty",
    title: "Hardware Warranty Coverage",
    sourceType: "markdown",
    sourceUrl: "https://help.shopeasy.in/warranty",
    updatedAt: "2026-12-10T00:00:00Z",
  },
  {
    documentId: "doc-shipping",
    title: "Domestic Shipping & Delivery SLA",
    sourceType: "markdown",
    sourceUrl: "https://help.shopeasy.in/shipping",
    updatedAt: "2026-09-12T00:00:00Z",
  },
  {
    documentId: "doc-payments",
    title: "Legacy Payment & COD Guidelines",
    sourceType: "wordpress",
    sourceUrl: "https://help.shopeasy.in/legacy-payments",
    updatedAt: "2026-05-04T00:00:00Z",
  },
];

export function createDemoUserCrmRepository(): UserCrmRepository {
  return {
    async findCustomerById(tenantId, customerId) {
      return DEMO_CUSTOMERS.find((c) => c.tenantId === tenantId && c.id === customerId) ?? null;
    },
    async findCustomerByEmail(tenantId, email) {
      return (
        DEMO_CUSTOMERS.find(
          (c) => c.tenantId === tenantId && c.email?.toLowerCase() === email.toLowerCase(),
        ) ?? null
      );
    },
    async findCustomerByExternalId(tenantId, externalId) {
      return (
        DEMO_CUSTOMERS.find((c) => c.tenantId === tenantId && c.externalId === externalId) ??
        null
      );
    },
    async findOrderByNumber(tenantId, orderNumber) {
      return (
        DEMO_ORDERS.find(
          (o) => o.tenantId === tenantId && o.orderNumber.toUpperCase() === orderNumber.toUpperCase(),
        ) ?? null
      );
    },
    async findOrdersByCustomerId(tenantId, customerId, limit) {
      return DEMO_ORDERS.filter(
        (o) => o.tenantId === tenantId && o.customerId === customerId,
      ).slice(0, limit);
    },
  };
}

export function createDemoProductRepository(): ProductRepository {
  return {
    async findById(tenantId, productId) {
      return DEMO_PRODUCTS.find((p) => p.tenantId === tenantId && p.id === productId) ?? null;
    },
    async findBySku(tenantId, sku) {
      return (
        DEMO_PRODUCTS.find(
          (p) => p.tenantId === tenantId && p.sku.toUpperCase() === sku.toUpperCase(),
        ) ?? null
      );
    },
    async findByExternalId(tenantId, externalId) {
      return (
        DEMO_PRODUCTS.find((p) => p.tenantId === tenantId && p.externalId === externalId) ??
        null
      );
    },
    async searchProducts(tenantId, searchText, options) {
      const needle = searchText.toLowerCase();
      const tokens = needle.split(/\s+/).filter((t) => t.length >= 2);
      return DEMO_PRODUCTS.filter((p) => {
        if (p.tenantId !== tenantId) return false;
        if (options.status && p.status !== options.status) return false;
        const haystack = `${p.name} ${p.sku} ${p.description ?? ""}`.toLowerCase();
        return haystack.includes(needle) || tokens.some((t) => haystack.includes(t));
      }).slice(0, options.limit);
    },
  };
}

export function createDemoInventoryRepository(): InventoryRepository {
  return {
    async findByProductId(tenantId, productId) {
      return (
        DEMO_INVENTORY.find((i) => i.tenantId === tenantId && i.productId === productId) ??
        null
      );
    },
    async findByProductIds(tenantId, productIds) {
      return DEMO_INVENTORY.filter(
        (i) => i.tenantId === tenantId && productIds.includes(i.productId),
      );
    },
  };
}

export function searchDemoKbChunks(
  query: string,
  topK: number,
): SearchServiceResult[] {
  const tokens = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3);

  const scored = DEMO_KB_CHUNKS.map((chunk) => {
    const contentLower = `${chunk.title} ${chunk.content}`.toLowerCase();
    let hits = 0;

    for (const token of tokens) {
      if (chunk.keywords.includes(token)) {
        hits += 2;
      } else if (contentLower.includes(token)) {
        hits += 1;
      }
    }

    if (hits === 0) return null;

    const score = Math.min(0.96, 0.35 + hits * 0.12);
    return {
      chunk,
      score,
      matchedBy:
        hits >= 3
          ? (["semantic", "fts", "fuzzy"] as const)
          : hits === 2
            ? (["semantic", "fts"] as const)
            : (["fuzzy"] as const),
    };
  }).filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, topK).map((entry, idx) => ({
    chunkId: entry.chunk.chunkId,
    documentId: entry.chunk.documentId,
    versionId: "v1-demo",
    chunkIndex: 0,
    content: entry.chunk.content,
    tokenCount: Math.ceil(entry.chunk.content.length / 4),
    score: Number(entry.score.toFixed(4)),
    baseScore: Number((entry.score * 0.9).toFixed(4)),
    originalRank: idx + 1,
    finalRank: idx + 1,
    matchedBy: [...entry.matchedBy],
    matchedQueries: [query],
    source: {
      documentTitle: entry.chunk.title,
      sourceType: entry.chunk.sourceType,
      sourceUrl: entry.chunk.sourceUrl,
    },
  }));
}
