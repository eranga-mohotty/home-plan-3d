import type { AssistantMessage, ToolDefinition } from "@hometwin/shared-schemas";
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

export interface OpenAICompatibleProviderOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  allowRemoteAi?: boolean;
  timeoutMs?: number;
  temperature?: number;
  name?: string;
  fetchFn?: typeof fetch;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLoopbackBaseUrl(baseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return false;
  }
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

function mapMessage(message: AssistantMessage): Record<string, unknown> {
  if (message.role === "tool") {
    const mapped: Record<string, unknown> = {
      role: "tool",
      content: message.content,
    };
    if (message.toolCallId !== undefined) {
      mapped.tool_call_id = message.toolCallId;
    }
    if (message.toolName !== undefined) {
      mapped.name = message.toolName;
    }
    return mapped;
  }
  return {
    role: message.role,
    content: message.content,
  };
}

function mapTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

function parseToolArguments(
  rawArgs: unknown,
  providerName: string,
  toolName: string,
): Record<string, unknown> {
  if (rawArgs === undefined || rawArgs === null || rawArgs === "") {
    return {};
  }
  if (isPlainRecord(rawArgs)) {
    return rawArgs;
  }
  if (typeof rawArgs === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawArgs);
    } catch {
      throw new AssistantProviderError(
        "ERR_PROVIDER_RESPONSE",
        `${providerName} returned malformed JSON arguments for tool "${toolName}".`,
      );
    }
    if (!isPlainRecord(parsed)) {
      throw new AssistantProviderError(
        "ERR_PROVIDER_RESPONSE",
        `${providerName} tool "${toolName}" arguments must be a JSON object.`,
      );
    }
    return parsed;
  }
  throw new AssistantProviderError(
    "ERR_PROVIDER_RESPONSE",
    `${providerName} tool "${toolName}" arguments must be a JSON string or object.`,
  );
}

function parseToolCalls(
  rawToolCalls: unknown,
  providerName: string,
): ProviderToolCall[] {
  if (rawToolCalls === undefined || rawToolCalls === null) {
    return [];
  }
  if (!Array.isArray(rawToolCalls)) {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${providerName} response tool_calls must be an array.`,
    );
  }
  return rawToolCalls.map((item, index) => {
    if (!isPlainRecord(item) || !isPlainRecord(item.function)) {
      throw new AssistantProviderError(
        "ERR_PROVIDER_RESPONSE",
        `${providerName} response tool_calls[${index}] is malformed.`,
      );
    }
    const name = item.function.name;
    if (typeof name !== "string" || name.trim().length === 0) {
      throw new AssistantProviderError(
        "ERR_PROVIDER_RESPONSE",
        `${providerName} response tool_calls[${index}].function.name must be a non-empty string.`,
      );
    }
    if (item.id !== undefined && (typeof item.id !== "string" || item.id.trim().length === 0)) {
      throw new AssistantProviderError(
        "ERR_PROVIDER_RESPONSE",
        `${providerName} response tool_calls[${index}].id must be a non-empty string.`,
      );
    }
    const id = typeof item.id === "string" ? item.id : `call_${index + 1}`;
    const args = parseToolArguments(item.function.arguments, providerName, name);
    return { id, name, args };
  });
}

function parseOpenAIResponse(
  payload: unknown,
  providerName: string,
): ProviderTurnOutput {
  if (!isPlainRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${providerName} response is missing choices.`,
    );
  }
  const firstChoice = payload.choices[0];
  if (!isPlainRecord(firstChoice) || !isPlainRecord(firstChoice.message)) {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${providerName} response is missing choices[0].message.`,
    );
  }
  const content = firstChoice.message.content;
  if (content !== undefined && content !== null && typeof content !== "string") {
    throw new AssistantProviderError(
      "ERR_PROVIDER_RESPONSE",
      `${providerName} response message.content must be a string or null.`,
    );
  }
  const toolCalls = parseToolCalls(firstChoice.message.tool_calls, providerName);
  return {
    text: typeof content === "string" ? content : "",
    toolCalls,
    finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
  };
}

/**
 * OpenAI-compatible chat completions adapter using Node 22 native fetch.
 * Loopback URLs (`localhost`, `127.0.0.1`, `[::1]`) are marked `isRemote = false`
 * for local Ollama/vLLM/LM Studio; non-loopback URLs require `allowRemoteAi === true`.
 */
export class OpenAICompatibleProvider implements IAssistantProvider {
  readonly name: string;
  readonly isRemote: boolean;

  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly allowRemoteAi: boolean;
  private readonly timeoutMs: number;
  private readonly temperature: number | undefined;
  private readonly fetchFn: typeof fetch | undefined;

  constructor(options: OpenAICompatibleProviderOptions) {
    this.name = options.name ?? "openai-compatible";
    this.baseUrl = normalizeHttpBaseUrl(options.baseUrl, this.name);
    this.isRemote = !isLoopbackBaseUrl(this.baseUrl);
    if (options.model.trim().length === 0) {
      throw new AssistantProviderError(
        "ERR_INVALID_CONFIG",
        `${this.name} model must be a non-empty string.`,
      );
    }
    this.model = options.model;
    const trimmedKey = options.apiKey?.trim();
    this.apiKey = trimmedKey && trimmedKey.length > 0 ? trimmedKey : undefined;
    this.allowRemoteAi = options.allowRemoteAi ?? false;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    this.temperature = options.temperature;
    this.fetchFn = options.fetchFn;
  }

  async completeTurn(input: ProviderTurnInput): Promise<ProviderTurnOutput> {
    assertProviderAllowed(this, { allowRemoteAi: this.allowRemoteAi });

    const systemContent = collectSystemMessages(
      input.systemPrompt,
      input.contextJson,
      input.messages,
    );
    const messages: Record<string, unknown>[] = [
      { role: "system", content: systemContent },
      ...input.messages.filter((msg) => msg.role !== "system").map(mapMessage),
    ];

    const body: Record<string, unknown> = {
      model: this.model,
      messages,
    };
    if (input.tools.length > 0) {
      body.tools = input.tools.map(mapTool);
    }
    if (this.temperature !== undefined) {
      body.temperature = this.temperature;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey !== undefined) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const payload = await fetchJsonWithTimeout({
      providerName: this.name,
      url: `${this.baseUrl}/chat/completions`,
      headers,
      body,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      secretToRedact: this.apiKey,
    });

    return parseOpenAIResponse(payload, this.name);
  }
}
