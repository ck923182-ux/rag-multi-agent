
import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  // Application
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  PORT: z.coerce.number().int().positive().default(3000),

  // Database
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

  // Redis
  // REDIS_URL: z.string().min(1, "REDIS_URL is required"),

  // LLM Configuration (Phase 10)
  // LLM_PROVIDER: z.string().min(1, "LLM_PROVIDER is required"),
  // LLM_MODEL: z.string().min(1, "LLM_MODEL is required"),
  // ANTHROPIC_API_KEY: z.string().optional(),
  // OPENAI_API_KEY: z.string().optional(),

  // Embedding Configuration (Phase 3.5)
  EMBEDDING_PROVIDER: z
    .enum([
      "huggingface-local",
      "huggingface-hosted",
      "openai",
    ])
    .default("huggingface-local"),

  EMBEDDING_MODEL: z
    .string()
    .min(1, "EMBEDDING_MODEL is required")
    .default("intfloat/multilingual-e5-small"),

  // Required only for hosted Hugging Face inference.
  HF_TOKEN: z.string().optional(),
});

export const env = envSchema.parse(process.env);
