import {
  AssistantProviderError,
  isPlainRecord,
  type IAssistantProvider,
  type ProviderTurnInput,
  type ProviderTurnOutput,
} from "./IAssistantProvider.js";

export type FakeTurnEntry =
  | ProviderTurnOutput
  | ((input: ProviderTurnInput) => ProviderTurnOutput | Promise<ProviderTurnOutput>);

export interface FakeAssistantProviderOptions {
  name?: string;
  turns: readonly FakeTurnEntry[];
}

export interface DefaultRenovationScriptOptions {
  projectId?: string;
  scenarioId?: string;
  floorId?: string;
  parentAreaId?: string | null;
  scenarioName?: string;
  objectName?: string;
  timestamp?: string;
}

export const FAKE_ASSISTANT_DEFAULT_NAME = "fake-assistant";
export const FAKE_DEFAULT_TIMESTAMP = "2026-01-01T00:00:00.000Z";

function cloneTurnOutput(output: ProviderTurnOutput): ProviderTurnOutput {
  return structuredClone(output);
}

/**
 * Deterministic scripted assistant provider for CI and Playwright E2E testing.
 * Performs zero network calls.
 */
export class FakeAssistantProvider implements IAssistantProvider {
  readonly name: string;
  readonly isRemote = false;

  private readonly turns: FakeTurnEntry[];
  private cursor = 0;
  readonly recordedInputs: ProviderTurnInput[] = [];

  constructor(options: FakeAssistantProviderOptions) {
    this.name = options.name ?? FAKE_ASSISTANT_DEFAULT_NAME;
    this.turns = options.turns.map((entry) =>
      typeof entry === "function" ? entry : cloneTurnOutput(entry),
    );
  }

  get callCount(): number {
    return this.cursor;
  }

  get remainingTurns(): number {
    return Math.max(0, this.turns.length - this.cursor);
  }

  enqueue(...entries: FakeTurnEntry[]): void {
    for (const entry of entries) {
      this.turns.push(typeof entry === "function" ? entry : cloneTurnOutput(entry));
    }
  }

  reset(): void {
    this.cursor = 0;
    this.recordedInputs.length = 0;
  }

  async completeTurn(input: ProviderTurnInput): Promise<ProviderTurnOutput> {
    this.recordedInputs.push(structuredClone(input));
    const entry = this.turns[this.cursor];
    if (entry === undefined) {
      throw new AssistantProviderError(
        "ERR_FAKE_EXHAUSTED",
        `${this.name} turn queue exhausted after ${this.turns.length} turn(s).`,
      );
    }
    this.cursor += 1;

    if (typeof entry === "function") {
      return cloneTurnOutput(await entry(input));
    }
    return cloneTurnOutput(entry);
  }
}

function readContextIds(contextJson: string): {
  projectId?: string;
  floorId?: string;
} {
  try {
    const parsed: unknown = JSON.parse(contextJson);
    if (!isPlainRecord(parsed)) {
      return {};
    }
    const project = isPlainRecord(parsed.project) ? parsed.project : undefined;
    const projectId =
      typeof parsed.projectId === "string"
        ? parsed.projectId
        : typeof project?.id === "string"
          ? project.id
          : undefined;
    const floors = Array.isArray(parsed.floors) ? parsed.floors : undefined;
    const firstFloor = floors && isPlainRecord(floors[0]) ? floors[0] : undefined;
    const floorId = typeof firstFloor?.id === "string" ? firstFloor.id : undefined;
    return { projectId, floorId };
  } catch {
    return {};
  }
}

function readScenarioIdFromToolMessages(
  input: ProviderTurnInput,
  fallback: string,
): string {
  for (let i = input.messages.length - 1; i >= 0; i -= 1) {
    const msg = input.messages[i];
    if (!msg || msg.role !== "tool" || msg.toolName !== "create_scenario_draft") {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(msg.content);
      if (!isPlainRecord(parsed)) {
        continue;
      }
      if (typeof parsed.scenarioId === "string" && parsed.scenarioId.length > 0) {
        return parsed.scenarioId;
      }
      if (
        isPlainRecord(parsed.data) &&
        typeof parsed.data.scenarioId === "string" &&
        parsed.data.scenarioId.length > 0
      ) {
        return parsed.data.scenarioId;
      }
    } catch {
      continue;
    }
  }
  return fallback;
}

/**
 * Deterministic 4-turn renovation script factory for E2E #5:
 * 1. Create a draft scenario
 * 2. Add a proposed pergola_frame object (marked sourceType: "assumed")
 * 3. Check collisions and validate the draft scenario
 * 4. Summarize the proposal and ask the user to inspect diff and Approve or Discard
 */
export function createDefaultRenovationScript(
  options: DefaultRenovationScriptOptions = {},
): FakeTurnEntry[] {
  const defaultScenarioId = options.scenarioId ?? "scenario-draft-1";
  const scenarioName = options.scenarioName ?? "Patio Pergola Draft";
  const objectName = options.objectName ?? "Proposed Timber Pergola";
  const timestamp = options.timestamp ?? FAKE_DEFAULT_TIMESTAMP;

  const resolveProjectId = (input: ProviderTurnInput): string =>
    options.projectId ?? readContextIds(input.contextJson).projectId ?? "proj-pool-01";

  const resolveFloorId = (input: ProviderTurnInput): string =>
    options.floorId ?? readContextIds(input.contextJson).floorId ?? "floor-0";

  return [
    (input) => ({
      text: "I will create a draft scenario first so the committed base model stays untouched.",
      toolCalls: [
        {
          id: "fake-call-1",
          name: "create_scenario_draft",
          args: {
            projectId: resolveProjectId(input),
            name: scenarioName,
            description: "Deterministic draft scenario adding a patio pergola.",
            assumptions: [
              "Pergola footprint assumed at 3.6 m x 3.0 m x 2.6 m.",
              "Clear walking path of 1.0 m reserved along the front edge.",
            ],
          },
        },
      ],
      finishReason: "tool_calls",
    }),
    (input) => {
      const scenarioId = readScenarioIdFromToolMessages(input, defaultScenarioId);
      return {
        text: `Adding "${objectName}" inside draft scenario "${scenarioId}".`,
        toolCalls: [
          {
            id: "fake-call-2",
            name: "apply_scenario_operations",
            args: {
              projectId: resolveProjectId(input),
              scenarioId,
              operations: [
                {
                  type: "ADD_OBJECT",
                  object: {
                    id: "pergola-draft-1",
                    floorId: resolveFloorId(input),
                    parentAreaId: options.parentAreaId ?? null,
                    name: objectName,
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
                      notes: "Assumed pergola dimensions for draft review; verify on site.",
                      verifiedByUser: false,
                      updatedAt: timestamp,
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
      const projectId = resolveProjectId(input);
      const scenarioId = readScenarioIdFromToolMessages(input, defaultScenarioId);
      return {
        text: "Checking collisions and validating the draft scenario before summarizing.",
        toolCalls: [
          {
            id: "fake-call-3",
            name: "check_collisions",
            args: {
              projectId,
              scenarioId,
              includeClearanceEnvelopes: true,
            },
          },
          {
            id: "fake-call-4",
            name: "validate_scenario",
            args: {
              projectId,
              scenarioId,
            },
          },
        ],
        finishReason: "tool_calls",
      };
    },
    (input) => {
      const scenarioId = readScenarioIdFromToolMessages(input, defaultScenarioId);
      return {
        text: [
          `Draft proposal "${scenarioName}" (${scenarioId}) is ready for your review; nothing has been committed to the base scenario.`,
          `Added "${objectName}" (3.6 m x 3.0 m x 2.6 m, sourceType: "assumed") with a 1.0 m front walking clearance envelope.`,
          "Collision and scenario validation tools were run. Please review any reported warnings, inspect the scenario diff and 3D overlay, and click Approve or Discard.",
          "Flag structural framing, footings/foundations, electrical, and drainage details for licensed professional review.",
        ].join(" "),
        toolCalls: [],
        finishReason: "stop",
      };
    },
  ];
}

export function createDefaultRenovationProvider(
  options: DefaultRenovationScriptOptions = {},
): FakeAssistantProvider {
  return new FakeAssistantProvider({
    name: FAKE_ASSISTANT_DEFAULT_NAME,
    turns: createDefaultRenovationScript(options),
  });
}
