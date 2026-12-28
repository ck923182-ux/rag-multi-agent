import type { ToolInputSchema } from "../tools/tool.types.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse<TResult = unknown> {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: TResult;
  error?: JsonRpcError;
}

export interface McpTransport {
  readonly name: string;
  send<TResult = unknown>(
    request: JsonRpcRequest,
    signal?: AbortSignal,
  ): Promise<JsonRpcResponse<TResult>>;
}

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: ToolInputSchema;
}

export interface McpToolListResult {
  tools: McpToolDescriptor[];
}

export interface McpToolCallParams {
  name: string;
  arguments: Record<string, unknown>;
}

export interface McpToolCallContent {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface McpToolCallResult {
  content: McpToolCallContent[];
  isError?: boolean;
  structuredContent?: unknown;
}

export interface McpAdapterOptions {
  /** Logical identifier for the connected MCP server. */
  serverName: string;
  /** Tool definition version recorded in ToolRegistryService. Defaults to 1. */
  version?: number;
  /** Optional prefix added to registered tool names (e.g. "wp" -> "wp.get_post"). */
  toolNamePrefix?: string;
}

export interface McpSyncResult {
  serverName: string;
  registeredToolNames: string[];
  totalTools: number;
}
