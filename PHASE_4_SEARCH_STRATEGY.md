# Phase 4 — Search R&D & Production Search Strategy

This document summarizes the completed Phase 4 implementation (`4.1`–`4.10`) in `src/knowledge-base/search/`.

## Sub-Phase Status

| Sub-phase | Technique | Implementation | Tests |
| :--- | :--- | :--- | :--- |
| 4.1 | SQL Search | `sql-search.types.ts`, `sql-search.repository.ts`, `sql-search.service.ts` | `test-sql-search.ts` |
| 4.2 | PostgreSQL FTS | `fts-search.types.ts`, `fts-search.repository.ts`, `fts-search.service.ts` (+ migration `022`) | `test-fts-search.ts` |
| 4.3 | Semantic Search | `src/knowledge-base/retrieval/*` (+ migration `021`, `intfloat/multilingual-e5-small` 384d) | `test-retrieval.ts`, `test-pgvector-consistency.ts` |
| 4.4 | Fuzzy Search | `fuzzy-search.types.ts`, `fuzzy-search.repository.ts`, `fuzzy-search.service.ts` (+ migration `023`) | `test-fuzzy-search.ts` (`--unit` + DB integration) |
| 4.5 | Hybrid Search | `hybrid-search.types.ts`, `hybrid-search.service.ts` | `test-hybrid-search.ts` |
| 4.6 | Reciprocal Rank Fusion (RRF) | `rrf.types.ts`, `rrf.ts` | `test-rrf.ts` |
| 4.7 | Reranking | `reranker.types.ts`, `reranker.service.ts` (`LexicalSemanticReranker`, `NoOpReranker`) | `test-reranker.ts` |
| 4.8 | Query Expansion | `query-expansion.types.ts`, `query-expansion.service.ts` (`RuleBasedQueryExpander`) | `test-query-expansion.ts` |
| 4.9 | Search Benchmark | `search-benchmark.types.ts`, `search-benchmark.metrics.ts`, `search-benchmark.service.ts` | `test-search-benchmark.ts` |
| 4.10 | Production Search Strategy | `search-strategy.types.ts`, `production-search.service.ts`, `index.ts` | `test-production-search.ts` |

## Selected Production Strategy (`production_default`)

```text
User Query (tenant-scoped)
  → 1. Input Validation
  → 2. Query Expansion (RuleBasedQueryExpander, original query weight = 1.0, maxExpansions = 2)
  → 3. Parallel Retrieval per query variant:
         • Semantic (pgvector cosine, weight = 1.0)
         • PostgreSQL FTS (tsvector/plainto_tsquery, weight = 0.8)
         • Fuzzy (pg_trgm word_similarity, weight = 0.5, threshold = 0.30)
  → 4. Reciprocal Rank Fusion (k = 60) across retrievers & query variants
  → 5. Local Reranking (LexicalSemanticReranker: baseScore + termCoverage + exactPhrase + titleMatch + proximity)
  → 6. Structured response with timings, errors, fallback flag, and score breakdowns
```

### Graceful Fallback Policy

- If the semantic embedding provider fails (e.g. model offline or timeout), retrieval automatically continues with **FTS + Fuzzy** and sets `usedFallback: true` with the error recorded in `errors`.
- If FTS or Fuzzy fails individually, the remaining healthy strategies still serve results.
- Only when **all** enabled strategies fail does the service throw an error.

### Available Profiles

- `exact` — SQL `ILIKE` only (no expansion, no reranking)
- `keyword` — PostgreSQL FTS only
- `fuzzy` — PostgreSQL `pg_trgm` only
- `semantic` — `pgvector` cosine similarity only
- `hybrid_weighted` — Parallel Semantic + FTS + Fuzzy with min-max normalized weighted sum
- `hybrid_rrf` — Parallel Semantic + FTS + Fuzzy fused with RRF (`k = 60`)
- `production_default` — Expansion + Hybrid RRF + Reranking (recommended default for Phase 5 Search Agent)

## Verification Commands

```powershell
# TypeScript check
npx tsc --noEmit

# Unit tests (no database required)
npx tsx src/knowledge-base/search/test-fuzzy-search.ts --unit
npx tsx src/knowledge-base/search/test-rrf.ts
npx tsx src/knowledge-base/search/test-hybrid-search.ts
npx tsx src/knowledge-base/search/test-reranker.ts
npx tsx src/knowledge-base/search/test-query-expansion.ts
npx tsx src/knowledge-base/search/test-search-benchmark.ts
npx tsx src/knowledge-base/search/test-production-search.ts

# Live PostgreSQL integration tests (requires Docker pgvector on port 5433)
npx tsx src/knowledge-base/search/test-sql-search.ts
npx tsx src/knowledge-base/search/test-fts-search.ts
npx tsx src/knowledge-base/search/test-fuzzy-search.ts
```

## Notes on Phase 4.4 Fixes

- Normalized `row.similarity` with `Number(row.similarity)` in `FuzzySearchRepository` for runtime type safety with `node-pg`.
- Added optional constructor dependency injection to `FuzzySearchService` (100% backwards compatible with `new FuzzySearchService()` and `fuzzySearchService`).
- Added comprehensive unit + PostgreSQL integration tests in `test-fuzzy-search.ts`.
