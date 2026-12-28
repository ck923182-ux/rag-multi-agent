import { ToolRegistryService } from "./tool-registry.service.js";
import type { Tool, ToolExecutionRecord } from "./tool.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeEchoTool(version = 1): Tool<{ message: string; repeat?: number }, string> {
  return {
    definition: {
      name: "echo",
      version,
      toolType: "internal",
      description: "Echoes a message back.",
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string", description: "Text to echo" },
          repeat: { type: "number", description: "Optional repeat count" },
        },
        required: ["message"],
      },
    },
    async execute(input) {
      const count = input.repeat ?? 1;
      return Array.from({ length: count }, () => input.message).join(" ");
    },
  };
}

async function testRegisterExecuteAndLog(): Promise<void> {
  console.log("\nTest: Registers tool, validates schema, executes, and logs record");

  const logs: ToolExecutionRecord[] = [];
  const registry = new ToolRegistryService({
    logger: {
      async log(record) {
        logs.push(record);
      },
    },
  });

  registry.register(makeEchoTool(1));
  assert(registry.has("echo"), "Expected echo registered.");
  assert(registry.listDefinitions("internal").length === 1, "Expected 1 internal tool.");
  assert(registry.listDefinitions("crm").length === 0, "Expected 0 crm tools.");

  const result = await registry.execute<string>(
    "echo",
    { message: "hi", repeat: 2 },
    { tenantId: "tenant-1", agentId: "a1", agentRunId: "r1" },
  );

  assert(result.status === "succeeded", `Expected succeeded, got ${result.status}.`);
  assert(result.data === "hi hi", `Expected 'hi hi', got '${result.data}'.`);
  assert(result.toolVersion === 1, "Expected toolVersion=1.");
  assert(logs.length === 1, "Expected 1 logged execution record.");
  assert(
    logs[0]?.tenantId === "tenant-1" &&
      logs[0]?.agentId === "a1" &&
      logs[0]?.agentRunId === "r1" &&
      logs[0]?.status === "succeeded",
    "Expected log record metadata populated.",
  );

  // Duplicate rejected unless replace=true.
  let threwDuplicate = false;
  try {
    registry.register(makeEchoTool(2));
  } catch {
    threwDuplicate = true;
  }
  assert(threwDuplicate, "Expected duplicate registration error.");

  registry.register(makeEchoTool(2), { replace: true });
  assert(registry.get("echo")?.definition.version === 2, "Expected version replaced.");

  console.log("PASS: Registers tool, validates schema, executes, and logs record");
}

async function testValidationMissingAndErrors(): Promise<void> {
  console.log("\nTest: Handles invalid args, missing tool, thrown error, and cancel");

  const registry = new ToolRegistryService();
  registry.register(makeEchoTool());

  const missingArg = await registry.execute(
    "echo",
    {},
    { tenantId: "tenant-1" },
  );
  assert(
    missingArg.status === "failed" && missingArg.errorCode === "INVALID_ARGUMENTS",
    "Expected INVALID_ARGUMENTS for missing required field.",
  );

  const wrongType = await registry.execute(
    "echo",
    { message: "ok", repeat: "two" },
    { tenantId: "tenant-1" },
  );
  assert(
    wrongType.status === "failed" && wrongType.errorCode === "INVALID_ARGUMENTS",
    "Expected INVALID_ARGUMENTS for wrong field type.",
  );

  const missingTool = await registry.execute(
    "does_not_exist",
    {},
    { tenantId: "tenant-1" },
  );
  assert(
    missingTool.status === "failed" && missingTool.errorCode === "TOOL_NOT_FOUND",
    "Expected TOOL_NOT_FOUND.",
  );

  registry.register({
    definition: {
      name: "boom",
      version: 1,
      toolType: "http",
      description: "Always throws.",
      inputSchema: { type: "object", properties: {} },
    },
    async execute() {
      throw new Error("Upstream 500");
    },
  });

  const failed = await registry.execute("boom", {}, { tenantId: "tenant-1" });
  assert(
    failed.status === "failed" &&
      failed.errorCode === "TOOL_EXECUTION_ERROR" &&
      failed.errorMessage === "Upstream 500",
    "Expected TOOL_EXECUTION_ERROR preserved.",
  );

  const controller = new AbortController();
  controller.abort();
  const cancelled = await registry.execute(
    "echo",
    { message: "hi" },
    { tenantId: "tenant-1", signal: controller.signal },
  );
  assert(
    cancelled.status === "cancelled" && cancelled.errorCode === "CANCELLED",
    "Expected CANCELLED for aborted signal.",
  );

  let threwTenant = false;
  try {
    await registry.execute("echo", { message: "hi" }, { tenantId: "   " });
  } catch {
    threwTenant = true;
  }
  assert(threwTenant, "Expected error for blank tenantId.");

  console.log("PASS: Handles invalid args, missing tool, thrown error, and cancel");
}

async function testLoggerErrorDoesNotBreakExecution(): Promise<void> {
  console.log("\nTest: Logger failure does not break succeeded tool result");

  const registry = new ToolRegistryService({
    logger: {
      async log() {
        throw new Error("Log sink offline");
      },
    },
  });
  registry.register(makeEchoTool());

  const result = await registry.execute<string>(
    "echo",
    { message: "ok" },
    { tenantId: "tenant-1" },
  );
  assert(result.status === "succeeded" && result.data === "ok", "Expected succeeded despite logger error.");

  console.log("PASS: Logger failure does not break succeeded tool result");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 8.1 Tool Abstraction Unit Tests ===");
  await testRegisterExecuteAndLog();
  await testValidationMissingAndErrors();
  await testLoggerErrorDoesNotBreakExecution();
  console.log("\nALL PHASE 8.1 TOOL ABSTRACTION TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
