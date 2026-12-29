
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
  LLM_PROVIDER: z
    .enum(["ollama", "claude", "openai", "gemini", "openai_compatible"])
    .default("ollama"),
  LLM_MODEL: z.string().min(1).default("qwen3:4b"),
  LLM_FALLBACK_MODELS: z.string().optional(),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  LLM_MAX_RETRIES: z.coerce.number().int().nonnegative().default(2),

  // Local Ollama (free local LLM)
  OLLAMA_BASE_URL: z.string().min(1).default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().min(1).default("qwen3:4b"),

  // Optional Commercial API Keys
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),

  // Optional Custom / Free OpenAI-Compatible Provider (Groq, OpenRouter, LM Studio, etc.)
  CUSTOM_LLM_BASE_URL: z.string().optional(),
  CUSTOM_LLM_API_KEY: z.string().optional(),
  CUSTOM_LLM_MODEL: z.string().optional(),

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
