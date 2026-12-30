import { randomUUID } from "node:crypto";
import type {
  AssistantMessage,
  ToolCallLogEntry,
  ToolResult,
} from "@hometwin/shared-schemas";
import type { Kysely } from "kysely";
import {
  AnthropicProvider,
  AssistantPrivacyError,
  AssistantProviderError,
  FAKE_ASSISTANT_DEFAULT_NAME,
  FakeAssistantProvider,
  GeminiProvider,
  OpenAICompatibleProvider,
  assertProviderAllowed,
  isPlainRecord,
  type FakeTurnEntry,
  type IAssistantProvider,
  type ProviderTurnInput,
} from "../infrastructure/ai/index.js";
import {
  ProjectRepository,
  ScenarioRepository,
  type HomeTwinDatabase,
} from "../infrastructure/db/index.js";
import { serializeProjectContext } from "./ContextSerializer.js";
import { ToolDispatcher } from "./ToolDispatcher.js";

export const MAX_TOOL_TURNS = 8;

const DEFAULT_OPENAI_BASE_URL = "http://127.0.0.1:11434/v1";
const DEFAULT_OPENAI_MODEL = "llama3.1";
const DEFAULT_SCENARIO_NAME = "AI Proposal — Patio Pergola";
const DEFAULT_PERGOLA_NAME = "Proposed Patio Pergola";
const DEFAULT_PERGOLA_ASSUMPTIONS = [
  "Pergola footprint assumed at 3.6 m x 3.0 m x 2.6 m (height above floor); verify dimensions on site.",
  "Placement at (2.5 m, 0 m, 2.0 m) with a 1.0 m front walking clearance envelope is assumed pending review.",
] as const;

export const SYSTEM_PROMPT = [
  "You are HomeTwin, a careful residential renovation and outdoor-project planning assistant.",
  "Rules you MUST follow:",
  "1. Ground every dimension, area, collision, sun angle, and cut list in tool outputs. NEVER guess math.",
  "2. Call `get_project_summary` first if you do not yet have the active property context.",
  "3. Before modifying anything, call `create_scenario_draft` and then `apply_scenario_operations` on that draft. Never claim a draft is committed; tell the user they can inspect the diff and click Approve or Discard.",
  "4. If critical data (like coordinates, True North, or room dimensions) is missing, ask a brief clarifying question OR clearly list any temporary assumptions (`sourceType: \"assumed\"`).",
  "5. Always call `check_collisions` and `validate_scenario` after placing or moving objects.",
  "6. Flag structural changes, foundations, electrical/plumbing/gas work, drainage, and pool safety barriers for licensed professional review.",
  "7. Never claim that sun azimuth/elevation alone proves a screen will have zero glare.",
  "8. Never invent retail material prices.",
].join("\n");

export type AssistantProviderChoice =
  | "fake"
  | "openai_compatible"
  | "gemini"
  | "anthropic";

export type AssistantServiceErrorCode =
  | "ERR_NOT_FOUND"
  | "ERR_PRIVACY_BLOCKED"
  | "ERR_MISSING_API_KEY"
  | "ERR_INVALID_CONFIG"
  | "ERR_PROVIDER_HTTP"
  | "ERR_PROVIDER_RESPONSE"
  | "ERR_PROVIDER_TIMEOUT"
  | "ERR_FAKE_EXHAUSTED";

export class AssistantServiceError extends Error {
  readonly code: AssistantServiceErrorCode;
  readonly statusCode: number;

  constructor(code: AssistantServiceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "AssistantServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface AssistantChatRequest {
  projectId: string;
  message: string;
  history?: ReadonlyArray<{
    role: AssistantMessage["role"];
    content: string;
  }>;
  allowRemoteAi?: boolean;
  provider?: AssistantProviderChoice;
}

export interface AssistantChatResponse {
  reply: string;
  toolCallLog: ToolCallLogEntry[];
  createdDraftScenarioId: string | null;
  assumptions: string[];
  turnsUsed: number;
  providerName: string;
  isRemote: boolean;
}

function mapProviderError(error: AssistantProviderError): AssistantServiceError {
  switch (error.code) {
    case "ERR_MISSING_API_KEY":
    case "ERR_INVALID_CONFIG":
      return new AssistantServiceError(error.code, 400, error.message);
    case "ERR_PROVIDER_TIMEOUT":
      return new AssistantServiceError(error.code, 504, error.message);
    case "ERR_PROVIDER_HTTP":
    case "ERR_PROVIDER_RESPONSE":
      return new AssistantServiceError(error.code, 502, error.message);
    case "ERR_FAKE_EXHAUSTED":
      return new AssistantServiceError(error.code, 500, error.message);
  }
}

function readLatestToolResult(
  input: ProviderTurnInput,
  toolName: string,
): ToolResult | null {
  for (let i = input.messages.length - 1; i >= 0; i -= 1) {
    const msg = input.messages[i];
    if (!msg || msg.role !== "tool" || msg.toolName !== toolName) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(msg.content);
      if (isPlainRecord(parsed) && typeof parsed.ok === "boolean") {
        return parsed as unknown as ToolResult;
      }
    } catch {
      continue;
    }
  }
  return null;
}

function extractScenarioId(data: unknown): string | null {
  if (
    isPlainRecord(data) &&
    typeof data.scenarioId === "string" &&
    data.scenarioId.trim().length > 0
  ) {
    return data.scenarioId;
  }
  return null;
}

function extractFirstFloorId(
  summaryResult: ToolResult | null,
  contextJson: string,
): string | null {
  const fromSummary =
    summaryResult?.ok && isPlainRecord(summaryResult.data)
      ? summaryResult.data.floors
      : undefined;
  if (Array.isArray(fromSummary) && isPlainRecord(fromSummary[0])) {
    const id = fromSummary[0].id;
    if (typeof id === "string" && id.trim().length > 0) return id;
  }
  try {
    const parsed: unknown = JSON.parse(contextJson);
    if (isPlainRecord(parsed) && Array.isArray(parsed.floors)) {
      const first = parsed.floors[0];
      if (isPlainRecord(first) && typeof first.id === "string" && first.id.trim().length > 0) {
        return first.id;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function formatValidationSummary(
  scenarioId: string,
  validationResult: ToolResult | null,
): string {
  const lines: string[] = [
    `Draft "${DEFAULT_SCENARIO_NAME}" (${scenarioId}) is ready for your review; the base scenario was left untouched.`,
    `Added "${DEFAULT_PERGOLA_NAME}" (3.6 m x 3.0 m x 2.6 m, status: "proposed", sourceType: "assumed") with a 1.0 m front walking clearance envelope.`,
  ];

  if (validationResult?.ok && isPlainRecord(validationResult.data)) {
    const data = validationResult.data;
    const collisionCount = typeof data.collisionCount === "number" ? data.collisionCount : 0;
    const solidCount = typeof data.solidCollisionCount === "number" ? data.solidCollisionCount : 0;
    const clearanceCount =
      typeof data.clearanceViolationCount === "number" ? data.clearanceViolationCount : 0;
    const valid = data.valid === true;
    lines.push(
      `Validation status: ${valid ? "valid" : "attention needed"} — ${collisionCount} collision/clearance issue(s) (${solidCount} solid overlap(s), ${clearanceCount} clearance violation(s)).`,
    );
    const warnings = Array.isArray(data.structuralWarnings)
      ? data.structuralWarnings.filter((item): item is string => typeof item === "string")
      : [];
    if (warnings.length > 0) {
      lines.push(`Warnings: ${warnings.join(" ")}`);
    }
  } else {
    lines.push("Scenario validation could not confirm results; inspect the tool log for details.");
  }

  lines.push(
    `Assumptions: ${DEFAULT_PERGOLA_ASSUMPTIONS.join(" ")}`,
    "Please inspect the scenario diff and 3D overlay, then click Approve or Discard. Have structural framing, footings/foundations, electrical, and drainage reviewed by a licensed professional.",
  );
  return lines.join(" ");
}

function createRenovationFakeTurns(): FakeTurnEntry[] {
  return [
    () => ({
      text: "Reviewing the project summary before creating a draft proposal.",
      toolCalls: [{ id: "fake-call-1", name: "get_project_summary", args: {} }],
      finishReason: "tool_calls",
    }),
    (input) => {
      const summary = readLatestToolResult(input, "get_project_summary");
      if (summary && !summary.ok) {
        return {
          text: "Unable to read the project summary, so no draft scenario was created.",
          toolCalls: [],
          finishReason: "stop",
        };
      }
      return {
        text: "Creating an isolated draft scenario so the base scenario stays untouched.",
        toolCalls: [
          {
            id: "fake-call-2",
            name: "create_scenario_draft",
            args: {
              name: DEFAULT_SCENARIO_NAME,
              description: "Deterministic draft proposal adding a patio pergola for review.",
              assumptions: [...DEFAULT_PERGOLA_ASSUMPTIONS],
            },
          },
        ],
        finishReason: "tool_calls",
      };
    },
    (input) => {
      const draftResult = readLatestToolResult(input, "create_scenario_draft");
      const scenarioId = draftResult?.ok ? extractScenarioId(draftResult.data) : null;
      if (!scenarioId) {
        return {
          text: "Draft scenario creation did not return a scenarioId, so no object was added.",
          toolCalls: [],
          finishReason: "stop",
        };
      }
      const floorId = extractFirstFloorId(
        readLatestToolResult(input, "get_project_summary"),
        input.contextJson,
      );
      if (!floorId) {
        return {
          text: `Created draft "${DEFAULT_SCENARIO_NAME}" (${scenarioId}), but the project has no floors to place a pergola on.`,
          toolCalls: [],
          finishReason: "stop",
        };
      }
      return {
        text: `Adding "${DEFAULT_PERGOLA_NAME}" inside draft scenario "${scenarioId}".`,
        toolCalls: [
          {
            id: "fake-call-3",
            name: "apply_scenario_operations",
            args: {
              scenarioId,
              operations: [
                {
                  type: "ADD_OBJECT",
                  object: {
                    id: `pergola-${randomUUID().slice(0, 8)}`,
                    floorId,
                    parentAreaId: null,
                    name: DEFAULT_PERGOLA_NAME,
                    category: "pergola",
                    geometryType: "pergola_frame",
                    position: { x: 2.5, y: 0, z: 2.0 },
                    rotationDeg: 0,
                    dimensions: { width: 3.6, height: 2.6, depth: 3.0 },
                    castsShadow: true,
                    material: "timber_cedar",
                    colorHex: "#A67B5B",
                    status: "proposed",
                    clearance: {
                      frontMeters: 1.0,
                      backMeters: 0.2,
                      leftMeters: 0.2,
                      rightMeters: 0.2,
                      topMeters: 0.2,
                      reason: "Maintain 1.0 m clear walking path from the house.",
                    },
                    measurement: {
                      sourceType: "assumed",
                      notes: "Assumed pergola dimensions (3.6 m x 3.0 m x 2.6 m) for draft review; verify on site.",
                      verifiedByUser: false,
                      updatedAt: new Date().toISOString(),
                    },
                  },
                },
              ],
            },
          },
        ],
        finishReason: "tool_calls",
      };
    },
    (input) => {
      const draftResult = readLatestToolResult(input, "create_scenario_draft");
      const scenarioId = draftResult?.ok ? extractScenarioId(draftResult.data) : null;
      const applyResult = readLatestToolResult(input, "apply_scenario_operations");
      if (!scenarioId || !applyResult?.ok) {
        return {
          text: "Failed to apply the proposed pergola operation to the draft scenario.",
          toolCalls: [],
          finishReason: "stop",
        };
      }
      return {
        text: "Validating geometry, collisions, clearances, and provenance on the draft scenario.",
        toolCalls: [{ id: "fake-call-4", name: "validate_scenario", args: { scenarioId } }],
        finishReason: "tool_calls",
      };
    },
    (input) => {
      const draftResult = readLatestToolResult(input, "create_scenario_draft");
      const scenarioId = (draftResult?.ok ? extractScenarioId(draftResult.data) : null) ?? "unknown";
      const validationResult = readLatestToolResult(input, "validate_scenario");
      return {
        text: formatValidationSummary(scenarioId, validationResult),
        toolCalls: [],
        finishReason: "stop",
      };
    },
  ];
}

function collectStrings(value: unknown, target: Set<string>): void {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) {
      target.add(item.trim());
    }
  }
}

function collectAssumptions(
  toolName: string,
  args: Record<string, unknown>,
  result: ToolResult,
  target: Set<string>,
): void {
  if (!result.ok) return;
  if (toolName === "create_scenario_draft") {
    collectStrings(args.assumptions, target);
    if (isPlainRecord(result.data)) collectStrings(result.data.assumptions, target);
    return;
  }
  if (toolName === "apply_scenario_operations" && Array.isArray(args.operations)) {
    for (const op of args.operations) {
      if (!isPlainRecord(op) || op.type !== "ADD_OBJECT" || !isPlainRecord(op.object)) continue;
      const measurement = isPlainRecord(op.object.measurement) ? op.object.measurement : null;
      if (measurement?.sourceType !== "assumed") continue;
      if (typeof measurement.notes === "string" && measurement.notes.trim().length > 0) {
        target.add(measurement.notes.trim());
      } else {
        const name = typeof op.object.name === "string" ? op.object.name : "Added object";
        target.add(`${name} uses assumed (unverified) dimensions/placement.`);
      }
    }
    return;
  }
  if (toolName === "estimate_material_quantity" && isPlainRecord(result.data)) {
    collectStrings(result.data.assumptions, target);
    return;
  }
  if (toolName === "validate_scenario" && isPlainRecord(result.data)) {
    const unverified = result.data.unverifiedMeasurements;
    if (Array.isArray(unverified) && unverified.length > 0) {
      target.add(
        `${unverified.length} measurement(s) in the draft remain unverified (assumed, inferred, or unknown).`,
      );
    }
  }
}

export interface AssistantServiceOptions {
  assistantProvider?: IAssistantProvider;
}

/**
 * Multi-turn AI assistant orchestrator backed by deterministic `ToolDispatcher` tools
 * and enforced local-first privacy gating.
 */
export class AssistantService {
  private readonly projectRepo: ProjectRepository;
  private readonly scenarioRepo: ScenarioRepository;
  private readonly toolDispatcher: ToolDispatcher;
  private readonly injectedProvider: IAssistantProvider | undefined;

  constructor(db: Kysely<HomeTwinDatabase>, options: AssistantServiceOptions = {}) {
    this.projectRepo = new ProjectRepository(db);
    this.scenarioRepo = new ScenarioRepository(db);
    this.toolDispatcher = new ToolDispatcher(db);
    this.injectedProvider = options.assistantProvider;
  }

  private resolveProvider(
    requested: AssistantProviderChoice | undefined,
    allowRemoteAi: boolean,
  ): IAssistantProvider {
    try {
      if (requested === "openai_compatible") {
        const baseUrl = process.env.OPENAI_BASE_URL?.trim() || DEFAULT_OPENAI_BASE_URL;
        const model = process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
        const apiKey = process.env.OPENAI_API_KEY?.trim() || undefined;
        return new OpenAICompatibleProvider({
          baseUrl,
          model,
          ...(apiKey !== undefined ? { apiKey } : {}),
          allowRemoteAi,
        });
      }
      if (requested === "gemini") {
        const model = process.env.GEMINI_MODEL?.trim() || undefined;
        return new GeminiProvider({
          ...(model !== undefined ? { model } : {}),
          allowRemoteAi,
        });
      }
      if (requested === "anthropic") {
        const model = process.env.ANTHROPIC_MODEL?.trim() || undefined;
        return new AnthropicProvider({
          ...(model !== undefined ? { model } : {}),
          allowRemoteAi,
        });
      }
    } catch (error) {
      if (error instanceof AssistantProviderError) {
        throw mapProviderError(error);
      }
      throw error;
    }

    if (this.injectedProvider) {
      return this.injectedProvider;
    }
    return new FakeAssistantProvider({
      name: FAKE_ASSISTANT_DEFAULT_NAME,
      turns: createRenovationFakeTurns(),
    });
  }

  async chat(request: AssistantChatRequest): Promise<AssistantChatResponse> {
    const project = await this.projectRepo.findById(request.projectId);
    if (!project) {
      throw new AssistantServiceError(
        "ERR_NOT_FOUND",
        404,
        `Project "${request.projectId}" not found`,
      );
    }
    const scenario = await this.scenarioRepo.findById(project.id, project.activeScenarioId);
    if (!scenario) {
      throw new AssistantServiceError(
        "ERR_NOT_FOUND",
        404,
        `Active scenario "${project.activeScenarioId}" not found`,
      );
    }

    const allowRemoteAi = request.allowRemoteAi === true;
    const provider = this.resolveProvider(request.provider, allowRemoteAi);
    try {
      assertProviderAllowed(provider, { allowRemoteAi });
    } catch (error) {
      if (error instanceof AssistantPrivacyError) {
        throw new AssistantServiceError(error.code, 403, error.message);
      }
      throw error;
    }

    const contextJson = JSON.stringify(
      serializeProjectContext({
        project,
        scenario,
        includeExactLocation: false,
      }),
    );
    const tools = this.toolDispatcher.getToolDefinitions();
    const messages: AssistantMessage[] = [
      ...(request.history ?? []).map((entry) => ({
        role: entry.role,
        content: entry.content,
      })),
      { role: "user", content: request.message },
    ];

    const toolCallLog: ToolCallLogEntry[] = [];
    const assumptions = new Set<string>();
    let createdDraftScenarioId: string | null = null;
    let reply = "";
    let turnsUsed = 0;
    let finished = false;

    while (turnsUsed < MAX_TOOL_TURNS) {
      turnsUsed += 1;
      let turnOutput;
      try {
        turnOutput = await provider.completeTurn({
          systemPrompt: SYSTEM_PROMPT,
          messages: [...messages],
          tools,
          contextJson,
        });
      } catch (error) {
        if (error instanceof AssistantPrivacyError) {
          throw new AssistantServiceError(error.code, 403, error.message);
        }
        if (error instanceof AssistantProviderError) {
          throw mapProviderError(error);
        }
        throw error;
      }

      if (turnOutput.text.trim().length > 0) {
        reply = turnOutput.text;
      }
      if (turnOutput.finishReason === "stop" || turnOutput.toolCalls.length === 0) {
        finished = true;
        break;
      }

      messages.push({
        role: "assistant",
        content:
          turnOutput.text.trim().length > 0
            ? turnOutput.text
            : `Requested ${turnOutput.toolCalls.length} tool call(s).`,
      });

      for (const call of turnOutput.toolCalls) {
        const result = await this.toolDispatcher.dispatch(call.name, call.args, {
          projectId: project.id,
          allowRemoteAi,
        });
        toolCallLog.push({
          id: call.id,
          toolName: call.name,
          arguments: call.args,
          result,
          timestamp: new Date().toISOString(),
        });

        if (result.ok && call.name === "create_scenario_draft") {
          const draftId = extractScenarioId(result.data);
          if (draftId) {
            createdDraftScenarioId = draftId;
          }
        }
        collectAssumptions(call.name, call.args, result, assumptions);

        messages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify(result),
        });
      }
    }

    if (!finished) {
      const capNotice = `Stopped after reaching the maximum tool-turn limit (${MAX_TOOL_TURNS}).`;
      reply = reply.trim().length > 0 ? `${reply} ${capNotice}` : capNotice;
    }

    return {
      reply,
      toolCallLog,
      createdDraftScenarioId,
      assumptions: [...assumptions],
      turnsUsed,
      providerName: provider.name,
      isRemote: provider.isRemote,
    };
  }
}
