import type { Tool } from "../tool.types.js";

import type {
  WordPressAuth,
  WordPressConnectorConfig,
  WordPressContentType,
  WordPressDocument,
  WordPressSearchOptions,
} from "./wordpress.types.js";

const DEFAULT_PER_PAGE = 10;
const MAX_PER_PAGE = 100;

interface WpRenderedField {
  rendered?: string;
}

interface WpRestPost {
  id: number;
  slug?: string;
  status?: string;
  link?: string;
  modified_gmt?: string;
  modified?: string;
  title?: WpRenderedField;
  content?: WpRenderedField;
  excerpt?: WpRenderedField;
}

function stripHtmlAndDecode(raw: string | undefined): string {
  if (!raw) return "";

  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim();
}

function buildAuthHeader(auth: WordPressAuth | undefined): string | undefined {
  if (!auth) {
    return undefined;
  }

  if (auth.type === "bearer") {
    const token = auth.token.trim();
    if (!token) {
      throw new Error("WordPress bearer token cannot be empty.");
    }
    return `Bearer ${token}`;
  }

  const username = auth.username.trim();
  const appPassword = auth.applicationPassword.trim();
  if (!username || !appPassword) {
    throw new Error(
      "WordPress basic auth requires username and applicationPassword.",
    );
  }
  const encoded = Buffer.from(`${username}:${appPassword}`, "utf8").toString(
    "base64",
  );
  return `Basic ${encoded}`;
}

function mapWpPost(
  raw: WpRestPost,
  type: WordPressContentType,
): WordPressDocument {
  return {
    id: raw.id,
    slug: raw.slug ?? "",
    type,
    status: raw.status ?? "publish",
    title: stripHtmlAndDecode(raw.title?.rendered),
    content: stripHtmlAndDecode(raw.content?.rendered),
    excerpt: stripHtmlAndDecode(raw.excerpt?.rendered),
    url: raw.link ?? "",
    modifiedAt: raw.modified_gmt ?? raw.modified ?? "",
  };
}

/**
 * Phase 8.3 — WordPress REST API Connector
 *
 * Uses Node's native fetch (zero external npm packages) to read posts/pages
 * from `/wp-json/wp/v2/*` and exposes Phase 8.1 Tool adapters.
 */
export class WordPressConnector {
  private readonly baseUrl: string;
  private readonly authHeader: string | undefined;
  private readonly defaultPerPage: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: WordPressConnectorConfig) {
    const trimmed = config.baseUrl.trim();
    if (!trimmed) {
      throw new Error("WordPress baseUrl is required.");
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid WordPress baseUrl: "${trimmed}".`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(
        `WordPress baseUrl must use http or https (received "${parsed.protocol}").`,
      );
    }

    const defaultPerPage = config.defaultPerPage ?? DEFAULT_PER_PAGE;
    if (
      !Number.isInteger(defaultPerPage) ||
      defaultPerPage < 1 ||
      defaultPerPage > MAX_PER_PAGE
    ) {
      throw new Error(
        `defaultPerPage must be an integer between 1 and ${MAX_PER_PAGE}.`,
      );
    }

    this.baseUrl = trimmed.replace(/\/+$/, "");
    this.authHeader = buildAuthHeader(config.auth);
    this.defaultPerPage = defaultPerPage;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async searchPosts(
    options: WordPressSearchOptions = {},
  ): Promise<WordPressDocument[]> {
    const type = options.type ?? "post";
    const endpoint = type === "page" ? "pages" : "posts";
    const perPage = options.perPage ?? this.defaultPerPage;

    if (!Number.isInteger(perPage) || perPage < 1 || perPage > MAX_PER_PAGE) {
      throw new Error(
        `perPage must be an integer between 1 and ${MAX_PER_PAGE}.`,
      );
    }

    const params = new URLSearchParams({
      per_page: String(perPage),
    });

    if (options.search !== undefined && options.search.trim().length > 0) {
      params.set("search", options.search.trim());
    }
    if (options.page !== undefined) {
      if (!Number.isInteger(options.page) || options.page < 1) {
        throw new Error("page must be a positive integer.");
      }
      params.set("page", String(options.page));
    }

    const url = `${this.baseUrl}/wp-json/wp/v2/${endpoint}?${params.toString()}`;
    const response = await this.request(url, options.signal);

    if (!response.ok) {
      throw new Error(
        `WordPress API error (${response.status} ${response.statusText}) while searching ${endpoint}.`,
      );
    }

    const rows = (await response.json()) as WpRestPost[];
    if (!Array.isArray(rows)) {
      throw new Error("Invalid WordPress API response: expected array.");
    }

    return rows.map((row) => mapWpPost(row, type));
  }

  async getPostById(
    id: number,
    type: WordPressContentType = "post",
    signal?: AbortSignal,
  ): Promise<WordPressDocument | null> {
    if (!Number.isInteger(id) || id < 1) {
      throw new Error("WordPress post id must be a positive integer.");
    }

    const endpoint = type === "page" ? "pages" : "posts";
    const url = `${this.baseUrl}/wp-json/wp/v2/${endpoint}/${id}`;
    const response = await this.request(url, signal);

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(
        `WordPress API error (${response.status} ${response.statusText}) while fetching ${type} #${id}.`,
      );
    }

    const row = (await response.json()) as WpRestPost;
    return mapWpPost(row, type);
  }

  createTools(): Tool[] {
    const searchTool: Tool<
      { search?: string; perPage?: number; type?: string },
      WordPressDocument[]
    > = {
      definition: {
        name: "wordpress.search_posts",
        version: 1,
        toolType: "wordpress",
        description: "Search WordPress posts or pages via REST API.",
        inputSchema: {
          type: "object",
          properties: {
            search: { type: "string", description: "Search keyword" },
            perPage: { type: "number", description: "Max items (1–100)" },
            type: { type: "string", description: "'post' or 'page'" },
          },
        },
      },
      execute: async (input, context) => {
        const type: WordPressContentType =
          input.type === "page" ? "page" : "post";
        const options: WordPressSearchOptions = { type };
        if (input.search !== undefined) {
          options.search = input.search;
        }
        if (input.perPage !== undefined) {
          options.perPage = input.perPage;
        }
        if (context.signal !== undefined) {
          options.signal = context.signal;
        }
        return this.searchPosts(options);
      },
    };

    const getTool: Tool<
      { id: number; type?: string },
      WordPressDocument | null
    > = {
      definition: {
        name: "wordpress.get_post",
        version: 1,
        toolType: "wordpress",
        description: "Fetch a single WordPress post or page by ID.",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "number", description: "WordPress post/page ID" },
            type: { type: "string", description: "'post' or 'page'" },
          },
          required: ["id"],
        },
      },
      execute: async (input, context) => {
        const type: WordPressContentType =
          input.type === "page" ? "page" : "post";
        return this.getPostById(input.id, type, context.signal);
      },
    };

    return [searchTool as unknown as Tool, getTool as unknown as Tool];
  }

  private async request(url: string, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (this.authHeader) {
      headers["Authorization"] = this.authHeader;
    }

    const init: RequestInit = { method: "GET", headers };
    if (signal !== undefined) {
      init.signal = signal;
    }

    return this.fetchFn(url, init);
  }
}
