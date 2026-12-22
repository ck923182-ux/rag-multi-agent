import { env } from "./src/config/env.js";

const databaseUrl = new URL(env.DATABASE_URL);

console.log({
  host: databaseUrl.hostname,
  port: databaseUrl.port || "5432",
  database: databaseUrl.pathname.slice(1),
});
