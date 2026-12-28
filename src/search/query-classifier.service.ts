import type {
  QueryClassificationResult,
  QueryClassifierProvider,
  QueryIntent,
  QuerySignals,
} from "./query-classifier.types.js";

const QUESTION_STARTERS = new Set([
  "how",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "why",
  "can",
  "could",
  "should",
  "would",
  "will",
  "does",
  "do",
  "is",
  "are",
  "am",
]);

const DEFAULT_DOMAIN_VOCABULARY = [
  "account",
  "billing",
  "cancel",
  "cancellation",
  "checkout",
  "coupon",
  "customer",
  "damaged",
  "defective",
  "delivery",
  "discount",
  "exchange",
  "guarantee",
  "inventory",
  "invoice",
  "login",
  "order",
  "orders",
  "package",
  "password",
  "payment",
  "policy",
  "product",
  "profile",
  "purchase",
  "receipt",
  "refund",
  "refunds",
  "return",
  "returns",
  "shipment",
  "shipping",
  "stock",
  "subscription",
  "support",
  "tracking",
  "warranty",
];

// Matches UUIDs, order/SKU/error codes like ORD-12345, SKU_987, ERR-500, or long numeric IDs.
const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const CODE_PATTERN = /\b[a-z]{2,8}[-_]\d{2,10}\b/i;
const LONG_NUMBER_PATTERN = /\b\d{5,}\b/;
const QUOTED_PHRASE_PATTERN = /"[^"]{2,}"|'[^']{2,}'/;
const MULTI_CLAUSE_PATTERN =
  /\b(and also|also how|also what|as well as|additionally)\b|;/i;
const REPEATED_CHAR_PATTERN = /([a-z])\1{2,}/i;

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function tokenizeAlphaNumeric(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned ? cleaned.split(" ") : [];
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;

  if (m === 0) return n;
  if (n === 0) return m;

  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);

  for (let j = 0; j <= n; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const charA = a.charAt(i - 1);

    for (let j = 1; j <= n; j += 1) {
      const charB = b.charAt(j - 1);
      const cost = charA === charB ? 0 : 1;

      const deletion = (prev[j] ?? 0) + 1;
      const insertion = (curr[j - 1] ?? 0) + 1;
      const substitution = (prev[j - 1] ?? 0) + cost;

      curr[j] = Math.min(deletion, insertion, substitution);
    }

    for (let j = 0; j <= n; j += 1) {
      prev[j] = curr[j] ?? 0;
    }
  }

  return prev[n] ?? 0;
}

function findTypoMatch(
  token: string,
  vocabulary: readonly string[],
  vocabularySet: ReadonlySet<string>,
): string | null {
  if (token.length < 4 || vocabularySet.has(token)) {
    return null;
  }

  // Only inspect pure alphabetic words for edit-distance typo detection.
  if (!/^[a-z]+$/.test(token)) {
    return null;
  }

  const maxAllowedDistance = token.length >= 9 ? 2 : 1;

  for (const term of vocabulary) {
    if (Math.abs(term.length - token.length) > maxAllowedDistance) {
      continue;
    }

    const distance = levenshteinDistance(token, term);
    if (distance >= 1 && distance <= maxAllowedDistance) {
      return term;
    }
  }

  return null;
}

/**
 * Deterministic rule-based query classifier for Phase 5.2.
 * Extracts lexical/structural signals and classifies queries into one of:
 * exact_lookup | keyword | typo_suspected | semantic_question | multi_intent.
 */
export class RuleBasedQueryClassifier implements QueryClassifierProvider {
  readonly name = "rule-based-query-classifier";
  private readonly vocabulary: string[];
  private readonly vocabularySet: Set<string>;

  constructor(customDomainTerms: readonly string[] = []) {
    const merged = new Set(
      [...DEFAULT_DOMAIN_VOCABULARY, ...customDomainTerms].map((term) =>
        term.toLowerCase().trim(),
      ),
    );
    merged.delete("");

    this.vocabulary = Array.from(merged);
    this.vocabularySet = merged;
  }

  async classify(query: string): Promise<QueryClassificationResult> {
    const rawQuery = query.trim();
    const normalizedQuery = normalizeWhitespace(query);

    if (!normalizedQuery) {
      throw new Error("Query cannot be empty.");
    }

    const tokens = tokenizeAlphaNumeric(normalizedQuery);
    const firstToken = tokens[0] ?? "";

    const hasQuotes = QUOTED_PHRASE_PATTERN.test(normalizedQuery);
    const questionCount = (normalizedQuery.match(/\?/g) ?? []).length;
    const hasQuestionMark = questionCount > 0;
    const startsWithQuestionWord = QUESTION_STARTERS.has(firstToken);
    const hasIdentifierPattern =
      UUID_PATTERN.test(normalizedQuery) ||
      CODE_PATTERN.test(normalizedQuery) ||
      LONG_NUMBER_PATTERN.test(normalizedQuery);
    const hasMultipleClauses =
      questionCount >= 2 || MULTI_CLAUSE_PATTERN.test(normalizedQuery);

    const matchedDomainTerms: string[] = [];
    const suspectedTypoTerms: string[] = [];

    for (const token of tokens) {
      if (this.vocabularySet.has(token)) {
        if (!matchedDomainTerms.includes(token)) {
          matchedDomainTerms.push(token);
        }
        continue;
      }

      if (REPEATED_CHAR_PATTERN.test(token)) {
        if (!suspectedTypoTerms.includes(token)) {
          suspectedTypoTerms.push(token);
        }
        continue;
      }

      const typoTarget = findTypoMatch(
        token,
        this.vocabulary,
        this.vocabularySet,
      );
      if (typoTarget !== null && !suspectedTypoTerms.includes(token)) {
        suspectedTypoTerms.push(token);
      }
    }

    const signals: QuerySignals = {
      tokenCount: tokens.length,
      charLength: normalizedQuery.length,
      hasQuotes,
      hasQuestionMark,
      startsWithQuestionWord,
      hasIdentifierPattern,
      hasMultipleClauses,
      questionCount,
      suspectedTypoTerms,
      matchedDomainTerms,
    };

    const candidateIntents: Array<{
      intent: QueryIntent;
      score: number;
      reason: string;
    }> = [];

    if (hasMultipleClauses) {
      candidateIntents.push({
        intent: "multi_intent",
        score: questionCount >= 2 ? 0.92 : 0.82,
        reason:
          questionCount >= 2
            ? "Query contains multiple question marks."
            : "Query contains explicit multi-clause separator.",
      });
    }

    if (hasQuotes || hasIdentifierPattern) {
      candidateIntents.push({
        intent: "exact_lookup",
        score: hasQuotes && hasIdentifierPattern ? 0.95 : 0.88,
        reason: hasIdentifierPattern
          ? "Query contains an exact identifier, code, UUID, or long numeric ID."
          : "Query contains a quoted exact phrase.",
      });
    }

    if (suspectedTypoTerms.length > 0) {
      candidateIntents.push({
        intent: "typo_suspected",
        score: 0.84,
        reason: `Possible misspelled term(s) detected: ${suspectedTypoTerms.join(", ")}.`,
      });
    }

    const isSemanticQuestion =
      hasQuestionMark || startsWithQuestionWord || tokens.length >= 5;

    if (isSemanticQuestion) {
      const confidence =
        hasQuestionMark || startsWithQuestionWord ? 0.86 : 0.72;
      candidateIntents.push({
        intent: "semantic_question",
        score: confidence,
        reason:
          hasQuestionMark || startsWithQuestionWord
            ? "Query is phrased as a natural-language question."
            : "Query is a longer descriptive phrase suited for semantic search.",
      });
    }

    if (tokens.length <= 4 && !hasQuestionMark && !startsWithQuestionWord) {
      candidateIntents.push({
        intent: "keyword",
        score: matchedDomainTerms.length > 0 ? 0.78 : 0.68,
        reason: "Query is a concise keyword phrase.",
      });
    }

    // Fallback safety if no rule matched.
    if (candidateIntents.length === 0) {
      candidateIntents.push({
        intent: "keyword",
        score: 0.55,
        reason: "Defaulted to keyword intent.",
      });
    }

    candidateIntents.sort((a, b) => b.score - a.score);

    const primary = candidateIntents[0]!;
    const secondaryIntents = candidateIntents
      .slice(1)
      .map((item) => item.intent);
    const reasons = candidateIntents.map((item) => item.reason);

    return {
      query: rawQuery,
      normalizedQuery,
      primaryIntent: primary.intent,
      secondaryIntents,
      confidence: Number(primary.score.toFixed(2)),
      reasons,
      signals,
      classifier: this.name,
    };
  }
}

export class QueryClassifierService {
  constructor(
    private readonly provider: QueryClassifierProvider = new RuleBasedQueryClassifier(),
  ) {}

  async classify(query: string): Promise<QueryClassificationResult> {
    return this.provider.classify(query);
  }
}

export const queryClassifierService = new QueryClassifierService();
