# RAG Core Flow V2 — Complete Flow with Real-Life Explanations

> **Purpose:** Anyone (developer or non-developer) should be able to read this and understand exactly how this project's RAG pipeline works — from a company uploading a document to a customer getting an answer.
>
> **Scope:** Everything up to **text embedding** is built and tested. The **Vector Database layer** (storing vectors + similarity search) is the next phase being built now.
>
> **Other docs:** [DATABASE_FLOW.md](./DATABASE_FLOW.md) · [RAG_CORE_FLOW.md](./RAG_CORE_FLOW.md)

---

## 1. RAG in One Simple Story

Think of **RAG (Retrieval Augmented Generation)** as a **smart library**:

| Library (real life) | This project |
|---|---|
| Company donates a handbook | ShopEasy India uploads its *Laptop Return & Warranty Policy* |
| Librarian cleans and repairs the book | `normalizeText()` removes BOM, fixes line endings, strips junk |
| Book is torn into bookmark-sized pages | `chunkText()` → ~500-token overlapping chunks |
| Each page gets a magic location code | `embedDocuments()` → 384-number vector per chunk |
| Pages are shelved in the code-indexed room | **⏳ Vector DB (pending)** — `kb_chunks` + `vector(384)` |
| Visitor asks a question | Priya asks: *"Can I return my opened laptop after 5 days?"* |
| Librarian converts the question into a code | `embedQuery()` → 384-number vector with `query: ` prefix |
| Finds pages with the closest codes | **⏳ Vector search (pending)** — cosine similarity, top-K |
| Expert reads those pages and answers | **⏳ LLM answer (pending)** — prompt + retrieved chunks |

**The one rule that makes it all work:** pages and questions must be encoded by the **same model** (`intfloat/multilingual-e5-small`, 384 dims), so they live in the **same meaning space**.

---

## 2. Status Snapshot (what's done, what's next)

| Phase | Status | Where |
|---|---|---|
| DB schema (20 migrations: business, KB, agents, search, tools) | ✅ | `src/database/migrations/` |
| Infra: env config, Redis, logger, error sanitizer | ✅ | `src/config/`, `src/cache/`, `src/observability/`, `src/shared/` |
| Extract + normalize text | ✅ | `src/knowledge-base/ingestion/text-extractor.ts`, `text-normalizer.ts` |
| Token-based chunking | ✅ | `src/knowledge-base/ingestion/text-chunker.ts` |
| **Embedding (documents + queries)** — last completed step | ✅ | `src/knowledge-base/embeddings/` |
| **Vector DB storage** | ⏳ building now | `kb_chunks` needs `vector(384)` + cosine index |
| Vector search + search logging | ⏳ | `src/search/` (empty) |
| Orchestrator / LLM / Tools / MCP | ⏳ | `src/orchestrator/`, `src/llm/`, `src/tools/`, `src/mcp/` (empty) |

---

## 3. Pipeline Diagram

```
PART A — INGESTION (once per document upload)
  Raw markdown ─▶ extractText() ─▶ normalizeText() ─▶ chunkText() ─▶ embedDocuments() ─▶ [Vector DB: pending]
                  (validate)      (clean)            (500t/60overlap) (passage: + 384d)

PART B — QUERY (every customer question)
  Priya's question ─▶ embedQuery() ─▶ [Vector search: pending] ─▶ [LLM answer: pending] ─▶ [agent_runs log]
                     (query: + 384d)   (tenant + active           (system prompt +
                                         version filters,           top-K chunks)
                                         cosine top-K)
```

---

## 4. Part A — Ingestion, Step by Step (with the real example)

### 4.1 Raw upload

ShopEasy uploads a markdown policy (3 sections: Warranty Coverage, Return Policy, Warranty Claims). Real uploads are dirty: `\r\n` endings, hidden `\uFEFF` BOM, stray blank lines.

### 4.2 Clean — `extractText()` + `normalizeText()`

```ts
const extracted = extractText({
  sourceType: "markdown",
  content: rawPolicyText,
  metadata: { title: "Laptop Return & Warranty Policy" },
});
```

Real-life reason for each cleanup:

- **BOM removed** — an invisible Windows character that would sit inside the first chunk and distort its embedding
- **Line endings unified to `\n`** — Mac/Windows/Linux differ; the model needs one format
- **Trailing spaces stripped** — junk that costs tokens
- **Blank lines collapsed** — 10 empty lines between sections waste money, 1 is enough
- **Empty content throws `EMPTY_CONTENT`** — fail fast, never embed nothing

### 4.3 Tear into pages — `chunkText()`

```ts
const chunks = chunkText(extracted.text, { maxTokens: 500, overlapTokens: 60 });
// → [{ chunkIndex: 0, text: "...", tokenCount: 28 }, ...]
```

- Tokenizer: `js-tiktoken` `cl100k_base` (~1 token ≈ ¾ of a word)
- Cuts only at **natural boundaries** (blank line, newline, `.`, `!`, `?`) found in the last 25% of each 500-token window — sentences never get cut mid-word
- Each chunk **overlaps the previous by 60 tokens** — like two puzzle pieces sharing an edge, so meaning at the border is never lost

Example policy → effectively 3 chunks (Warranty, Return Rules, Claims Contact).

### 4.4 Meaning-GPS codes — `embedDocuments()`

```ts
const { embeddings } = await embeddingService.embedDocuments(chunks.map(c => c.text));
// embeddings: number[][], each length 384
```

Inside the provider (`HuggingFaceLocalEmbeddingProvider`, `Xenova/multilingual-e5-small` on CPU):

1. Trim + reject empty strings
2. Prefix each chunk with **`"passage: "`** (E5 models are trained asymmetrically — knowledge = passage, questions = query)
3. Run the model: `pooling: "mean"`, `normalize: true` (every vector becomes length 1 → cosine similarity becomes a plain dot product later)
4. Validate: exactly **384 finite numbers** per chunk

Result: Chunk 0, 1, 2 each get 384 numbers. Chunks about *returns* get coordinates near each other and far from the *contact email* chunk.

### 4.5 Shelf the pages ⏳ (next phase — vector storage)

```
kb_documents (tenant_id = ShopEasy, content_hash = sha256(normalized text))
  └─ kb_document_versions (v1, status 'active')
       └─ kb_chunks (text, token_count, content_hash + NEW: embedding vector(384))
```

Build checklist:

- [ ] Enable `pgvector`; add `embedding vector(384)` column to `kb_chunks`
- [ ] HNSW index on cosine distance
- [ ] Persist `embedding_model` + `dimensions` alongside vectors
- [ ] One transaction: chunks + vectors → then activate version + `current_version_id` (no half-saved documents)

---

## 5. Part B — Query Flow

### 5.1 Priya's question

> *"Can I return my ProBook Laptop after 5 days if I opened the box?"*

### 5.2 Encode the question — `embedQuery()`

```ts
const { embeddings } = await embeddingService.embedQuery([question]);
const queryVector = embeddings[0]; // 384 numbers
```

- Same model, same 384 dims — but prefixed **`"query: "`** instead of `passage: `
- L2-normalized, so it can be compared to chunk vectors by simple dot product
- Her question is *about* returns, so its vector already sits geometrically closest to the Return Policy chunk — that is the whole RAG trick: **retrieval by meaning distance, not keywords**

### 5.3 Search ⏳ (pending)

1. Filter `tenant_id = ShopEasy India` first — multi-tenant safety
2. Filter only active `current_version_id` chunks — never old drafts
3. Rank by cosine similarity, take top-K (e.g. K=3 from `agent_configs`):

| Rank | Chunk | Gist | Score (illustrative) |
|---|---|---|---|
| 1 | Chunk 1 | 7-day return; opened laptops only replace if defect reported in 48h | 0.93 |
| 2 | Chunk 0 | 1-year warranty | 0.76 |
| 3 | Chunk 2 | support@shopeasy.in contact | 0.64 |

4. Log `search_runs` + `search_results` (chunk ids, scores, model metadata)

### 5.4 Answer ⏳ (pending)

Prompt = system prompt + top-K chunks + question → LLM answers from Chunk 1:

> *"Opened laptops are not eligible for a standard return — only replacement if a hardware defect is reported within 48 hours. After 5 days, only a warranty-covered hardware issue qualifies; contact support@shopeasy.in with your order number."*

Cost/tokens/latency recorded in `llm_calls`; run closed in `agent_runs`.

---

## 6. Golden Rules for the Vector Phase

1. **384 dims everywhere** — switching to OpenAI (1536 dims) later means re-embedding everything; never mix dimensions in one index
2. **Prefixes are not optional** — `passage: ` for stored chunks, `query: ` for questions
3. **Every vector query filters tenant + active version** — this is the data-leak firewall
4. **Skip re-embedding unchanged docs** — compare `content_hash` before embedding (embedding is the costliest step)
5. **Keep `content_hash` per chunk too** — enables idempotent re-runs of the vector pipeline

---

## 7. One-Paragraph Recap

ShopEasy's policy is cleaned, torn into overlapping 500-token pages, and each page gets 384 numbers that act as meaning-GPS coordinates (done). Priya's question gets 384 numbers in the same space via the same model with the `query: ` prefix (done). The pending vector database stores those numbers and finds the closest ones per tenant; then search logging and the LLM complete the answer loop.
