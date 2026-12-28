import type {
  ExpandedQueryItem,
  QueryExpanderProvider,
  QueryExpansionOptions,
  QueryExpansionResult,
} from "./query-expansion.types.js";

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "can",
  "do",
  "for",
  "from",
  "get",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "please",
  "tell",
  "that",
  "the",
  "this",
  "to",
  "want",
  "what",
  "when",
  "where",
  "which",
  "with",
]);

/**
 * Domain synonym map for e-commerce / SaaS customer support knowledge bases.
 * Extensible via RuleBasedQueryExpander constructor.
 */
export const DEFAULT_DOMAIN_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  refund: ["money back", "reimbursement", "return"],
  refunds: ["returns", "reimbursements", "money back"],
  return: ["refund", "send back", "exchange"],
  returns: ["refunds", "exchanges"],
  cancel: ["cancellation", "terminate", "stop"],
  cancellation: ["cancel", "termination"],
  shipping: ["delivery", "dispatch", "transit"],
  delivery: ["shipping", "arrival", "shipment"],
  shipment: ["shipping", "delivery", "package"],
  order: ["purchase", "transaction"],
  orders: ["purchases", "transactions"],
  invoice: ["receipt", "billing statement", "bill"],
  billing: ["payment", "invoice", "charge"],
  payment: ["billing", "charge", "transaction"],
  warranty: ["guarantee", "coverage"],
  guarantee: ["warranty", "coverage"],
  account: ["profile", "membership"],
  login: ["sign in", "authentication", "access"],
  password: ["passcode", "credentials", "reset password"],
  stock: ["inventory", "availability"],
  inventory: ["stock", "availability"],
  discount: ["coupon", "promo code", "offer"],
  damaged: ["broken", "defective", "faulty"],
  defective: ["damaged", "faulty", "broken"],
  delay: ["late", "postponed", "delayed"],
  support: ["help", "assistance", "customer service"],
};

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function cleanForComparison(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Deterministic, zero-API-cost query expander.
 * Always keeps the original query first with weight 1.0 and emits bounded,
 * deduplicated keyword & domain synonym variants for downstream multi-query RRF.
 */
export class RuleBasedQueryExpander implements QueryExpanderProvider {
  readonly name = "rule-based-query-expander";
  private readonly synonymMap: Map<string, readonly string[]>;

  constructor(
    customSynonyms?: Readonly<Record<string, readonly string[]>>,
  ) {
    this.synonymMap = new Map();

    for (const [key, values] of Object.entries(DEFAULT_DOMAIN_SYNONYMS)) {
      this.synonymMap.set(key.toLowerCase(), values);
    }

    if (customSynonyms) {
      for (const [key, values] of Object.entries(customSynonyms)) {
        const lowerKey = key.toLowerCase();
        const existing = this.synonymMap.get(lowerKey) ?? [];
        const merged = Array.from(new Set([...existing, ...values]));
        this.synonymMap.set(lowerKey, merged);
      }
    }
  }

  async expand(
    query: string,
    options: QueryExpansionOptions = {},
  ): Promise<QueryExpansionResult> {
    const originalQuery = normalizeWhitespace(query);

    if (!originalQuery) {
      throw new Error("Query cannot be empty.");
    }

    const maxExpansions = options.maxExpansions ?? 3;
    if (!Number.isInteger(maxExpansions) || maxExpansions < 0 || maxExpansions > 10) {
      throw new Error("maxExpansions must be an integer between 0 and 10.");
    }

    const includeSynonyms = options.includeSynonyms ?? true;
    const includeKeywordVariant = options.includeKeywordVariant ?? true;

    const expanded: ExpandedQueryItem[] = [
      {
        text: originalQuery,
        reason: "original",
        weight: 1.0,
      },
    ];

    const seen = new Set<string>([cleanForComparison(originalQuery)]);
    const matchedSynonyms: Record<string, string[]> = {};

    const addVariant = (
      text: string,
      reason: ExpandedQueryItem["reason"],
      weight: number,
    ): boolean => {
      if (expanded.length - 1 >= maxExpansions) {
        return false;
      }

      const cleaned = normalizeWhitespace(text);
      const key = cleanForComparison(cleaned);
      if (!key || seen.has(key)) {
        return false;
      }

      seen.add(key);
      expanded.push({ text: cleaned, reason, weight });
      return true;
    };

    const cleanedQuery = cleanForComparison(originalQuery);
    const tokens = cleanedQuery ? cleanedQuery.split(" ") : [];
    const keywords = tokens.filter((token) => token.length > 1 && !STOPWORDS.has(token));

    // 1. Add stopword-stripped keyword variant when query is conversational.
    if (includeKeywordVariant && keywords.length > 0 && keywords.length < tokens.length) {
      addVariant(keywords.join(" "), "keyword", 0.75);
    }

    // 2. Add bounded synonym replacements.
    if (includeSynonyms && keywords.length > 0) {
      const baseText = keywords.join(" ");

      for (const token of keywords) {
        const synonyms = this.synonymMap.get(token);
        if (!synonyms || synonyms.length === 0) {
          continue;
        }

        matchedSynonyms[token] = [...synonyms];

        for (const synonym of synonyms) {
          if (expanded.length - 1 >= maxExpansions) {
            break;
          }

          const replaced = baseText.replace(
            new RegExp(`\\b${token}\\b`, "g"),
            synonym,
          );
          addVariant(replaced, "synonym", 0.55);
        }

        if (expanded.length - 1 >= maxExpansions) {
          break;
        }
      }
    }

    return {
      originalQuery,
      provider: this.name,
      expandedQueries: expanded,
      matchedSynonyms,
    };
  }
}

export class QueryExpansionService {
  constructor(
    private readonly provider: QueryExpanderProvider = new RuleBasedQueryExpander(),
  ) {}

  async expand(
    query: string,
    options: QueryExpansionOptions = {},
  ): Promise<QueryExpansionResult> {
    return this.provider.expand(query, options);
  }
}

export const queryExpansionService = new QueryExpansionService();
