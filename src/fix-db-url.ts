import fs from "node:fs";
import dotenv from "dotenv";

const envText = fs.readFileSync(".env", "utf8");
const dockerEnvText = fs.readFileSync(".env.pgvector", "utf8");

const appEnv = dotenv.parse(envText);
const dockerEnv = dotenv.parse(dockerEnvText);

const dockerPassword = dockerEnv.PGVECTOR_DB_PASSWORD;

if (!dockerPassword) {
  throw new Error("PGVECTOR_DB_PASSWORD not found.");
}

if (!appEnv.DATABASE_URL) {
  throw new Error("DATABASE_URL not found.");
}

const databaseUrl = new URL(appEnv.DATABASE_URL);

if (
  databaseUrl.hostname !== "localhost" ||
  databaseUrl.port !== "5433" ||
  databaseUrl.pathname !== "/rag_multi_agent"
) {
  throw new Error("Unexpected database target. No changes made.");
}

databaseUrl.password = dockerPassword;

const updatedDatabaseUrl = databaseUrl.toString();

const matchingLines = envText.match(/^\s*DATABASE_URL\s*=/gm) ?? [];

if (matchingLines.length !== 1) {
  throw new Error("Expected exactly one DATABASE_URL entry.");
}

const backupPath = ".env.backup";

if (fs.existsSync(backupPath)) {
  throw new Error("Backup already exists. Rename it before proceeding.");
}

fs.copyFileSync(".env", backupPath);

const updatedEnv = envText.replace(
  /^\s*DATABASE_URL\s*=.*$/m,
  `DATABASE_URL=${updatedDatabaseUrl}`,
);

fs.writeFileSync(".env", updatedEnv, "utf8");

console.log("DATABASE_URL updated successfully.");
console.log("Backup created: .env.backup");
console.log("Database target preserved: localhost:5433/rag_multi_agent");