import { pool } from "../database/postgres.js";

import type {
  CustomerRecord,
  OrderItemRecord,
  OrderRecord,
  OrderWithItems,
  UserCrmRepository,
} from "./user-crm.types.js";

interface CustomerRow {
  id: string;
  tenant_id: string;
  external_id: string | null;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface OrderRow {
  id: string;
  tenant_id: string;
  customer_id: string;
  external_id: string | null;
  order_number: string;
  status: string;
  total_amount: string | number;
  currency: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  product_id: string;
  quantity: number | string;
  unit_price: string | number;
  created_at: Date | string;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function mapCustomerRow(row: CustomerRow): CustomerRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    externalId: row.external_id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    status: row.status,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

function mapOrderRow(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    externalId: row.external_id,
    orderNumber: row.order_number,
    status: row.status,
    totalAmount: Number(row.total_amount),
    currency: row.currency,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

function mapOrderItemRow(row: OrderItemRow): OrderItemRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    productId: row.product_id,
    quantity: Number(row.quantity),
    unitPrice: Number(row.unit_price),
    createdAt: toDate(row.created_at),
  };
}

const CUSTOMER_COLUMNS = `
  id,
  tenant_id,
  external_id,
  first_name,
  last_name,
  email,
  phone,
  status,
  created_at,
  updated_at
`;

const ORDER_COLUMNS = `
  id,
  tenant_id,
  customer_id,
  external_id,
  order_number,
  status,
  total_amount,
  currency,
  created_at,
  updated_at
`;

/**
 * Tenant-scoped PostgreSQL repository for customers, orders, and order_items.
 * Every query enforces tenant_id filtering (order_items joins orders on tenant_id).
 */
export class PgUserCrmRepository implements UserCrmRepository {
  async findCustomerById(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerRecord | null> {
    const result = await pool.query<CustomerRow>(
      `
        SELECT ${CUSTOMER_COLUMNS}
        FROM customers
        WHERE tenant_id = $1 AND id = $2
        LIMIT 1
      `,
      [tenantId, customerId],
    );

    const row = result.rows[0];
    return row ? mapCustomerRow(row) : null;
  }

  async findCustomerByEmail(
    tenantId: string,
    email: string,
  ): Promise<CustomerRecord | null> {
    const result = await pool.query<CustomerRow>(
      `
        SELECT ${CUSTOMER_COLUMNS}
        FROM customers
        WHERE tenant_id = $1 AND LOWER(email) = LOWER($2)
        LIMIT 1
      `,
      [tenantId, email.trim()],
    );

    const row = result.rows[0];
    return row ? mapCustomerRow(row) : null;
  }

  async findCustomerByExternalId(
    tenantId: string,
    externalId: string,
  ): Promise<CustomerRecord | null> {
    const result = await pool.query<CustomerRow>(
      `
        SELECT ${CUSTOMER_COLUMNS}
        FROM customers
        WHERE tenant_id = $1 AND external_id = $2
        LIMIT 1
      `,
      [tenantId, externalId.trim()],
    );

    const row = result.rows[0];
    return row ? mapCustomerRow(row) : null;
  }

  async findOrderByNumber(
    tenantId: string,
    orderNumber: string,
  ): Promise<OrderWithItems | null> {
    const orderResult = await pool.query<OrderRow>(
      `
        SELECT ${ORDER_COLUMNS}
        FROM orders
        WHERE tenant_id = $1 AND UPPER(order_number) = UPPER($2)
        LIMIT 1
      `,
      [tenantId, orderNumber.trim()],
    );

    const row = orderResult.rows[0];
    if (!row) {
      return null;
    }

    const order = mapOrderRow(row);
    const itemsByOrder = await this.fetchItemsForOrders(tenantId, [order.id]);

    return {
      ...order,
      items: itemsByOrder.get(order.id) ?? [],
    };
  }

  async findOrdersByCustomerId(
    tenantId: string,
    customerId: string,
    limit: number,
  ): Promise<OrderWithItems[]> {
    const orderResult = await pool.query<OrderRow>(
      `
        SELECT ${ORDER_COLUMNS}
        FROM orders
        WHERE tenant_id = $1 AND customer_id = $2
        ORDER BY created_at DESC
        LIMIT $3
      `,
      [tenantId, customerId, limit],
    );

    if (orderResult.rows.length === 0) {
      return [];
    }

    const orders = orderResult.rows.map(mapOrderRow);
    const itemsByOrder = await this.fetchItemsForOrders(
      tenantId,
      orders.map((order) => order.id),
    );

    return orders.map((order) => ({
      ...order,
      items: itemsByOrder.get(order.id) ?? [],
    }));
  }

  private async fetchItemsForOrders(
    tenantId: string,
    orderIds: string[],
  ): Promise<Map<string, OrderItemRecord[]>> {
    const map = new Map<string, OrderItemRecord[]>();
    if (orderIds.length === 0) {
      return map;
    }

    // Join orders so tenant isolation is strictly enforced for order_items.
    const result = await pool.query<OrderItemRow>(
      `
        SELECT
          oi.id,
          oi.order_id,
          oi.product_id,
          oi.quantity,
          oi.unit_price,
          oi.created_at
        FROM order_items oi
        INNER JOIN orders o ON o.id = oi.order_id
        WHERE o.tenant_id = $1
          AND oi.order_id = ANY($2::uuid[])
        ORDER BY oi.created_at ASC
      `,
      [tenantId, orderIds],
    );

    for (const row of result.rows) {
      const item = mapOrderItemRow(row);
      const list = map.get(item.orderId) ?? [];
      list.push(item);
      map.set(item.orderId, list);
    }

    return map;
  }
}

export const userCrmRepository = new PgUserCrmRepository();
