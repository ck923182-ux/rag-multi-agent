import dotenv from "dotenv";

dotenv.config({ path: ".env.pgvector" });

dotenv.config({ path: ".env", override: true });

import { env } from "./config/env.js";

const databaseUrl = new URL(env.DATABASE_URL);

const urlPassword = decodeURIComponent(databaseUrl.password);
const dockerPassword = process.env.PGVECTOR_DB_PASSWORD;

console.log({
  databaseUrlPasswordLength: urlPassword.length,
  dockerPasswordExists: Boolean(dockerPassword),
  dockerPasswordLength: dockerPassword?.length ?? 0,
  passwordsMatch: urlPassword === dockerPassword,
});