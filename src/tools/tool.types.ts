export type ToolType =
  | "internal"
  | "mcp"
  | "wordpress"
  | "crm"
  | "product_api"
  | "http";

export type ToolExecutionStatus = "succeeded" | "failed" | "cancelled";

export type ToolFieldType = "string" | "number" | "boolean" | "object" | "array";

export interface ToolSchemaProperty {
  type: ToolFieldType;
  description?: string;
}

export interface ToolInputSchema {
  type: "object";
  properties: Record<string, ToolSchemaProperty>;
  required?: string[];
}

export interface ToolDefinition {
  name: string;
  version: number;
  toolType: ToolType;
  description: string;
  inputSchema: ToolInputSchema;
}

export interface ToolExecutionContext {
  tenantId: string;
  agentId?: string;
  agentRunId?: string;
  requestId?: string;
  signal?: AbortSignal;
}

export interface ToolExecutionResult<TOutput = unknown> {
  toolName: string;
  toolVersion: number | null;
  status: ToolExecutionStatus;
  data: TOutput | null;
  latencyMs: number;
  startedAt: string;
  completedAt: string;
  errorCode?: string;
  errorMessage?: string;
  metadata?: Record<string, unknown>;
}

export interface ToolExecutionRecord {
  tenantId: string;
  agentId?: string;
  agentRunId?: string;
  toolName: string;
  toolVersion: number | null;
  status: ToolExecutionStatus;
  arguments: Record<string, unknown>;
  resultMetadata: Record<string, unknown>;
  latencyMs: number;
  errorCode?: string;
  errorMessage?: string;
  startedAt: string;
  completedAt: string;
}

export interface ToolExecutionLogger {
  log(record: ToolExecutionRecord): Promise<void>;
}

export interface Tool<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput = unknown,
> {
  readonly definition: ToolDefinition;
  execute(input: TInput, context: ToolExecutionContext): Promise<TOutput>;
}
