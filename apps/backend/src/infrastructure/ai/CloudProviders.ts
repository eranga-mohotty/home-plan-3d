import type { AssistantMessage } from "@hometwin/shared-schemas";
import {
  AssistantProviderError,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  assertProviderAllowed,
  collectSystemMessages,
  fetchJsonWithTimeout,
  isPlainRecord,
  normalizeHttpBaseUrl,
  type IAssistantProvider,
  type ProviderToolCall,
  type ProviderTurnInput,
  type ProviderTurnOutput,
} from "./IAssistantProvider.js";

export interface GeminiProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  allowRemoteAi?: boolean;
  timeoutMs?: number;
  name?: string;
  fetchFn?: typeof fetch;
}

export interface AnthropicProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  anthropicVersion?: string;
  maxTokens?: number;
  allowRemoteAi?: boolean;
  timeoutMs?: number;
  name?: string;
  fetchFn?: typeof fetch;
}

const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-20250514";
const DEFAULT_ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_ANTHROPIC_MAX_TOKENS = 1024;

function resolveApiKey(
  explicitKey: string | undefined,
  envVarName: string,
  providerName: string,
): string {
  const raw = explicitKey !== undefined ? explicitKey : process.env[envVarName];
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) {
    throw new AssistantProviderError(
      "ERR_MISSING_API_KEY",
      `${providerName} requires an API key via config or ${envVarName}.`,
    );
  }
  return trimmed;
}

function parseToolContentAsRecord(content: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(content);
    if (isPlainRecord(parsed)) {
      return parsed;
    }
    return { result: parsed };
  } catch {
    return { result: content };
  }
}

function mapGeminiMessage(message: AssistantMessage): Record<string, unknown> {
  if (message.role === "assistant") {
    return { role: "model", parts: [{ text: message.content }] };
  }
  if (message.role === "tool") {
    return {
      role: "user",
      parts: [
        {
          functionResponse: {
            name: message.toolName ?? "tool",
            response: parseToolContentAsRecord(message.content),
          },
        },
      ],
    };
  }
  return { role: "user", parts: [{ text: message.content }] };
}

function parseGeminiResponse(payload: unknown, providerName: string): ProviderTurnOutput {
  if (!isPlainRecord(payload) || !Array.isArray(payload.candidates) || payload.candidates.length === 0) {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${providerName} response is missing candidates.`,
    );
  }
  const candidate = payload.candidates[0];
  if (!isPlainRecord(candidate) || !isPlainRecord(candidate.content)) {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${providerName} response is missing candidates[0].content.`,
    );
  }
  const parts = Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
  const textParts: string[] = [];
  const toolCalls: ProviderToolCall[] = [];

  for (const part of parts) {
    if (!isPlainRecord(part)) {
      continue;
    }
    if (typeof part.text === "string") {
      textParts.push(part.text);
    }
    if (isPlainRecord(part.functionCall)) {
      const name = part.functionCall.name;
      if (typeof name !== "string" || name.trim().length === 0) {
        throw new AssistantProviderError(
          "ERR_PROVIDER_RESPONSE",
          `${providerName} functionCall.name must be a non-empty string.`,
        );
      }
      const rawArgs = part.functionCall.args;
      if (rawArgs !== undefined && !isPlainRecord(rawArgs)) {
        throw new AssistantProviderError(
          "ERR_PROVIDER_RESPONSE",
          `${providerName} functionCall.args for "${name}" must be an object.`,
        );
      }
      const rawId = part.functionCall.id;
      const id =
        typeof rawId === "string" && rawId.trim().length > 0
          ? rawId
          : `gemini_call_${toolCalls.length + 1}`;
      toolCalls.push({ id, name, args: rawArgs ?? {} });
    }
  }

  return {
    text: textParts.join("\n"),
    toolCalls,
    finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
  };
}

/**
 * Privacy-gated Gemini REST `generateContent` adapter (`isRemote = true`).
 * Never sends requests unless `allowRemoteAi === true` and an API key is configured.
 */
export class GeminiProvider implements IAssistantProvider {
  readonly name: string;
  readonly isRemote = true;

  private readonly explicitApiKey: string | undefined;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly allowRemoteAi: boolean;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch | undefined;

  constructor(options: GeminiProviderOptions = {}) {
    this.name = options.name ?? "gemini";
    this.explicitApiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_GEMINI_MODEL;
    this.baseUrl = normalizeHttpBaseUrl(
      options.baseUrl ?? DEFAULT_GEMINI_BASE_URL,
      this.name,
    );
    this.allowRemoteAi = options.allowRemoteAi ?? false;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    this.fetchFn = options.fetchFn;
  }

  async completeTurn(input: ProviderTurnInput): Promise<ProviderTurnOutput> {
    assertProviderAllowed(this, { allowRemoteAi: this.allowRemoteAi });
    const apiKey = resolveApiKey(this.explicitApiKey, "GEMINI_API_KEY", this.name);

    const systemText = collectSystemMessages(
      input.systemPrompt,
      input.contextJson,
      input.messages,
    );
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: systemText }] },
      contents: input.messages.filter((msg) => msg.role !== "system").map(mapGeminiMessage),
    };
    if (input.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: input.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ];
    }

    const payload = await fetchJsonWithTimeout({
      providerName: this.name,
      url: `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      secretToRedact: apiKey,
    });

    return parseGeminiResponse(payload, this.name);
  }
}

function mapAnthropicMessage(message: AssistantMessage): Record<string, unknown> {
  if (message.role === "assistant") {
    return { role: "assistant", content: message.content };
  }
  if (message.role === "tool") {
    return {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: message.toolCallId ?? "unknown_tool_call",
          content: message.content,
        },
      ],
    };
  }
  return { role: "user", content: message.content };
}

function parseAnthropicResponse(
  payload: unknown,
  providerName: string,
): ProviderTurnOutput {
  if (!isPlainRecord(payload) || !Array.isArray(payload.content)) {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${providerName} response is missing content array.`,
    );
  }
  const textParts: string[] = [];
  const toolCalls: ProviderToolCall[] = [];

  for (const block of payload.content) {
    if (!isPlainRecord(block)) {
      continue;
    }
    if (block.type === "text" && typeof block.text === "string") {
      textParts.push(block.text);
      continue;
    }
    if (block.type === "tool_use") {
      const name = block.name;
      if (typeof name !== "string" || name.trim().length === 0) {
        throw new AssistantProviderError(
          "ERR_PROVIDER_RESPONSE",
          `${providerName} tool_use.name must be a non-empty string.`,
        );
      }
      if (block.input !== undefined && !isPlainRecord(block.input)) {
        throw new AssistantProviderError(
          "ERR_PROVIDER_RESPONSE",
          `${providerName} tool_use.input for "${name}" must be an object.`,
        );
      }
      const id =
        typeof block.id === "string" && block.id.trim().length > 0
          ? block.id
          : `anthropic_call_${toolCalls.length + 1}`;
      toolCalls.push({ id, name, args: block.input ?? {} });
    }
  }

  return {
    text: textParts.join("\n"),
    toolCalls,
    finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
  };
}

/**
 * Privacy-gated Anthropic Messages API adapter (`isRemote = true`).
 * Never sends requests unless `allowRemoteAi === true` and an API key is configured.
 */
export class AnthropicProvider implements IAssistantProvider {
  readonly name: string;
  readonly isRemote = true;

  private readonly explicitApiKey: string | undefined;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly anthropicVersion: string;
  private readonly maxTokens: number;
  private readonly allowRemoteAi: boolean;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch | undefined;

  constructor(options: AnthropicProviderOptions = {}) {
    this.name = options.name ?? "anthropic";
    this.explicitApiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
    this.baseUrl = normalizeHttpBaseUrl(
      options.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL,
      this.name,
    );
    this.anthropicVersion = options.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION;
    this.maxTokens = options.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
    this.allowRemoteAi = options.allowRemoteAi ?? false;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    this.fetchFn = options.fetchFn;
  }

  async completeTurn(input: ProviderTurnInput): Promise<ProviderTurnOutput> {
    assertProviderAllowed(this, { allowRemoteAi: this.allowRemoteAi });
    const apiKey = resolveApiKey(this.explicitApiKey, "ANTHROPIC_API_KEY", this.name);

    const systemText = collectSystemMessages(
      input.systemPrompt,
      input.contextJson,
      input.messages,
    );
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: this.maxTokens,
      system: systemText,
      messages: input.messages.filter((msg) => msg.role !== "system").map(mapAnthropicMessage),
    };
    if (input.tools.length > 0) {
      body.tools = input.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }));
    }

    const payload = await fetchJsonWithTimeout({
      providerName: this.name,
      url: `${this.baseUrl}/messages`,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": this.anthropicVersion,
      },
      body,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      secretToRedact: apiKey,
    });

    return parseAnthropicResponse(payload, this.name);
  }
}
