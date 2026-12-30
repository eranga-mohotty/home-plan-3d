import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ScenarioSchema,
  ToolCallLogEntrySchema,
  type Project,
  type Scenario,
} from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_TOOL_TURNS, type AssistantChatResponse } from "../application/AssistantService.js";
import {
  FakeAssistantProvider,
  type IAssistantProvider,
  type ProviderTurnInput,
} from "../infrastructure/ai/index.js";
import { buildServer } from "../server.js";

interface ErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

describe("Assistant chat REST API", () => {
  const servers: Array<ReturnType<typeof buildServer>> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    while (servers.length > 0) {
      const server = servers.pop();
      if (server) {
        await server.close();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), "hometwin-p43b-"));
    tempDirs.push(dir);
    return join(dir, "hometwin.sqlite");
  }

  async function createProject(
    server: ReturnType<typeof buildServer>,
    overrides: Partial<Project> = {},
  ): Promise<Project> {
    const res = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: {
        name: "Patio Renovation Home",
        ...overrides,
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json<Project>();
  }

  it("runs a multi-turn default FakeAssistantProvider renovation loop with zero network calls and persists a draft without touching base", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Unexpected network fetch call"),
    );
    const dbPath = createTempDbPath();
    const server1 = buildServer({ dbPath });
    servers.push(server1);

    const project = await createProject(server1);
    const baseBeforeRes = await server1.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios/${project.baseScenarioId}`,
    });
    expect(baseBeforeRes.statusCode).toBe(200);
    const baseBefore = ScenarioSchema.parse(baseBeforeRes.json<unknown>());
    const firstFloorId = baseBefore.snapshot.floors[0]?.id;
    expect(firstFloorId).toBeTruthy();

    const chatRes = await server1.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      payload: {
        message: "Add a shaded patio pergola for outdoor dining.",
      },
    });
    expect(chatRes.statusCode).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();

    const body = chatRes.json<AssistantChatResponse>();
    expect(body.providerName).toBe("fake-assistant");
    expect(body.isRemote).toBe(false);
    expect(body.turnsUsed).toBeLessThanOrEqual(MAX_TOOL_TURNS);
    expect(body.turnsUsed).toBe(5);
    expect(body.createdDraftScenarioId).toBeTruthy();
    expect(body.assumptions.length).toBeGreaterThan(0);
    expect(body.reply).toContain("AI Proposal — Patio Pergola");
    expect(body.reply.toLowerCase()).toContain("approve");

    const parsedLog = body.toolCallLog.map((entry) => ToolCallLogEntrySchema.parse(entry));
    expect(parsedLog.map((entry) => entry.toolName)).toEqual([
      "get_project_summary",
      "create_scenario_draft",
      "apply_scenario_operations",
      "validate_scenario",
    ]);
    for (const entry of parsedLog) {
      expect(entry.result.ok).toBe(true);
    }

    // Repeated call on the same server uses a fresh scripted fake instance.
    const secondRes = await server1.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      payload: {
        message: "Create another pergola option.",
        provider: "fake",
      },
    });
    expect(secondRes.statusCode).toBe(200);
    expect(secondRes.json<AssistantChatResponse>().createdDraftScenarioId).not.toBe(
      body.createdDraftScenarioId,
    );
    await server1.close();
    servers.pop();

    // Reload from SQLite on a fresh server instance to verify persistence.
    const server2 = buildServer({ dbPath });
    servers.push(server2);

    const draftRes = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios/${body.createdDraftScenarioId}`,
    });
    expect(draftRes.statusCode).toBe(200);
    const draft = ScenarioSchema.parse(draftRes.json<unknown>());
    expect(draft.status).toBe("draft");
    expect(draft.baseScenarioId).toBe(baseBefore.id);
    expect(draft.snapshot.objects).toHaveLength(1);
    const pergola = draft.snapshot.objects[0];
    expect(pergola?.geometryType).toBe("pergola_frame");
    expect(pergola?.status).toBe("proposed");
    expect(pergola?.measurement.sourceType).toBe("assumed");
    expect(pergola?.floorId).toBe(firstFloorId);

    const baseAfterRes = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios/${project.baseScenarioId}`,
    });
    expect(baseAfterRes.statusCode).toBe(200);
    const baseAfter = ScenarioSchema.parse(baseAfterRes.json<unknown>());
    expect(baseAfter).toEqual(baseBefore);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks remote providers with 403 ERR_PRIVACY_BLOCKED when allowRemoteAi is false or omitted", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Unexpected network fetch call"),
    );
    vi.stubEnv("OPENAI_BASE_URL", "https://api.example.com/v1");
    vi.stubEnv("GEMINI_API_KEY", "test-secret-do-not-leak");
    vi.stubEnv("ANTHROPIC_API_KEY", "test-secret-do-not-leak");

    const server = buildServer();
    servers.push(server);
    const project = await createProject(server);

    const blockedPayloads = [
      { message: "Plan my deck", provider: "gemini" },
      { message: "Plan my deck", provider: "gemini", allowRemoteAi: false },
      { message: "Plan my deck", provider: "anthropic" },
      { message: "Plan my deck", provider: "anthropic", allowRemoteAi: false },
      { message: "Plan my deck", provider: "openai_compatible" },
      { message: "Plan my deck", provider: "openai_compatible", allowRemoteAi: false },
    ];

    for (const payload of blockedPayloads) {
      const res = await server.inject({
        method: "POST",
        url: `/api/projects/${project.id}/assistant/chat`,
        payload,
      });
      expect(res.statusCode).toBe(403);
      const err = res.json<ErrorResponse>();
      expect(err.error.code).toBe("ERR_PRIVACY_BLOCKED");
      expect(err.error.message).not.toContain("test-secret-do-not-leak");
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enforces privacy gate for injected remote providers and explicit remote provider selection", async () => {
    const completeTurn = vi.fn(async () => ({
      text: "Should never run",
      toolCalls: [],
      finishReason: "stop" as const,
    }));
    const remoteMock: IAssistantProvider = {
      name: "custom-remote",
      isRemote: true,
      completeTurn,
    };
    const server = buildServer({ assistantProvider: remoteMock });
    servers.push(server);
    const project = await createProject(server);

    const blocked = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      payload: { message: "Hello" },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json<ErrorResponse>().error.code).toBe("ERR_PRIVACY_BLOCKED");
    expect(completeTurn).not.toHaveBeenCalled();

    const allowed = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      payload: { message: "Hello", allowRemoteAi: true },
    });
    expect(allowed.statusCode).toBe(200);
    expect(completeTurn).toHaveBeenCalledTimes(1);

    // Explicit remote provider still hits privacy gate even when a fake provider is injected.
    const fakeServer = buildServer({
      assistantProvider: new FakeAssistantProvider({
        turns: [{ text: "local", toolCalls: [], finishReason: "stop" }],
      }),
    });
    servers.push(fakeServer);
    const project2 = await createProject(fakeServer);
    const explicitBlocked = await fakeServer.inject({
      method: "POST",
      url: `/api/projects/${project2.id}/assistant/chat`,
      payload: { message: "Hello", provider: "gemini", allowRemoteAi: false },
    });
    expect(explicitBlocked.statusCode).toBe(403);
    expect(explicitBlocked.json<ErrorResponse>().error.code).toBe("ERR_PRIVACY_BLOCKED");
  });

  it("caps infinite tool-call loops cleanly at MAX_TOOL_TURNS (8)", async () => {
    const loopTurns = Array.from({ length: 20 }, (_, index) => ({
      text: `Turn ${index + 1}`,
      toolCalls: [
        {
          id: `loop-call-${index + 1}`,
          name: "measure_distance",
          args: {
            pointA: { x: 0, y: 0, z: 0 },
            pointB: { x: 3, y: 0, z: 4 },
          },
        },
      ],
      finishReason: "tool_calls" as const,
    }));
    const infiniteProvider = new FakeAssistantProvider({
      name: "looping-fake",
      turns: loopTurns,
    });
    const server = buildServer({ assistantProvider: infiniteProvider });
    servers.push(server);
    const project = await createProject(server);

    const res = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      payload: { message: "Measure forever." },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<AssistantChatResponse>();
    expect(body.turnsUsed).toBe(MAX_TOOL_TURNS);
    expect(infiniteProvider.callCount).toBe(MAX_TOOL_TURNS);
    expect(body.toolCallLog).toHaveLength(MAX_TOOL_TURNS);
    expect(body.createdDraftScenarioId).toBeNull();
    expect(body.reply).toContain(`(${MAX_TOOL_TURNS})`);
  });

  it("redacts exact location coordinates from contextJson and forwards conversation history", async () => {
    let capturedInput: ProviderTurnInput | undefined;
    const spyProvider = new FakeAssistantProvider({
      name: "spy-fake",
      turns: [
        (input) => {
          capturedInput = input;
          return {
            text: "Context received.",
            toolCalls: [],
            finishReason: "stop",
          };
        },
      ],
    });
    const server = buildServer({ assistantProvider: spyProvider });
    servers.push(server);
    const project = await createProject(server, {
      location: {
        latitude: -33.8688,
        longitude: 151.2093,
        ianaTimezone: "Australia/Sydney",
        label: "Exact Street Address",
      },
    });

    const res = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      payload: {
        message: "Summarize orientation.",
        history: [
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello!" },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(capturedInput).toBeDefined();
    expect(capturedInput?.messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello!" },
      { role: "user", content: "Summarize orientation." },
    ]);
    expect(capturedInput?.contextJson).not.toContain("-33.8688");
    expect(capturedInput?.contextJson).not.toContain("151.2093");
    expect(capturedInput?.contextJson).not.toContain("Exact Street Address");
    expect(capturedInput?.contextJson).toContain("Australia/Sydney");
  });

  it("returns 400 ERR_MISSING_API_KEY when remote AI is allowed without a configured key", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const server = buildServer();
    servers.push(server);
    const project = await createProject(server);

    const res = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      payload: {
        message: "Check layout.",
        provider: "gemini",
        allowRemoteAi: true,
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorResponse>().error.code).toBe("ERR_MISSING_API_KEY");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns 404 for missing projects and 400 for invalid or blank payloads", async () => {
    const server = buildServer();
    servers.push(server);
    const project = await createProject(server);

    const missingRes = await server.inject({
      method: "POST",
      url: "/api/projects/does-not-exist/assistant/chat",
      payload: { message: "Hello" },
    });
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.json<ErrorResponse>().error.code).toBe("ERR_NOT_FOUND");

    const badPayloads: unknown[] = [
      null,
      [],
      {},
      { message: "" },
      { message: "   " },
      { message: "Hi", extraField: true },
      { message: "Hi", allowRemoteAi: "yes" },
      { message: "Hi", provider: "unknown_llm" },
      { message: "Hi", history: "not-an-array" },
      { message: "Hi", history: [{ role: "invalid", content: "x" }] },
      { message: "Hi", history: [{ role: "user", content: 123 }] },
      { message: "Hi", history: [{ role: "user", content: "ok", extra: 1 }] },
    ];

    for (const payload of badPayloads) {
      const res = await server.inject({
        method: "POST",
        url: `/api/projects/${project.id}/assistant/chat`,
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");
    }

    const malformedJson = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/assistant/chat`,
      headers: { "content-type": "application/json" },
      payload: "{bad json",
    });
    expect(malformedJson.statusCode).toBe(400);
    expect(malformedJson.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");

    const scenariosRes = await server.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios`,
    });
    expect(scenariosRes.statusCode).toBe(200);
    const scenarios = scenariosRes.json<Scenario[]>();
    expect(scenarios).toHaveLength(1);
    expect(scenarios[0]?.status).toBe("base");
  });
});
