import type { AssistantMessage, ToolDefinition } from "@hometwin/shared-schemas";

export type ProviderFinishReason = "stop" | "tool_calls";

export interface ProviderToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ProviderTurnInput {
  systemPrompt: string;
  messages: AssistantMessage[];
  tools: ToolDefinition[];
  contextJson: string;
}

export interface ProviderTurnOutput {
  text: string;
  toolCalls: ProviderToolCall[];
  finishReason: ProviderFinishReason;
}

export interface IAssistantProvider {
  readonly name: string;
  readonly isRemote: boolean;
  completeTurn(input: ProviderTurnInput): Promise<ProviderTurnOutput>;
}

export interface AssistantPrivacySettings {
  allowRemoteAi: boolean;
}

export type AssistantPrivacyErrorCode = "ERR_PRIVACY_BLOCKED";

/**
 * Raised when a remote AI provider is invoked without explicit user opt-in
 * (`allowRemoteAi === true`).
 */
export class AssistantPrivacyError extends Error {
  readonly code: AssistantPrivacyErrorCode;

  constructor(code: AssistantPrivacyErrorCode, message: string) {
    super(message);
    this.name = "AssistantPrivacyError";
    this.code = code;
  }
}

export type AssistantProviderErrorCode =
  | "ERR_MISSING_API_KEY"
  | "ERR_INVALID_CONFIG"
  | "ERR_PROVIDER_HTTP"
  | "ERR_PROVIDER_RESPONSE"
  | "ERR_PROVIDER_TIMEOUT"
  | "ERR_FAKE_EXHAUSTED";

/**
 * Typed provider failure that never exposes raw API keys, headers, or payload bodies.
 */
export class AssistantProviderError extends Error {
  readonly code: AssistantProviderErrorCode;
  readonly statusCode?: number;

  constructor(
    code: AssistantProviderErrorCode,
    message: string,
    statusCode?: number,
  ) {
    super(message);
    this.name = "AssistantProviderError";
    this.code = code;
    if (statusCode !== undefined) {
      this.statusCode = statusCode;
    }
  }
}

export const DEFAULT_PROVIDER_TIMEOUT_MS = 30_000;

/**
 * Enforces the local-first privacy gate before invoking any assistant provider.
 */
export function assertProviderAllowed(
  provider: Pick<IAssistantProvider, "name" | "isRemote">,
  settings: AssistantPrivacySettings,
): void {
  if (provider.isRemote && !settings.allowRemoteAi) {
    throw new AssistantPrivacyError(
      "ERR_PRIVACY_BLOCKED",
      `Remote AI provider "${provider.name}" is blocked because allowRemoteAi is disabled. Enable remote AI in settings or configure a local OpenAI-compatible endpoint (e.g., Ollama, vLLM, or LM Studio).`,
    );
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatSystemPromptWithContext(
  systemPrompt: string,
  contextJson: string,
): string {
  const trimmedContext = contextJson.trim();
  if (trimmedContext.length === 0) {
    return systemPrompt;
  }
  return `${systemPrompt}\n\nActive Project Context (JSON):\n${trimmedContext}`;
}

export function collectSystemMessages(
  systemPrompt: string,
  contextJson: string,
  messages: readonly AssistantMessage[],
): string {
  const extraSystem = messages
    .filter((msg) => msg.role === "system" && msg.content.trim().length > 0)
    .map((msg) => msg.content);
  const basePrompt =
    extraSystem.length > 0
      ? [systemPrompt, ...extraSystem].filter((part) => part.trim().length > 0).join("\n\n")
      : systemPrompt;
  return formatSystemPromptWithContext(basePrompt, contextJson);
}

export function normalizeHttpBaseUrl(baseUrl: string, providerName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new AssistantProviderError(
      "ERR_INVALID_CONFIG",
      `${providerName} baseUrl must be a valid HTTP(S) URL.`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AssistantProviderError(
      "ERR_INVALID_CONFIG",
      `${providerName} baseUrl must use http: or https: protocol.`,
    );
  }
  return baseUrl.replace(/\/+$/, "");
}

export function redactSecret(message: string, secret?: string): string {
  if (!secret || secret.length === 0) {
    return message;
  }
  return message.split(secret).join("[REDACTED]");
}

export interface FetchJsonOptions {
  providerName: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  fetchFn?: typeof fetch;
  secretToRedact?: string;
}

export async function fetchJsonWithTimeout(
  options: FetchJsonOptions,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs);

  const fetchImpl = options.fetchFn ?? globalThis.fetch;

  let response: Response;
  try {
    response = await fetchImpl(options.url, {
      method: "POST",
      headers: options.headers,
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new AssistantProviderError(
        "ERR_PROVIDER_TIMEOUT",
        `${options.providerName} request timed out after ${options.timeoutMs}ms.`,
      );
    }
    const rawMessage = error instanceof Error ? error.message : "Network request failed";
    const safeMessage = redactSecret(rawMessage, options.secretToRedact);
    throw new AssistantProviderError(
      "ERR_PROVIDER_HTTP",
      `${options.providerName} request failed: ${safeMessage}`,
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new AssistantProviderError(
      "ERR_PROVIDER_HTTP",
      `${options.providerName} returned HTTP ${response.status}.`,
      response.status,
    );
  }

  try {
    return await response.json();
  } catch {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${options.providerName} returned invalid JSON.`,
    );
  }
}
