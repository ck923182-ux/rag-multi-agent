export type CrmAuth =
  | { type: "bearer"; token: string }
  | { type: "api_key"; headerName: string; apiKey: string };

export interface CrmConnectorConfig {
  baseUrl: string;
  auth?: CrmAuth;
  /** Optional custom API path prefix. Defaults to "/api/v1". */
  pathPrefix?: string;
  fetchFn?: typeof fetch;
}

export interface CrmCustomer {
  externalId: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  status: string;
}

export interface CrmOrderSummary {
  externalId: string;
  orderNumber: string;
  status: string;
  totalAmount: number;
  currency: string;
  createdAt: string;
}
