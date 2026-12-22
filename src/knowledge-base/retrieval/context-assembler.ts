
import type {
  RetrievedChunk,
  RetrievalResult,
} from "./retrieval.types.js";

export interface ContextAssemblerInput {
  retrieval: RetrievalResult;
  maxContextCharacters?: number;
}

export interface AssembledContext {
  query: string;
  tenantId: string;
  context: string;
  sources: RetrievedChunk[];
  totalSources: number;
  truncated: boolean;
}

const DEFAULT_MAX_CONTEXT_CHARACTERS = 12000;

export class ContextAssembler {
  assemble(
    input: ContextAssemblerInput,
  ): AssembledContext {
    this.validateInput(input);

    const maxCharacters =
      input.maxContextCharacters ??
      DEFAULT_MAX_CONTEXT_CHARACTERS;

    const sections: string[] = [];
    const includedSources: RetrievedChunk[] = [];

    let currentLength = 0;
    let truncated = false;

    for (const [index, chunk] of input.retrieval.chunks.entries()) {
      const section = this.formatChunk(chunk, index + 1);

      const separator = sections.length > 0 ? "\n\n" : "";
      const requiredLength = separator.length + section.length;

      if (currentLength + requiredLength > maxCharacters) {
        truncated = true;
        break;
      }

      sections.push(section);
      includedSources.push(chunk);
      currentLength += requiredLength;
    }

    return {
      query: input.retrieval.query,
      tenantId: input.retrieval.tenantId,
      context: sections.join("\n\n"),
      sources: includedSources,
      totalSources: includedSources.length,
      truncated,
    };
  }

  private formatChunk(
    chunk: RetrievedChunk,
    sourceNumber: number,
  ): string {
    const sourceUrl = chunk.source.sourceUrl
      ? `Source URL: ${chunk.source.sourceUrl}`
      : "Source URL: Not available";

    return [
      `[Source ${sourceNumber}]`,
      `Document: ${chunk.source.documentTitle}`,
      `Source Type: ${chunk.source.sourceType}`,
      `Chunk Index: ${chunk.chunkIndex}`,
      `Similarity: ${chunk.similarity.toFixed(4)}`,
      sourceUrl,
      "",
      "Content:",
      chunk.content,
    ].join("\n");
  }

  private validateInput(
    input: ContextAssemblerInput,
  ): void {
    if (!input.retrieval.query.trim()) {
      throw new Error("Retrieval query cannot be empty.");
    }

    if (!input.retrieval.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    const maxCharacters =
      input.maxContextCharacters ??
      DEFAULT_MAX_CONTEXT_CHARACTERS;

    if (
      !Number.isInteger(maxCharacters) ||
      maxCharacters <= 0
    ) {
      throw new Error(
        "maxContextCharacters must be a positive integer.",
      );
    }
  }
}

export const contextAssembler = new ContextAssembler();
