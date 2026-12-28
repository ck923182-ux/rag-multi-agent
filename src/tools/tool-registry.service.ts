import { performance } from "node:perf_hooks";

import type {
  Tool,
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionLogger,
  ToolExecutionRecord,
  ToolExecutionResult,
  ToolFieldType,
  ToolInputSchema,
  ToolType,
} from "./tool.types.js";

export interface ToolRegistryOptions {
  logger?: ToolExecutionLogger;
}

export interface RegisterToolOptions {
  replace?: boolean;
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value));
}

function matchesFieldType(value: unknown, expectedType: ToolFieldType): boolean {
  switch (expectedType) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
  }
}

function validateArguments(
  input: Record<string, unknown>,
  schema: ToolInputSchema,
): string | null {
  for (const requiredKey of schema.required ?? []) {
    if (input[requiredKey] === undefined || input[requiredKey] === null) {
      return `Missing required argument "${requiredKey}".`;
    }
  }

  for (const [key, prop] of Object.entries(schema.properties)) {
    const value = input[key];
    if (value === undefined) {
      continue;
    }
    if (!matchesFieldType(value, prop.type)) {
      return `Argument "${key}" must be of type "${prop.type}".`;
    }
  }

  return null;
}

/**
 * Phase 8.1 — Tool Abstraction & Registry
 *
 * Provides a uniform, tenant-aware registry and executor for internal tools,
 * MCP tools (Phase 8.2), and external connectors (Phases 8.3–8.5).
 * Aligns status, versioning, and execution records with the tool_executions table.
 */
export class ToolRegistryService {
  private readonly tools = new Map<string, Tool>();
  private readonly logger: ToolExecutionLogger | undefined;

  constructor(options: ToolRegistryOptions = {}) {
    this.logger = options.logger;
  }

  register<
    TInput extends Record<string, unknown>,
    TOutput,
  >(tool: Tool<TInput, TOutput>, options: RegisterToolOptions = {}): void {
    const { name, version } = tool.definition;

    if (!name.trim()) {
      throw new Error("Tool name cannot be empty.");
    }

    if (!Number.isInteger(version) || version < 1) {
      throw new Error(`Tool "${name}" version must be a positive integer.`);
    }

    if (this.tools.has(name) && !options.replace) {
      throw new Error(`Tool "${name}" is already registered.`);
    }

    this.tools.set(name, tool as unknown as Tool);
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  listDefinitions(toolType?: ToolType): ToolDefinition[] {
    const definitions: ToolDefinition[] = [];

    for (const tool of this.tools.values()) {
      if (toolType === undefined || tool.definition.toolType === toolType) {
        definitions.push(tool.definition);
      }
    }

    return definitions;
  }

  async execute<TOutput = unknown>(
    toolName: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult<TOutput>> {
    if (!context.tenantId.trim()) {
      throw new Error("Tenant ID is required to execute a tool.");
    }

    const startedAtMs = performance.now();
    const startedAt = new Date().toISOString();
    const tool = this.tools.get(toolName);

    if (!tool) {
      const result: ToolExecutionResult<TOutput> = {
        toolName,
        toolVersion: null,
        status: "failed",
        data: null,
        latencyMs: roundMs(performance.now() - startedAtMs),
        startedAt,
        completedAt: new Date().toISOString(),
        errorCode: "TOOL_NOT_FOUND",
        errorMessage: `Tool "${toolName}" is not registered.`,
      };
      await this.emitLog(context, input, result);
      return result;
    }

    const toolVersion = tool.definition.version;

    if (context.signal?.aborted) {
      const result: ToolExecutionResult<TOutput> = {
        toolName,
        toolVersion,
        status: "cancelled",
        data: null,
        latencyMs: roundMs(performance.now() - startedAtMs),
        startedAt,
        completedAt: new Date().toISOString(),
        errorCode: "CANCELLED",
        errorMessage: `Tool "${toolName}" execution was cancelled before start.`,
      };
      await this.emitLog(context, input, result);
      return result;
    }

    const validationError = validateArguments(input, tool.definition.inputSchema);
    if (validationError !== null) {
      const result: ToolExecutionResult<TOutput> = {
        toolName,
        toolVersion,
        status: "failed",
        data: null,
        latencyMs: roundMs(performance.now() - startedAtMs),
        startedAt,
        completedAt: new Date().toISOString(),
        errorCode: "INVALID_ARGUMENTS",
        errorMessage: validationError,
      };
      await this.emitLog(context, input, result);
      return result;
    }

    try {
      const data = (await tool.execute(input, context)) as TOutput;
      const result: ToolExecutionResult<TOutput> = {
        toolName,
        toolVersion,
        status: "succeeded",
        data,
        latencyMs: roundMs(performance.now() - startedAtMs),
        startedAt,
        completedAt: new Date().toISOString(),
        metadata: {
          toolType: tool.definition.toolType,
        },
      };
      await this.emitLog(context, input, result);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isCancelled = Boolean(context.signal?.aborted);

      const result: ToolExecutionResult<TOutput> = {
        toolName,
        toolVersion,
        status: isCancelled ? "cancelled" : "failed",
        data: null,
        latencyMs: roundMs(performance.now() - startedAtMs),
        startedAt,
        completedAt: new Date().toISOString(),
        errorCode: isCancelled ? "CANCELLED" : "TOOL_EXECUTION_ERROR",
        errorMessage: message,
      };
      await this.emitLog(context, input, result);
      return result;
    }
  }

  private async emitLog(
    context: ToolExecutionContext,
    input: Record<string, unknown>,
    result: ToolExecutionResult<unknown>,
  ): Promise<void> {
    if (!this.logger) {
      return;
    }

    const record: ToolExecutionRecord = {
      tenantId: context.tenantId.trim(),
      toolName: result.toolName,
      toolVersion: result.toolVersion,
      status: result.status,
      arguments: input,
      resultMetadata: result.metadata ?? {},
      latencyMs: result.latencyMs,
      startedAt: result.startedAt,
      completedAt: result.completedAt,
    };

    if (context.agentId !== undefined) {
      record.agentId = context.agentId;
    }
    if (context.agentRunId !== undefined) {
      record.agentRunId = context.agentRunId;
    }
    if (result.errorCode !== undefined) {
      record.errorCode = result.errorCode;
    }
    if (result.errorMessage !== undefined) {
      record.errorMessage = result.errorMessage;
    }

    try {
      await this.logger.log(record);
    } catch {
      // Never let audit logging failure break tool execution result.
    }
  }
}

export const toolRegistry = new ToolRegistryService();
