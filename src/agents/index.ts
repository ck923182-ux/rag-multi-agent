export { deleteAgent } from "./agent.service.js";

export type {
  Agent,
  AgentRequest,
  AgentResponse,
  AgentStatus,
  AgentType,
} from "./agent.types.js";

export {
  CustomerSupportAgent,
  customerSupportAgent,
} from "./customer-support.agent.js";
export type {
  CustomerSupportAgentDependencies,
  CustomerSupportAgentOptions,
  CustomerSupportData,
} from "./customer-support.agent.js";

export { PgUserCrmRepository, userCrmRepository } from "./user-crm.repository.js";
export { UserCrmAgent, userCrmAgent } from "./user-crm.agent.js";
export type { UserCrmAgentOptions } from "./user-crm.agent.js";
export type {
  CustomerRecord,
  OrderItemRecord,
  OrderRecord,
  OrderWithItems,
  UserCrmData,
  UserCrmLookupCriteria,
  UserCrmMatchSource,
  UserCrmRepository,
} from "./user-crm.types.js";

export { PgProductRepository, productRepository } from "./product.repository.js";
export { ProductAgent, productAgent } from "./product.agent.js";
export type { ProductAgentOptions } from "./product.agent.js";
export type {
  ProductData,
  ProductLookupCriteria,
  ProductMatchSource,
  ProductRecord,
  ProductRepository,
  ProductSearchOptions,
} from "./product.types.js";

export {
  PgInventoryRepository,
  inventoryRepository,
} from "./inventory.repository.js";
export {
  InventoryAgent,
  classifyStockStatus,
  inventoryAgent,
} from "./inventory.agent.js";
export type {
  InventoryAgentDependencies,
  InventoryAgentOptions,
} from "./inventory.agent.js";
export type {
  InventoryData,
  InventoryRecord,
  InventoryRepository,
  ProductWithInventory,
  StockStatus,
} from "./inventory.types.js";

export {
  InMemoryKbTrackingEventSink,
  KbTrackingAgent,
  defaultKbTrackingSink,
  kbTrackingAgent,
} from "./kb-tracking.agent.js";
export type { KbTrackingAgentOptions } from "./kb-tracking.agent.js";
export type {
  KbTrackingData,
  KbTrackingEvent,
  KbTrackingEventSink,
  KbTrackingEventType,
  KbTrackingSeverity,
} from "./kb-tracking.types.js";
