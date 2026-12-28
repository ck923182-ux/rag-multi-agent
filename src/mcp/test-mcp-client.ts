import { ToolRegistryService } from "../tools/tool-registry.service.js";

import { HttpMcpTransport, McpClientService } from "./mcp-client.service.js";
import type {
  JsonRpcRequest,
  JsonRpcResponse,
  McpToolCallResult,
  McpTransport,
} from "./mcp.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function createMockTransport(
  handler: (req: JsonRpcRequest) => JsonRpcResponse<unknown>,
): { transport: McpTransport; requests: JsonRpcRequest[] } {
  const requests: JsonRpcRequest[] = [];
  const transport: McpTransport = {
    name: "mock-mcp",
    async send<TResult>(request: JsonRpcRequest): Promise<JsonRpcResponse<TResult>> {
      requests.push(request);
      return handler(request) as JsonRpcResponse<TResult>;
    },
  };
  return { transport, requests };
}

async function testSyncAndExecuteViaToolRegistry(): Promise<void> {
  console.log("\nTest: Syncs MCP tools into ToolRegistryService and executes them");

  const { transport, requests } = createMockTransport((req) => {
    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: [
            {
              name: "get_article",
              description: "Fetch an article by slug.",
              inputSchema: {
                type: "object",
                properties: {
                  slug: { type: "string", description: "Article slug" },
                },
                required: ["slug"],
              },
            },
          ],
        },
      };
    }

    if (req.method === "tools/call") {
      const params = req.params as {
        name: string;
        arguments: Record<string, unknown>;
      };
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [
            {
              type: "text",
              text: `Loaded ${params.name}:${String(params.arguments["slug"])}`,
            },
          ],
        },
      };
    }

    return {
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32601, message: "Method not found" },
    };
  });

  const client = new McpClientService(transport);
  const registry = new ToolRegistryService();

  const syncResult = await client.syncToolsIntoRegistry(registry, {
    serverName: "kb-mcp",
    toolNamePrefix: "kb",
    version: 2,
  });

  assert(syncResult.totalTools === 1, "Expected 1 synced tool.");
  assert(
    syncResult.registeredToolNames[0] === "kb.get_article",
    "Expected prefixed tool name kb.get_article.",
  );
  assert(
    registry.listDefinitions("mcp").length === 1,
    "Expected registered toolType='mcp'.",
  );

  // Missing required argument caught by ToolRegistryService before calling remote server.
  const invalid = await registry.execute(
    "kb.get_article",
    {},
    { tenantId: "tenant-1" },
  );
  assert(
    invalid.status === "failed" && invalid.errorCode === "INVALID_ARGUMENTS",
    "Expected INVALID_ARGUMENTS before remote call.",
  );
  assert(requests.length === 1, "Expected no remote tools/call for invalid args.");

  const valid = await registry.execute<McpToolCallResult>(
    "kb.get_article",
    { slug: "return-policy" },
    { tenantId: "tenant-1" },
  );
  assert(valid.status === "succeeded", `Expected succeeded, got ${valid.status}.`);
  assert(valid.toolVersion === 2, "Expected toolVersion=2.");
  assert(
    valid.data?.content[0]?.text === "Loaded get_article:return-policy",
    "Expected MCP tool call output.",
  );

  console.log("PASS: Syncs MCP tools into ToolRegistryService and executes them");
}

async function testJsonRpcErrorAndMcpIsError(): Promise<void> {
  console.log("\nTest: Handles JSON-RPC errors and MCP isError responses");

  const rpcErr = createMockTransport((req) => ({
    jsonrpc: "2.0",
    id: req.id,
    error: { code: -32601, message: "Unknown method" },
  }));
  const errClient = new McpClientService(rpcErr.transport);

  let rpcMessage = "";
  try {
    await errClient.listTools();
  } catch (error) {
    rpcMessage = error instanceof Error ? error.message : String(error);
  }
  assert(
    rpcMessage.includes("-32601") && rpcMessage.includes("Unknown method"),
    `Unexpected RPC error message: "${rpcMessage}".`,
  );

  const toolErr = createMockTransport((req) => ({
    jsonrpc: "2.0",
    id: req.id,
    result: {
      isError: true,
      content: [{ type: "text", text: "Record not found remotely" }],
    },
  }));
  const toolErrClient = new McpClientService(toolErr.transport);
  const registry = new ToolRegistryService();
  registry.register(
    toolErrClient.createToolAdapter(
      { name: "fetch_item" },
      { serverName: "remote" },
    ),
  );

  const result = await registry.execute(
    "fetch_item",
    {},
    { tenantId: "tenant-1" },
  );
  assert(
    result.status === "failed" &&
      result.errorCode === "TOOL_EXECUTION_ERROR" &&
      result.errorMessage === "Record not found remotely",
    "Expected MCP isError surfaced cleanly as TOOL_EXECUTION_ERROR.",
  );

  console.log("PASS: Handles JSON-RPC errors and MCP isError responses");
}

function testHttpTransportValidation(): void {
  console.log("\nTest: Validates HttpMcpTransport endpointUrl");

  const valid = new HttpMcpTransport({
    endpointUrl: "https://example.com/mcp",
  });
  assert(valid.name === "http-jsonrpc", "Expected http-jsonrpc name.");

  for (const badUrl of ["   ", "not-a-url", "ftp://example.com/mcp"]) {
    let threw = false;
    try {
      new HttpMcpTransport({ endpointUrl: badUrl });
    } catch {
      threw = true;
    }
    assert(threw, `Expected error for invalid endpointUrl "${badUrl}".`);
  }

  console.log("PASS: Validates HttpMcpTransport endpointUrl");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 8.2 MCP Integration Unit Tests ===");
  await testSyncAndExecuteViaToolRegistry();
  await testJsonRpcErrorAndMcpIsError();
  testHttpTransportValidation();
  console.log("\nALL PHASE 8.2 MCP INTEGRATION TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
