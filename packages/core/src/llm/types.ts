import type { z } from "zod";

export interface GenerateRequest {
  system?: string;
  prompt: string;
  maxTokens?: number;
  /** Stops the call: an API request is aborted, an agent CLI is killed. */
  signal?: AbortSignal;
  /** Progress as it happens: text as it streams (where the provider can), and what the call used. */
  onEvent?: (event: ProviderEvent) => void;
}

/** What a call used. Cost is in US dollars and only when the provider reports it (an estimate). */
export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export type ProviderEvent = { type: "text"; text: string } | ({ type: "usage" } & Usage);

export interface ObjectRequest<T> extends GenerateRequest {
  schema: z.ZodType<T>;
  /** Short name for the output, used in prompts and errors (e.g. "job_evaluation"). */
  name?: string;
}

/**
 * The single seam between open-job-search and any AI model.
 *
 * Everything in core talks to this interface. Adapters exist for model APIs
 * (Anthropic, any OpenAI-compatible server) and for agent CLIs the user is
 * already signed in to (claude, codex, agy, hermes, opencode, custom).
 */
export interface LLMProvider {
  readonly id: string;
  readonly kind: "api" | "agent-cli";
  generateText(req: GenerateRequest): Promise<string>;
  /**
   * Optional native structured output. When absent, `generateObject` in
   * structured.ts falls back to prompting for JSON and validating it.
   */
  generateObjectNative?<T>(req: ObjectRequest<T>): Promise<T>;
}

/** The call was stopped through its signal. */
export class ProviderAbortError extends Error {
  override name = "ProviderAbortError";
  constructor(readonly providerId: string) {
    super(`[${providerId}] stopped`);
  }
}

export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    readonly providerId: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(`[${providerId}] ${message}`, options);
  }
}
