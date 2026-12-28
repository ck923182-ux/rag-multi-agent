export interface CustomerRecord {
  id: string;
  tenantId: string;
  externalId: string | null;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderRecord {
  id: string;
  tenantId: string;
  customerId: string;
  externalId: string | null;
  orderNumber: string;
  status: string;
  totalAmount: number;
  currency: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  createdAt: Date;
}

export interface OrderWithItems extends OrderRecord {
  items: OrderItemRecord[];
}

export interface UserCrmLookupCriteria {
  customerId?: string;
  externalId?: string;
  email?: string;
  orderNumber?: string;
}

export type UserCrmMatchSource =
  | "order_number"
  | "customer_id"
  | "external_id"
  | "email"
  | "none";

export interface UserCrmData {
  lookupCriteria: UserCrmLookupCriteria;
  matchedBy: UserCrmMatchSource;
  customer: CustomerRecord | null;
  orders: OrderWithItems[];
  totalOrdersReturned: number;
}

export interface UserCrmRepository {
  findCustomerById(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerRecord | null>;
  findCustomerByEmail(
    tenantId: string,
    email: string,
  ): Promise<CustomerRecord | null>;
  findCustomerByExternalId(
    tenantId: string,
    externalId: string,
  ): Promise<CustomerRecord | null>;
  findOrderByNumber(
    tenantId: string,
    orderNumber: string,
  ): Promise<OrderWithItems | null>;
  findOrdersByCustomerId(
    tenantId: string,
    customerId: string,
    limit: number,
  ): Promise<OrderWithItems[]>;
}
