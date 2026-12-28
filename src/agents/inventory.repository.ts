import { pool } from "../database/postgres.js";

import type { InventoryRecord, InventoryRepository } from "./inventory.types.js";

interface InventoryRow {
  id: string;
  tenant_id: string;
  product_id: string;
  quantity: number | string;
  reserved_quantity: number | string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function mapInventoryRow(row: InventoryRow): InventoryRecord {
  const quantity = Number(row.quantity);
  const reservedQuantity = Number(row.reserved_quantity);
  const availableQuantity = Math.max(0, quantity - reservedQuantity);

  return {
    id: row.id,
    tenantId: row.tenant_id,
    productId: row.product_id,
    quantity,
    reservedQuantity,
    availableQuantity,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

const INVENTORY_COLUMNS = `
  id,
  tenant_id,
  product_id,
  quantity,
  reserved_quantity,
  created_at,
  updated_at
`;

/**
 * Tenant-scoped PostgreSQL repository for the inventory table.
 * Every query strictly filters by tenant_id.
 */
export class PgInventoryRepository implements InventoryRepository {
  async findByProductId(
    tenantId: string,
    productId: string,
  ): Promise<InventoryRecord | null> {
    const result = await pool.query<InventoryRow>(
      `
        SELECT ${INVENTORY_COLUMNS}
        FROM inventory
        WHERE tenant_id = $1 AND product_id = $2
        LIMIT 1
      `,
      [tenantId, productId],
    );

    const row = result.rows[0];
    return row ? mapInventoryRow(row) : null;
  }

  async findByProductIds(
    tenantId: string,
    productIds: string[],
  ): Promise<InventoryRecord[]> {
    if (productIds.length === 0) {
      return [];
    }

    const result = await pool.query<InventoryRow>(
      `
        SELECT ${INVENTORY_COLUMNS}
        FROM inventory
        WHERE tenant_id = $1
          AND product_id = ANY($2::uuid[])
      `,
      [tenantId, productIds],
    );

    return result.rows.map(mapInventoryRow);
  }
}

export const inventoryRepository = new PgInventoryRepository();
