export type ProductApiAuth =
  | { type: "bearer"; token: string }
  | { type: "api_key"; headerName: string; apiKey: string };

export interface ProductApiConnectorConfig {
  baseUrl: string;
  auth?: ProductApiAuth;
  /** Optional API path prefix. Defaults to "/api/v1". */
  pathPrefix?: string;
  fetchFn?: typeof fetch;
}

export interface ExternalProduct {
  externalId: string;
  sku: string;
  name: string;
  description: string | null;
  price: number;
  currency: string;
  status: string;
}

export interface ExternalInventory {
  sku: string;
  quantity: number;
  reservedQuantity: number;
  availableQuantity: number;
}
