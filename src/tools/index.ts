export {
  ToolRegistryService,
  toolRegistry,
} from "./tool-registry.service.js";
export type {
  RegisterToolOptions,
  ToolRegistryOptions,
} from "./tool-registry.service.js";
export type {
  Tool,
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionLogger,
  ToolExecutionRecord,
  ToolExecutionResult,
  ToolExecutionStatus,
  ToolFieldType,
  ToolInputSchema,
  ToolSchemaProperty,
  ToolType,
} from "./tool.types.js";

export { WordPressConnector } from "./connectors/wordpress.connector.js";
export type {
  WordPressAuth,
  WordPressConnectorConfig,
  WordPressContentType,
  WordPressDocument,
  WordPressSearchOptions,
} from "./connectors/wordpress.types.js";

export { CrmConnector } from "./connectors/crm.connector.js";
export type {
  CrmAuth,
  CrmConnectorConfig,
  CrmCustomer,
  CrmOrderSummary,
} from "./connectors/crm.types.js";

export { ProductApiConnector } from "./connectors/product-api.connector.js";
export type {
  ExternalInventory,
  ExternalProduct,
  ProductApiAuth,
  ProductApiConnectorConfig,
} from "./connectors/product-api.types.js";
