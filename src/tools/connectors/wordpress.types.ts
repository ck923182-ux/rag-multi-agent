export type WordPressAuth =
  | { type: "basic"; username: string; applicationPassword: string }
  | { type: "bearer"; token: string };

export type WordPressContentType = "post" | "page";

export interface WordPressConnectorConfig {
  baseUrl: string;
  auth?: WordPressAuth;
  defaultPerPage?: number;
  fetchFn?: typeof fetch;
}

export interface WordPressDocument {
  id: number;
  slug: string;
  type: WordPressContentType;
  status: string;
  title: string;
  content: string;
  excerpt: string;
  url: string;
  modifiedAt: string;
}

export interface WordPressSearchOptions {
  search?: string;
  perPage?: number;
  page?: number;
  type?: WordPressContentType;
  signal?: AbortSignal;
}
