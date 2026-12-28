import { pool } from "../database/postgres.js";

import type {
  ProductRecord,
  ProductRepository,
  ProductSearchOptions,
} from "./product.types.js";

interface ProductRow {
  id: string;
  tenant_id: string;
  external_id: string | null;
  sku: string;
  name: string;
  description: string | null;
  price: string | number;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function mapProductRow(row: ProductRow): ProductRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    externalId: row.external_id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    price: Number(row.price),
    status: row.status,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

const PRODUCT_COLUMNS = `
  id,
  tenant_id,
  external_id,
  sku,
  name,
  description,
  price,
  status,
  created_at,
  updated_at
`;

/**
 * Tenant-scoped PostgreSQL repository for the products table.
 * Every query strictly filters by tenant_id.
 */
export class PgProductRepository implements ProductRepository {
  async findById(
    tenantId: string,
    productId: string,
  ): Promise<ProductRecord | null> {
    const result = await pool.query<ProductRow>(
      `
        SELECT ${PRODUCT_COLUMNS}
        FROM products
        WHERE tenant_id = $1 AND id = $2
        LIMIT 1
      `,
      [tenantId, productId],
    );

    const row = result.rows[0];
    return row ? mapProductRow(row) : null;
  }

  async findBySku(
    tenantId: string,
    sku: string,
  ): Promise<ProductRecord | null> {
    const result = await pool.query<ProductRow>(
      `
        SELECT ${PRODUCT_COLUMNS}
        FROM products
        WHERE tenant_id = $1 AND UPPER(sku) = UPPER($2)
        LIMIT 1
      `,
      [tenantId, sku.trim()],
    );

    const row = result.rows[0];
    return row ? mapProductRow(row) : null;
  }

  async findByExternalId(
    tenantId: string,
    externalId: string,
  ): Promise<ProductRecord | null> {
    const result = await pool.query<ProductRow>(
      `
        SELECT ${PRODUCT_COLUMNS}
        FROM products
        WHERE tenant_id = $1 AND external_id = $2
        LIMIT 1
      `,
      [tenantId, externalId.trim()],
    );

    const row = result.rows[0];
    return row ? mapProductRow(row) : null;
  }

  async searchProducts(
    tenantId: string,
    searchText: string,
    options: ProductSearchOptions,
  ): Promise<ProductRecord[]> {
    const trimmed = searchText.trim();
    if (!trimmed) {
      return [];
    }

    const pattern = `%${escapeLikePattern(trimmed)}%`;
    const params: unknown[] = [tenantId, pattern, trimmed];
    let statusClause = "";

    if (options.status !== undefined && options.status.trim().length > 0) {
      params.push(options.status.trim());
      statusClause = `AND status = $${params.length}`;
    }

    params.push(options.limit);
    const limitParam = `$${params.length}`;

    const result = await pool.query<ProductRow>(
      `
        SELECT ${PRODUCT_COLUMNS}
        FROM products
        WHERE tenant_id = $1
          AND (
            name ILIKE $2 ESCAPE '\\'
            OR sku ILIKE $2 ESCAPE '\\'
            OR COALESCE(description, '') ILIKE $2 ESCAPE '\\'
          )
          ${statusClause}
        ORDER BY
          CASE WHEN UPPER(name) = UPPER($3) THEN 0 ELSE 1 END,
          name ASC
        LIMIT ${limitParam}
      `,
      params,
    );

    return result.rows.map(mapProductRow);
  }
}

export const productRepository = new PgProductRepository();
