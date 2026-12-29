import "dotenv/config";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  CustomerSupportAgent,
  InventoryAgent,
  KbTrackingAgent,
  ProductAgent,
  UserCrmAgent,
} from "../src/agents/index.js";
import {
  KbEventStoreService,
  KbIntelligenceService,
} from "../src/knowledge/index.js";
import {
  OllamaProvider,
  createLlmGatewayFromEnv,
  loadLlmEnvConfig,
} from "../src/llm/index.js";
import { McpClientService } from "../src/mcp/index.js";
import { MetricsService, TracerService } from "../src/observability/index.js";
import { OrchestratorService } from "../src/orchestrator/index.js";
import type {
  OrchestratorOutput,
  SynthesizedResponse,
  SynthesizerProvider,
} from "../src/orchestrator/index.js";
import { DeterministicSynthesizer } from "../src/orchestrator/synthesizer.service.js";
import {
  queryClassifierService,
  searchEvidenceService,
  searchRankingService,
  strategySelectorService,
} from "../src/search/index.js";
import {
  CrmConnector,
  ProductApiConnector,
  ToolRegistryService,
  WordPressConnector,
} from "../src/tools/index.js";

import {
  DEMO_CUSTOMERS,
  DEMO_INVENTORY,
  DEMO_KB_CHUNKS,
  DEMO_KB_DOCUMENTS,
  DEMO_ORDERS,
  DEMO_PRODUCTS,
  DEMO_TENANT_ID,
  DEMO_TENANT_NAME,
  createDemoInventoryRepository,
  createDemoProductRepository,
  createDemoUserCrmRepository,
  searchDemoKbChunks,
} from "./sample-data.js";

const PORT = Number(process.env["DEMO_PORT"] ?? 3000);
const INDEX_HTML_PATH = resolve(process.cwd(), "demo", "index.html");

const tracer = new TracerService();
const metrics = new MetricsService();
const kbEventStore = new KbEventStoreService();
const kbIntelligence = new KbIntelligenceService(kbEventStore);
const llmConfig = loadLlmEnvConfig();
const llmGateway = createLlmGatewayFromEnv(
  { ...llmConfig, timeoutMs: Math.max(llmConfig.timeoutMs, 180000) },
  metrics.createLlmCallLogger(),
);
const ollamaCheck = new OllamaProvider({
  baseUrl: llmConfig.ollamaBaseUrl,
  defaultModel: llmConfig.ollamaModel,
});

// Wire Phase 6 agents with real Phase 5 pipeline + realistic ShopEasy sample repositories.
const productAgent = new ProductAgent(createDemoProductRepository());
const inventoryAgent = new InventoryAgent(
  {
    products: productAgent,
    inventory: createDemoInventoryRepository(),
  },
  { lowStockThreshold: 5 },
);
const userCrmAgent = new UserCrmAgent(createDemoUserCrmRepository());
const kbTrackingAgent = new KbTrackingAgent(kbEventStore);
const customerSupportAgent = new CustomerSupportAgent({
  classifier: queryClassifierService,
  strategySelector: strategySelectorService,
  retriever: {
    async retrieve(input) {
      const candidates = searchDemoKbChunks(input.query, input.topK ?? 5);
      return {
        requestId: `demo-req-${Date.now()}`,
        tenantId: input.tenantId,
        query: input.query,
        plannedProfile: input.plan.profile,
        executedProfile: candidates.length > 0 ? input.plan.profile : "keyword",
        fallbackProfile: input.plan.fallbackProfile,
        usedPlanFallback: candidates.length === 0,
        fallbackTrigger: candidates.length === 0 ? "empty_results" : "none",
        fallbackReason: candidates.length === 0 ? "Primary returned 0 matches." : null,
        candidatePoolSize: input.topK ?? 5,
        totalCandidates: candidates.length,
        latencyMs: 12.4,
        strategiesRequested: input.plan.strategies,
        strategiesSucceeded: input.plan.strategies,
        timings: [],
        errors: [],
        candidates,
      };
    },
  },
  ranker: searchRankingService,
  evidenceBuilder: searchEvidenceService,
});

const deterministicSynthesizer = new DeterministicSynthesizer();

const llmSynthesizer: SynthesizerProvider = {
  name: `llm-${llmConfig.provider}/${llmConfig.model}`,
  async synthesize(output: OrchestratorOutput): Promise<SynthesizedResponse> {
    const base = await deterministicSynthesizer.synthesize(output);
    if (output.status === "failed" || output.status === "no_agents") {
      return base;
    }

    const facts = base.sections
      .filter((s) => s.agentType !== "kb_tracking")
      .map((s) => `### ${s.title}\n${s.content}`)
      .join("\n\n");

    const response = await llmGateway.generate({
      tenantId: output.tenantId,
      messages: [
        {
          role: "system",
          content:
            "You are a concise, accurate customer support assistant for ShopEasy India. Answer strictly using the verified agent facts below and preserve citation tags like [S1]. Never invent facts.",
        },
        {
          role: "user",
          content: `Customer question: ${output.query}\n\nVerified facts:\n${facts}`,
        },
      ],
      temperature: 0.2,
      maxTokens: 600,
    });

    return {
      ...base,
      answer: response.text || base.answer,
      synthesizer: `${response.provider}/${response.model}`,
    };
  },
};

const orchestrator = new OrchestratorService(
  {
    customer_support: customerSupportAgent,
    user_crm: userCrmAgent,
    product: productAgent,
    inventory: inventoryAgent,
    kb_tracking: kbTrackingAgent,
  },
  {
    enableRouting: true,
    executionMode: "parallel",
    enableDependencies: true,
    enableSynthesis: true,
    synthesizer: deterministicSynthesizer,
  },
);

// Wire Phase 8 ToolRegistryService + mock connectors (WordPress, CRM, Product API, MCP).
const toolRegistry = new ToolRegistryService({
  logger: metrics.createToolExecutionLogger(),
});

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? "OK" : "Not Found",
    headers: { "Content-Type": "application/json" },
  });
}

const wpConnector = new WordPressConnector({
  baseUrl: "https://help.shopeasy.in",
  fetchFn: async () =>
    makeJsonResponse(
      DEMO_KB_CHUNKS.map((chunk, i) => ({
        id: i + 1,
        slug: chunk.documentId,
        status: "publish",
        link: chunk.sourceUrl,
        modified_gmt: "2026-12-20T10:00:00",
        title: { rendered: chunk.title },
        content: { rendered: `<p>${chunk.content}</p>` },
        excerpt: { rendered: `<p>${chunk.content.slice(0, 90)}...</p>` },
      })),
    ),
});

const crmConnector = new CrmConnector({
  baseUrl: "https://crm.shopeasy.in",
  fetchFn: async (input) => {
    const url = String(input);
    if (url.includes("/orders")) {
      return makeJsonResponse(
        DEMO_ORDERS.map((o) => ({
          external_id: o.externalId,
          order_number: o.orderNumber,
          status: o.status,
          total_amount: o.totalAmount,
          currency: o.currency,
          created_at: o.createdAt.toISOString(),
        })),
      );
    }
    const c = DEMO_CUSTOMERS[0]!;
    return makeJsonResponse({
      external_id: c.externalId,
      first_name: c.firstName,
      last_name: c.lastName,
      email: c.email,
      phone: c.phone,
      status: c.status,
    });
  },
});

const productApiConnector = new ProductApiConnector({
  baseUrl: "https://catalog.shopeasy.in",
  fetchFn: async (input) => {
    const url = String(input);
    if (url.endsWith("/inventory")) {
      const sku = decodeURIComponent(url.split("/products/")[1]!.split("/")[0]!);
      const product = DEMO_PRODUCTS.find((p) => p.sku.toUpperCase() === sku.toUpperCase());
      const inv = product
        ? DEMO_INVENTORY.find((i) => i.productId === product.id)
        : undefined;
      return inv
        ? makeJsonResponse({
            sku,
            quantity: inv.quantity,
            reserved_quantity: inv.reservedQuantity,
          })
        : makeJsonResponse({ error: "Not found" }, 404);
    }
    if (url.includes("/products?q=")) {
      return makeJsonResponse(DEMO_PRODUCTS);
    }
    const sku = decodeURIComponent(url.split("/products/")[1]!);
    const product = DEMO_PRODUCTS.find((p) => p.sku.toUpperCase() === sku.toUpperCase());
    return product ? makeJsonResponse(product) : makeJsonResponse({ error: "Not found" }, 404);
  },
});

const mcpClient = new McpClientService({
  name: "demo-mcp-server",
  async send(req) {
    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: [
            {
              name: "check_sla",
              description: "Returns ShopEasy shipping & refund SLA windows by topic.",
              inputSchema: {
                type: "object",
                properties: {
                  topic: { type: "string", description: "shipping | refund | warranty" },
                },
                required: ["topic"],
              },
            },
          ],
        } as never,
      };
    }
    const topic = String((req.params?.["arguments"] as Record<string, unknown> | undefined)?.["topic"] ?? "general");
    const slaMap: Record<string, string> = {
      shipping: "Standard: 3–5 business days | Express (metro): 1–2 business days",
      refund: "Return window: 7 days (unopened) | Refund payout: 5 business days",
      warranty: "ProBook laptops: 1-year limited hardware warranty",
    };
    return {
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [
          {
            type: "text",
            text: slaMap[topic.toLowerCase()] ?? "Contact support@shopeasy.in for SLA details.",
          },
        ],
      } as never,
    };
  },
});

for (const tool of wpConnector.createTools()) toolRegistry.register(tool);
for (const tool of crmConnector.createTools()) toolRegistry.register(tool);
for (const tool of productApiConnector.createTools()) toolRegistry.register(tool);

// Seed one realistic KB gap event so Phase 12 looks immediately alive on first open.
await mcpClient.syncToolsIntoRegistry(toolRegistry, {
  serverName: "shopeasy-mcp",
  toolNamePrefix: "mcp",
});
await kbEventStore.record({
  eventId: "seed-gap-1",
  tenantId: DEMO_TENANT_ID,
  query: "Do you offer international shipping to Singapore?",
  eventType: "unanswered_query",
  severity: "action_required",
  confidence: 0,
  hasEvidence: false,
  isLowConfidence: true,
  usedFallback: true,
  uniqueDocumentCount: 0,
  topChunkIds: [],
  reasons: ["No international shipping policy found in KB."],
  recordedAt: "2026-12-28T18:10:00Z",
});

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const method = req.method ?? "GET";

  try {
    if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = await readFile(INDEX_HTML_PATH, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (method === "GET" && url.pathname === "/api/status") {
      let ollamaModels: string[] = [];
      let ollamaOnline = false;
      try {
        ollamaModels = await ollamaCheck.listModels();
        ollamaOnline = true;
      } catch {
        ollamaOnline = false;
      }

      sendJson(res, 200, {
        tenantId: DEMO_TENANT_ID,
        tenantName: DEMO_TENANT_NAME,
        phasesCompleted: "1–12 (13–14 pending)",
        agents: orchestrator.listAgents(),
        toolsCount: toolRegistry.listDefinitions().length,
        llm: {
          configuredProvider: llmConfig.provider,
          configuredModel: llmConfig.model,
          ollamaOnline,
          ollamaModels,
        },
        sampleData: {
          customers: DEMO_CUSTOMERS.length,
          orders: DEMO_ORDERS.length,
          products: DEMO_PRODUCTS.length,
          kbChunks: DEMO_KB_CHUNKS.length,
        },
      });
      return;
    }

    if (method === "POST" && url.pathname === "/api/query") {
      const body = await readJsonBody(req);
      const query = String(body["query"] ?? "").trim();
      const useLlm = Boolean(body["useLlm"]);
      const context =
        typeof body["context"] === "object" && body["context"] !== null
          ? (body["context"] as Record<string, unknown>)
          : undefined;

      if (!query) {
        sendJson(res, 400, { error: "Query is required." });
        return;
      }

      const traceId = tracer.createTraceId();
      const output = await tracer.withSpan(
        {
          traceId,
          name: "orchestrator.run",
          tenantId: DEMO_TENANT_ID,
          attributes: { query, useLlm },
        },
        async (rootSpan) => {
          const runResult = await orchestrator.run({
            tenantId: DEMO_TENANT_ID,
            query,
            requestId: traceId,
            ...(context !== undefined ? { context } : {}),
          });

          rootSpan.setAttribute("selectedAgents", runResult.selectedAgents);
          rootSpan.setAttribute("status", runResult.status);

          for (const step of runResult.stepResults) {
            const span = tracer.startSpan({
              traceId,
              parentSpanId: rootSpan.spanId,
              name: `agent.${step.agentType}`,
              tenantId: DEMO_TENANT_ID,
              attributes: { status: step.status, durationMs: step.durationMs },
            });
            span.end(step.status === "failed" ? step.response?.error : undefined);
          }

          if (useLlm) {
            try {
              runResult.synthesized = await tracer.withSpan(
                {
                  traceId,
                  parentSpanId: rootSpan.spanId,
                  name: "llm.synthesize",
                  tenantId: DEMO_TENANT_ID,
                },
                () => llmSynthesizer.synthesize(runResult),
              );
            } catch (error) {
              runResult.warnings.push(
                `[llm] Fallback to deterministic synthesizer: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }

          return runResult;
        },
      );

      metrics.recordOrchestratorOutput(output);
      sendJson(res, 200, output);
      return;
    }

    if (method === "GET" && url.pathname === "/api/observability") {
      sendJson(res, 200, {
        snapshot: metrics.getSnapshot(DEMO_TENANT_ID),
        recentSpans: tracer.getRecentSpans(40, DEMO_TENANT_ID),
      });
      return;
    }

    if (method === "GET" && url.pathname === "/api/kb-intelligence") {
      sendJson(
        res,
        200,
        kbIntelligence.buildReport(DEMO_TENANT_ID, DEMO_KB_DOCUMENTS, {
          staleAfterDays: 90,
          criticalStaleAfterDays: 180,
        }),
      );
      return;
    }

    if (method === "GET" && url.pathname === "/api/tools") {
      sendJson(res, 200, { tools: toolRegistry.listDefinitions() });
      return;
    }

    if (method === "POST" && url.pathname === "/api/tools/run") {
      const body = await readJsonBody(req);
      const toolName = String(body["toolName"] ?? "").trim();
      const args =
        typeof body["args"] === "object" && body["args"] !== null
          ? (body["args"] as Record<string, unknown>)
          : {};

      const result = await toolRegistry.execute(toolName, args, {
        tenantId: DEMO_TENANT_ID,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && url.pathname === "/api/reset") {
      metrics.reset();
      tracer.clear();
      kbEventStore.clear(DEMO_TENANT_ID);
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    metrics.recordError({
      tenantId: DEMO_TENANT_ID,
      source: "system",
      code: "DEMO_SERVER_ERROR",
      message,
    });
    sendJson(res, 500, { error: message });
  }
}

const server = createServer((req, res) => {
  void handleRequest(req, res);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`\nShopEasy AI — Multi-Agent Support Platform running at http://localhost:${PORT}`);
  console.log(`Workspace:    ${DEMO_TENANT_NAME} (${DEMO_TENANT_ID})`);
  console.log(`Agents:       ${orchestrator.listAgents().join(", ")}`);
  console.log(`Integrations: ${toolRegistry.listDefinitions().length} connected (WordPress, CRM, Product API, MCP)`);
  console.log(`AI Engine:    ${llmConfig.provider}/${llmConfig.model} (selectable in UI)\n`);
});
