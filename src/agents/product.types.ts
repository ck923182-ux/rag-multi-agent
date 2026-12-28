export interface ProductRecord {
  id: string;
  tenantId: string;
  externalId: string | null;
  sku: string;
  name: string;
  description: string | null;
  price: number;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductLookupCriteria {
  productId?: string;
  externalId?: string;
  sku?: string;
  searchText?: string;
  status?: string;
}

export type ProductMatchSource =
  | "sku"
  | "product_id"
  | "external_id"
  | "search"
  | "none";

export interface ProductSearchOptions {
  status?: string;
  limit: number;
}

export interface ProductData {
  lookupCriteria: ProductLookupCriteria;
  matchedBy: ProductMatchSource;
  products: ProductRecord[];
  totalProductsReturned: number;
}

export interface ProductRepository {
  findById(tenantId: string, productId: string): Promise<ProductRecord | null>;
  findBySku(tenantId: string, sku: string): Promise<ProductRecord | null>;
  findByExternalId(
    tenantId: string,
    externalId: string,
  ): Promise<ProductRecord | null>;
  searchProducts(
    tenantId: string,
    searchText: string,
    options: ProductSearchOptions,
  ): Promise<ProductRecord[]>;
}
