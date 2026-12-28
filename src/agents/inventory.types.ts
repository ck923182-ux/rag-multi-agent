import type { ProductMatchSource, ProductRecord } from "./product.types.js";

export type StockStatus =
  | "in_stock"
  | "low_stock"
  | "out_of_stock"
  | "unknown";

export interface InventoryRecord {
  id: string;
  tenantId: string;
  productId: string;
  quantity: number;
  reservedQuantity: number;
  availableQuantity: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductWithInventory {
  product: ProductRecord;
  inventory: InventoryRecord | null;
  availableQuantity: number;
  stockStatus: StockStatus;
}

export interface InventoryData {
  lowStockThreshold: number;
  productLookupMatchedBy: ProductMatchSource;
  items: ProductWithInventory[];
  totalItems: number;
  inStockCount: number;
  lowStockCount: number;
  outOfStockCount: number;
  unknownCount: number;
}

export interface InventoryRepository {
  findByProductId(
    tenantId: string,
    productId: string,
  ): Promise<InventoryRecord | null>;
  findByProductIds(
    tenantId: string,
    productIds: string[],
  ): Promise<InventoryRecord[]>;
}
