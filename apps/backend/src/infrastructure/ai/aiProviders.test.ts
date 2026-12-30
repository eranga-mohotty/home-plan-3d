import { ScenarioOperationSchema, type ToolDefinition } from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicProvider,
  AssistantPrivacyError,
  AssistantProviderError,
  FakeAssistantProvider,
  GeminiProvider,
  OpenAICompatibleProvider,
  assertProviderAllowed,
  createDefaultRenovationProvider,
  isLoopbackBaseUrl,
  type ProviderTurnInput,
} from "./index.js";

const SAMPLE_TOOLS: ToolDefinition[] = [
  {
    name: "create_scenario",
    description: "Create a draft scenario from base.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        name: { type: "string" },
      },
      required: ["projectId", "name"],
    },
  },
];

const BASE_TURN_INPUT: ProviderTurnInput = {
  systemPrompt: "You are HomeTwin.",
  messages: [{ role: "user", content: "Add a pergola on the patio." }],
  tools: SAMPLE_TOOLS,
  contextJson: JSON.stringify({
    projectId: "proj-pool-01",
    floors: [{ id: "floor-ground" }],
  }),
};

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("FakeAssistantProvider", () => {
  it("plays back a deterministic multi-turn queue and clones outputs", async () => {
    const provider = new FakeAssistantProvider({
      turns: [
        {
          text: "Creating draft.",
          toolCalls: [
            {
              id: "call-1",
              name: "create_scenario",
              args: { projectId: "p1", name: "Draft 1" },
            },
          ],
          finishReason: "tool_calls",
        },
        {
          text: "Done.",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });

    expect(provider.isRemote).toBe(false);
    expect(provider.callCount).toBe(0);
    expect(provider.remainingTurns).toBe(2);

    const first = await provider.completeTurn(BASE_TURN_INPUT);
    expect(first.finishReason).toBe("tool_calls");
    expect(first.toolCalls[0]?.name).toBe("create_scenario");
    first.text = "mutated";

    const second = await provider.completeTurn(BASE_TURN_INPUT);
    expect(second.finishReason).toBe("stop");
    expect(second.text).toBe("Done.");
    expect(provider.callCount).toBe(2);
    expect(provider.remainingTurns).toBe(0);
    expect(provider.recordedInputs).toHaveLength(2);

    provider.reset();
    const replayed = await provider.completeTurn(BASE_TURN_INPUT);
    expect(replayed.text).toBe("Creating draft.");
  });

  it("throws ERR_FAKE_EXHAUSTED when the turn queue is depleted", async () => {
    const provider = new FakeAssistantProvider({
      turns: [{ text: "Only turn", toolCalls: [], finishReason: "stop" }],
    });

    await provider.completeTurn(BASE_TURN_INPUT);

    await expect(provider.completeTurn(BASE_TURN_INPUT)).rejects.toMatchObject({
      name: "AssistantProviderError",
      code: "ERR_FAKE_EXHAUSTED",
    });
  });

  it("executes default renovation script with schema-valid assumed pergola and dynamic scenarioId", async () => {
    const provider = createDefaultRenovationProvider();

    const turn1 = await provider.completeTurn(BASE_TURN_INPUT);
    expect(turn1.finishReason).toBe("tool_calls");
    expect(turn1.toolCalls.map((tc) => tc.name)).toEqual(["create_scenario_draft"]);
    expect(turn1.toolCalls[0]?.args.projectId).toBe("proj-pool-01");

    const turn2Input: ProviderTurnInput = {
      ...BASE_TURN_INPUT,
      messages: [
        ...BASE_TURN_INPUT.messages,
        {
          role: "tool",
          toolCallId: "fake-call-1",
          toolName: "create_scenario_draft",
          content: JSON.stringify({
            ok: true,
            toolName: "create_scenario_draft",
            data: { scenarioId: "scen-abc-123", status: "draft" },
            warnings: [],
            errors: [],
          }),
        },
      ],
    };

    const turn2 = await provider.completeTurn(turn2Input);
    expect(turn2.toolCalls.map((tc) => tc.name)).toEqual(["apply_scenario_operations"]);
    expect(turn2.toolCalls[0]?.args.scenarioId).toBe("scen-abc-123");

    const operations = turn2.toolCalls[0]?.args.operations;
    expect(Array.isArray(operations)).toBe(true);
    const firstOp = Array.isArray(operations) ? operations[0] : undefined;
    const parsedOp = ScenarioOperationSchema.safeParse(firstOp);
    expect(parsedOp.success).toBe(true);
    if (parsedOp.success) {
      expect(parsedOp.data.type).toBe("ADD_OBJECT");
      if (parsedOp.data.type === "ADD_OBJECT") {
        expect(parsedOp.data.object.id).toBe("pergola-draft-1");
        expect(parsedOp.data.object.status).toBe("proposed");
        expect(parsedOp.data.object.floorId).toBe("floor-ground");
        expect(parsedOp.data.object.geometryType).toBe("pergola_frame");
        expect(parsedOp.data.object.measurement.sourceType).toBe("assumed");
        expect(parsedOp.data.object.measurement.verifiedByUser).toBe(false);
      }
    }

    const turn3 = await provider.completeTurn(turn2Input);
    expect(turn3.toolCalls.map((tc) => tc.name)).toEqual([
      "check_collisions",
      "validate_scenario",
    ]);
    expect(turn3.toolCalls[0]?.args.scenarioId).toBe("scen-abc-123");
    expect(turn3.toolCalls[1]?.args.scenarioId).toBe("scen-abc-123");

    const turn4 = await provider.completeTurn(turn2Input);
    expect(turn4.finishReason).toBe("stop");
    expect(turn4.toolCalls).toHaveLength(0);
    expect(turn4.text).toContain("scen-abc-123");
    expect(turn4.text).toContain("Approve or Discard");
  });
});

describe("OpenAICompatibleProvider", () => {
  it("detects loopback vs non-loopback baseUrl for isRemote", () => {
    expect(isLoopbackBaseUrl("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isLoopbackBaseUrl("http://localhost:1234/v1/")).toBe(true);
    expect(isLoopbackBaseUrl("http://[::1]:8000/v1")).toBe(true);

    expect(isLoopbackBaseUrl("https://api.openai.com/v1")).toBe(false);
    expect(isLoopbackBaseUrl("http://192.168.1.50:11434/v1")).toBe(false);
    expect(isLoopbackBaseUrl("http://0.0.0.0:11434/v1")).toBe(false);
    expect(isLoopbackBaseUrl("http://127.0.0.1.evil.example/v1")).toBe(false);

    expect(
      new OpenAICompatibleProvider({
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "llama3.2",
      }).isRemote,
    ).toBe(false);
    expect(
      new OpenAICompatibleProvider({
        baseUrl: "http://localhost:1234/v1",
        model: "local-model",
      }).isRemote,
    ).toBe(false);
    expect(
      new OpenAICompatibleProvider({
        baseUrl: "http://[::1]:8000/v1",
        model: "vllm-model",
      }).isRemote,
    ).toBe(false);
    expect(
      new OpenAICompatibleProvider({
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
      }).isRemote,
    ).toBe(true);
  });

  it("rejects invalid baseUrl and blank model names", () => {
    expect(
      () => new OpenAICompatibleProvider({ baseUrl: "not-a-url", model: "x" }),
    ).toThrow(AssistantProviderError);
    expect(
      () => new OpenAICompatibleProvider({ baseUrl: "file:///tmp/x", model: "x" }),
    ).toThrow(AssistantProviderError);
    expect(
      () =>
        new OpenAICompatibleProvider({
          baseUrl: "http://127.0.0.1:11434/v1",
          model: "   ",
        }),
    ).toThrow(AssistantProviderError);
  });

  it("calls local loopback /chat/completions and parses tool calls", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: null,
              tool_calls: [
                {
                  id: "tc-1",
                  type: "function",
                  function: {
                    name: "create_scenario",
                    arguments: JSON.stringify({ projectId: "proj-1", name: "Draft" }),
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAICompatibleProvider({
      baseUrl: "http://127.0.0.1:11434/v1/",
      model: "llama3.2",
      apiKey: "local-secret-token",
    });

    const result = await provider.completeTurn({
      ...BASE_TURN_INPUT,
      messages: [
        ...BASE_TURN_INPUT.messages,
        {
          role: "tool",
          toolCallId: "prev-1",
          toolName: "get_project_summary",
          content: '{"ok":true}',
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer local-secret-token");

    const sentBody = JSON.parse(String(init?.body)) as {
      model: string;
      messages: Array<Record<string, unknown>>;
      tools: Array<{ type: string; function: { name: string } }>;
    };
    expect(sentBody.model).toBe("llama3.2");
    expect(sentBody.tools[0]?.function.name).toBe("create_scenario");
    expect(sentBody.messages[0]?.role).toBe("system");
    expect(String(sentBody.messages[0]?.content)).toContain("proj-pool-01");
    expect(sentBody.messages[2]?.tool_call_id).toBe("prev-1");

    expect(result).toEqual({
      text: "",
      toolCalls: [
        {
          id: "tc-1",
          name: "create_scenario",
          args: { projectId: "proj-1", name: "Draft" },
        },
      ],
      finishReason: "tool_calls",
    });
  });

  it("throws clean ERR_PROVIDER_HTTP without leaking API keys or response bodies", async () => {
    const secret = "sk-super-secret-do-not-leak";
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(`Unauthorized for key ${secret}`, { status: 401 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAICompatibleProvider({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: secret,
      allowRemoteAi: true,
    });

    try {
      await provider.completeTurn(BASE_TURN_INPUT);
      expect.unreachable("Expected provider to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AssistantProviderError);
      const err = error as AssistantProviderError;
      expect(err.code).toBe("ERR_PROVIDER_HTTP");
      expect(err.statusCode).toBe(401);
      expect(err.message).not.toContain(secret);
    }
  });

  it("throws ERR_PROVIDER_RESPONSE for malformed tool call arguments", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        choices: [
          {
            message: {
              content: "",
              tool_calls: [
                {
                  id: "tc-bad",
                  function: { name: "create_scenario", arguments: "{invalid-json" },
                },
              ],
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAICompatibleProvider({
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.2",
    });

    await expect(provider.completeTurn(BASE_TURN_INPUT)).rejects.toMatchObject({
      code: "ERR_PROVIDER_RESPONSE",
    });
  });

  it("aborts and throws ERR_PROVIDER_TIMEOUT when request exceeds timeoutMs", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAICompatibleProvider({
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.2",
      timeoutMs: 15,
    });

    await expect(provider.completeTurn(BASE_TURN_INPUT)).rejects.toMatchObject({
      code: "ERR_PROVIDER_TIMEOUT",
    });
  });
});

describe("Privacy Gate & CloudProviders", () => {
  it("blocks remote OpenAI-compatible, Gemini, and Anthropic when allowRemoteAi is false without calling fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    const remoteOpenAi = new OpenAICompatibleProvider({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test",
      allowRemoteAi: false,
    });
    const gemini = new GeminiProvider({ apiKey: "gem-test", allowRemoteAi: false });
    const anthropic = new AnthropicProvider({ apiKey: "ant-test", allowRemoteAi: false });

    for (const provider of [remoteOpenAi, gemini, anthropic]) {
      expect(provider.isRemote).toBe(true);
      expect(() =>
        assertProviderAllowed(provider, { allowRemoteAi: false }),
      ).toThrowError(AssistantPrivacyError);

      await expect(provider.completeTurn(BASE_TURN_INPUT)).rejects.toMatchObject({
        name: "AssistantPrivacyError",
        code: "ERR_PRIVACY_BLOCKED",
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows GeminiProvider when allowRemoteAi is true and parses functionCall", async () => {
    const secret = "gemini-secret-key-xyz";
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { text: "Creating a draft first." },
                {
                  functionCall: {
                    name: "create_scenario",
                    args: { projectId: "proj-pool-01", name: "Gemini Draft" },
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new GeminiProvider({
      apiKey: secret,
      model: "gemini-2.5-flash",
      allowRemoteAi: true,
    });

    const result = await provider.completeTurn(BASE_TURN_INPUT);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toContain("/models/gemini-2.5-flash:generateContent");
    expect(String(url)).not.toContain(secret);
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe(secret);

    expect(result).toEqual({
      text: "Creating a draft first.",
      toolCalls: [
        {
          id: "gemini_call_1",
          name: "create_scenario",
          args: { projectId: "proj-pool-01", name: "Gemini Draft" },
        },
      ],
      finishReason: "tool_calls",
    });
  });

  it("allows AnthropicProvider when allowRemoteAi is true and parses tool_use", async () => {
    const secret = "anthropic-secret-key-xyz";
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        content: [
          { type: "text", text: "Preparing scenario draft." },
          {
            type: "tool_use",
            id: "toolu_01",
            name: "create_scenario",
            input: { projectId: "proj-pool-01", name: "Claude Draft" },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new AnthropicProvider({
      apiKey: secret,
      model: "claude-sonnet-4-20250514",
      allowRemoteAi: true,
    });

    const result = await provider.completeTurn({
      ...BASE_TURN_INPUT,
      messages: [
        ...BASE_TURN_INPUT.messages,
        {
          role: "tool",
          toolCallId: "toolu_prev",
          toolName: "get_project_summary",
          content: '{"ok":true}',
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(secret);
    expect(headers["anthropic-version"]).toBe("2023-06-01");

    expect(result).toEqual({
      text: "Preparing scenario draft.",
      toolCalls: [
        {
          id: "toolu_01",
          name: "create_scenario",
          args: { projectId: "proj-pool-01", name: "Claude Draft" },
        },
      ],
      finishReason: "tool_calls",
    });
  });

  it("throws clean ERR_MISSING_API_KEY without calling fetch or leaking env values", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");

    const gemini = new GeminiProvider({ allowRemoteAi: true });
    const anthropic = new AnthropicProvider({ allowRemoteAi: true });

    await expect(gemini.completeTurn(BASE_TURN_INPUT)).rejects.toMatchObject({
      code: "ERR_MISSING_API_KEY",
    });
    await expect(anthropic.completeTurn(BASE_TURN_INPUT)).rejects.toMatchObject({
      code: "ERR_MISSING_API_KEY",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redacts API keys if a network error echoes the secret", async () => {
    const secret = "gemini-leaky-network-secret";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error(`Request failed with token ${secret}`));
    vi.stubGlobal("fetch", fetchMock);

    const gemini = new GeminiProvider({ apiKey: secret, allowRemoteAi: true });
    try {
      await gemini.completeTurn(BASE_TURN_INPUT);
      expect.unreachable("Expected provider to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AssistantProviderError);
      const err = error as AssistantProviderError;
      expect(err.code).toBe("ERR_PROVIDER_HTTP");
      expect(err.message).not.toContain(secret);
      expect(err.message).toContain("[REDACTED]");
    }
  });
});
