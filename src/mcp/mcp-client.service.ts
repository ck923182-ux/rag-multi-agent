import type { ToolRegistryService } from "../tools/tool-registry.service.js";
import type { Tool, ToolInputSchema } from "../tools/tool.types.js";

import type {
  JsonRpcRequest,
  JsonRpcResponse,
  McpAdapterOptions,
  McpSyncResult,
  McpToolCallResult,
  McpToolDescriptor,
  McpToolListResult,
  McpTransport,
} from "./mcp.types.js";

const DEFAULT_INPUT_SCHEMA: ToolInputSchema = {
  type: "object",
  properties: {},
};

export interface HttpMcpTransportOptions {
  endpointUrl: string;
  headers?: Record<string, string>;
}

/**
 * Lightweight built-in fetch-based JSON-RPC 2.0 transport for HTTP MCP servers.
 * Requires zero external npm packages (uses Node's native fetch API).
 */
export class HttpMcpTransport implements McpTransport {
  readonly name = "http-jsonrpc";

  private readonly endpointUrl: string;
  private readonly headers: Record<string, string>;

  constructor(options: HttpMcpTransportOptions) {
    const trimmed = options.endpointUrl.trim();
    if (!trimmed) {
      throw new Error("MCP endpointUrl is required.");
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid MCP endpointUrl: "${trimmed}".`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(
        `MCP endpointUrl must use http or https protocol (received "${parsed.protocol}").`,
      );
    }

    this.endpointUrl = trimmed;
    this.headers = {
      "Content-Type": "application/json",
      ...options.headers,
    };
  }

  async send<TResult = unknown>(
    request: JsonRpcRequest,
    signal?: AbortSignal,
  ): Promise<JsonRpcResponse<TResult>> {
    const fetchInit: RequestInit = {
      method: "POST",
      headers: this.headers,
      body: JSON.stringify(request),
    };
    if (signal !== undefined) {
      fetchInit.signal = signal;
    }

    const response = await fetch(this.endpointUrl, fetchInit);
    if (!response.ok) {
      throw new Error(
        `MCP HTTP transport failed with status ${response.status} ${response.statusText}.`,
      );
    }

    return (await response.json()) as JsonRpcResponse<TResult>;
  }
}

/**
 * Phase 8.2 — MCP Client & ToolRegistry Adapter
 *
 * Implements the core MCP JSON-RPC 2.0 tool methods (`tools/list`, `tools/call`)
 * and adapts discovered MCP tools into Phase 8.1 Tool definitions so they run
 * through ToolRegistryService with schema validation, cancellation, and logging.
 */
export class McpClientService {
  private nextRequestId = 1;

  constructor(private readonly transport: McpTransport) {}

  async listTools(signal?: AbortSignal): Promise<McpToolDescriptor[]> {
    const response = await this.sendRequest<McpToolListResult>(
      "tools/list",
      {},
      signal,
    );

    if (!response || !Array.isArray(response.tools)) {
      throw new Error("Invalid MCP tools/list response: missing tools array.");
    }

    return response.tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResult> {
    if (!name.trim()) {
      throw new Error("MCP tool name cannot be empty.");
    }

    const result = await this.sendRequest<McpToolCallResult>(
      "tools/call",
      {
        name: name.trim(),
        arguments: args,
      },
      signal,
    );

    if (!result || !Array.isArray(result.content)) {
      throw new Error(
        `Invalid MCP tools/call response for "${name}": missing content array.`,
      );
    }

    if (result.isError) {
      const errorText = result.content
        .map((item) => (typeof item.text === "string" ? item.text : ""))
        .filter(Boolean)
        .join(" ")
        .trim();

      throw new Error(errorText || `MCP tool "${name}" returned an error.`);
    }

    return result;
  }

  createToolAdapter(
    descriptor: McpToolDescriptor,
    options: McpAdapterOptions,
  ): Tool<Record<string, unknown>, McpToolCallResult> {
    const serverName = options.serverName.trim();
    if (!serverName) {
      throw new Error("MCP serverName is required.");
    }

    const version = options.version ?? 1;
    const registeredName = options.toolNamePrefix?.trim()
      ? `${options.toolNamePrefix.trim()}.${descriptor.name}`
      : descriptor.name;

    return {
      definition: {
        name: registeredName,
        version,
        toolType: "mcp",
        description:
          descriptor.description ??
          `MCP tool "${descriptor.name}" from server "${serverName}".`,
        inputSchema: descriptor.inputSchema ?? DEFAULT_INPUT_SCHEMA,
      },
      execute: async (input, context) => {
        return this.callTool(descriptor.name, input, context.signal);
      },
    };
  }

  async syncToolsIntoRegistry(
    registry: ToolRegistryService,
    options: McpAdapterOptions,
    signal?: AbortSignal,
  ): Promise<McpSyncResult> {
    const serverName = options.serverName.trim();
    if (!serverName) {
      throw new Error("MCP serverName is required.");
    }

    const descriptors = await this.listTools(signal);
    const registeredToolNames: string[] = [];

    for (const descriptor of descriptors) {
      const tool = this.createToolAdapter(descriptor, options);
      registry.register(tool, { replace: true });
      registeredToolNames.push(tool.definition.name);
    }

    return {
      serverName,
      registeredToolNames,
      totalTools: registeredToolNames.length,
    };
  }

  private async sendRequest<TResult>(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<TResult> {
    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      id: this.nextRequestId++,
      method,
      params,
    };

    const response = await this.transport.send<TResult>(request, signal);

    if (response.error) {
      throw new Error(
        `MCP error (${response.error.code}): ${response.error.message}`,
      );
    }

    if (response.result === undefined) {
      throw new Error(`MCP response for "${method}" is missing result.`);
    }

    return response.result;
  }
}
