import {
  GeometryError,
  buildWallSegments,
  calculateSunPosition,
  checkObjectCollisions,
  checkObjectInShadow,
  computeFloorNetArea,
  estimateMaterialQuantity,
  measureDistance,
  optimizeBoardCutList,
  polygonArea,
  polygonPerimeter,
  wallLength,
  type MaterialRoundingRule,
  type MaterialTargetType,
} from "@hometwin/geometry-core";
import {
  GeoLocationSchema,
  ModelSnapshotSchema,
  NonEmptyStringSchema,
  Point3DSchema,
  ScenarioOperationSchema,
  type MeasurementMetadata,
  type ModelSnapshot,
  type Project,
  type RoomArea,
  type Scenario,
  type ScenarioOperation,
  type SceneObject,
  type ToolDefinition,
  type ToolError,
  type ToolErrorCode,
  type ToolResult,
  type Wall,
} from "@hometwin/shared-schemas";
import type { Kysely } from "kysely";
import {
  ProjectRepository,
  ScenarioRepository,
  type HomeTwinDatabase,
} from "../infrastructure/db/index.js";
import { serializeProjectContext } from "./ContextSerializer.js";
import { ScenarioService, ScenarioServiceError } from "./ScenarioService.js";

const GLARE_DISCLAIMER =
  "Sun position is geometric only and does not constitute an optical screen glare or daylight certification.";

const TOOL_ERROR_CODES = new Set<string>([
  "ERR_VALIDATION",
  "ERR_NOT_FOUND",
  "ERR_SCENARIO_READONLY",
  "ERR_MISSING_CALIBRATION",
  "ERR_MISSING_LOCATION",
  "ERR_INVALID_GEOMETRY",
  "ERR_COLLISION",
  "ERR_CUT_EXCEEDS_STOCK",
]);

const UNVERIFIED_SOURCES = new Set<MeasurementMetadata["sourceType"]>([
  "assumed",
  "inferred",
  "unknown",
]);

const MATERIAL_TARGET_MAP: Record<string, MaterialTargetType> = {
  room_floor: "floor_area",
  floor_area: "floor_area",
  wall_surface: "wall_area",
  wall_area: "wall_area",
  linear_perimeter: "perimeter_linear",
  perimeter_linear: "perimeter_linear",
};

const ROUNDING_RULES = new Set<MaterialRoundingRule>(["ceil", "nearest", "none"]);

const POINT3D_SCHEMA = {
  type: "object",
  properties: {
    x: { type: "number" },
    y: { type: "number" },
    z: { type: "number" },
  },
  required: ["x", "y", "z"],
  additionalProperties: false,
};

const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "get_project_summary",
    description:
      "Return a concise, privacy-safe summary of the active project and scenario including room areas, provenance counts, and missing critical fields.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
        includeExactLocation: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_floor_geometry",
    description:
      "Return floors, rooms with computed areas/perimeters, walls with lengths/opening metrics, and full scene objects for a scenario.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
        floorId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "measure_distance",
    description:
      "Compute Euclidean, horizontal (XZ), and vertical (Y) distance in meters between two 3D points.",
    parameters: {
      type: "object",
      properties: { pointA: POINT3D_SCHEMA, pointB: POINT3D_SCHEMA },
      required: ["pointA", "pointB"],
      additionalProperties: false,
    },
  },
  {
    name: "check_collisions",
    description:
      "Check solid OBB overlaps and optional clearance-envelope violations among scene objects and walls per floor.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
        objectIds: { type: "array", items: { type: "string" } },
        includeClearanceEnvelopes: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_scenario_draft",
    description:
      "Clone the base or active approved scenario into a new mutable draft scenario without altering the base scenario.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        baseScenarioId: { type: "string" },
        assumptions: { type: "array", items: { type: "string" } },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "apply_scenario_operations",
    description:
      "Atomically apply typed scenario operations to a draft scenario. Strictly rejects base, approved, or archived scenarios.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
        operations: {
          type: "array",
          items: { type: "object" },
          description: "Array of ScenarioOperation payloads.",
        },
      },
      required: ["scenarioId", "operations"],
      additionalProperties: false,
    },
  },
  {
    name: "get_scenario_diff",
    description:
      "Compute added objects, removed objects, and modified entities between a scenario and its baseline.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "validate_scenario",
    description:
      "Validate schema invariants, wall/opening segmentation, object collisions/clearances, missing location/calibration, and unverified measurements.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "calculate_sun_position",
    description:
      "Calculate solar azimuth, elevation, daylight flag, and Y-up sun vector. Falls back to project location and returns ERR_MISSING_LOCATION if unset.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        localDateTime: {
          type: "string",
          description: 'Local timestamp formatted as "YYYY-MM-DDTHH:mm" or "YYYY-MM-DDTHH:mm:ss".',
        },
        latitude: { type: "number" },
        longitude: { type: "number" },
        ianaTimezone: { type: "string" },
        northAngleDegrees: { type: "number" },
      },
      required: ["localDateTime"],
      additionalProperties: false,
    },
  },
  {
    name: "calculate_shadow_preview",
    description:
      "Compute sun vector from project location and test geometric shading against shadow-casting walls/objects for a target object.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
        localDateTime: { type: "string" },
        targetObjectId: { type: "string" },
      },
      required: ["localDateTime"],
      additionalProperties: false,
    },
  },
  {
    name: "estimate_material_quantity",
    description:
      "Deterministically estimate floor area, net wall area (openings subtracted), or room perimeter with waste and optional coverage/pack rounding.",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        scenarioId: { type: "string" },
        targetType: {
          type: "string",
          enum: [
            "room_floor",
            "floor_area",
            "wall_surface",
            "wall_area",
            "linear_perimeter",
            "perimeter_linear",
          ],
        },
        targetIds: { type: "array", items: { type: "string" } },
        wastePercent: { type: "number" },
        unitCoverage: { type: "number" },
        coveragePerUnit: { type: "number" },
        packSize: { type: "number" },
        roundingRule: { type: "string", enum: ["ceil", "nearest", "none"] },
      },
      required: ["targetType", "targetIds", "wastePercent"],
      additionalProperties: false,
    },
  },
  {
    name: "optimise_board_cut_list",
    description:
      "Run deterministic Best-Fit Decreasing 1D cutting-stock optimization. endTrimMeters is trimmed from each end of every stock board.",
    parameters: {
      type: "object",
      properties: {
        requiredLengthsMeters: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              lengthMeters: { type: "number" },
              quantity: { type: "integer" },
            },
            required: ["label", "lengthMeters", "quantity"],
            additionalProperties: false,
          },
        },
        stockLengthsMeters: { type: "array", items: { type: "number" } },
        kerfMeters: { type: "number" },
        endTrimMeters: { type: "number" },
      },
      required: ["requiredLengthsMeters", "stockLengthsMeters"],
      additionalProperties: false,
    },
  },
];

export interface ToolDispatchContext {
  readonly projectId: string;
  readonly allowRemoteAi?: boolean;
}

class ToolInputError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "ToolInputError";
  }
}

interface ParsedSchema<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly { path: readonly (string | number)[]; message: string }[] } };
}

interface HandlerOutput {
  data: unknown;
  units?: Record<string, string>;
  warnings?: string[];
}

function asRecord(value: unknown, label = "arguments"): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ToolInputError("ERR_VALIDATION", `${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function checkAllowedKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      throw new ToolInputError("ERR_VALIDATION", `Unexpected argument "${key}"`, key);
    }
  }
}

function parseSchema<T>(schema: ParsedSchema<T>, value: unknown, field: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const subPath = issue?.path.join(".");
    const fullField = subPath ? `${field}.${subPath}` : field;
    throw new ToolInputError("ERR_VALIDATION", issue?.message ?? `Invalid ${field}`, fullField);
  }
  return parsed.data;
}

function readString(record: Record<string, unknown>, key: string, required: true): string;
function readString(record: Record<string, unknown>, key: string, required: false): string | undefined;
function readString(record: Record<string, unknown>, key: string, required: boolean): string | undefined {
  const raw = record[key];
  if (raw === undefined) {
    if (required) throw new ToolInputError("ERR_VALIDATION", `"${key}" is required`, key);
    return undefined;
  }
  return parseSchema(NonEmptyStringSchema, raw, key);
}

function readNumber(record: Record<string, unknown>, key: string, required: true): number;
function readNumber(record: Record<string, unknown>, key: string, required: false): number | undefined;
function readNumber(record: Record<string, unknown>, key: string, required: boolean): number | undefined {
  const raw = record[key];
  if (raw === undefined) {
    if (required) throw new ToolInputError("ERR_VALIDATION", `"${key}" is required`, key);
    return undefined;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new ToolInputError("ERR_VALIDATION", `"${key}" must be a finite number`, key);
  }
  return raw;
}

function readOptionalBool(record: Record<string, unknown>, key: string): boolean | undefined {
  const raw = record[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== "boolean") {
    throw new ToolInputError("ERR_VALIDATION", `"${key}" must be a boolean`, key);
  }
  return raw;
}

function readStringArray(record: Record<string, unknown>, key: string, nonEmpty = false): string[] | undefined {
  const raw = record[key];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new ToolInputError("ERR_VALIDATION", `"${key}" must be an array of strings`, key);
  }
  if (nonEmpty && raw.length === 0) {
    throw new ToolInputError("ERR_VALIDATION", `"${key}" must not be empty`, key);
  }
  return raw.map((item, idx) => {
    if (typeof item !== "string") {
      throw new ToolInputError("ERR_VALIDATION", `"${key}[${idx}]" must be a string`, `${key}.${idx}`);
    }
    if (nonEmpty && item.trim().length === 0) {
      throw new ToolInputError("ERR_VALIDATION", `"${key}[${idx}]" must not be blank`, `${key}.${idx}`);
    }
    return item;
  });
}

function toToolError(error: unknown): ToolError {
  if (error instanceof ToolInputError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.field !== undefined ? { field: error.field } : {}),
    };
  }
  if (error instanceof ScenarioServiceError) {
    const first = Array.isArray(error.details) ? (error.details[0] as { path?: unknown } | undefined) : undefined;
    const field = typeof first?.path === "string" && first.path.length > 0 ? first.path : undefined;
    return { code: error.code, message: error.message, ...(field !== undefined ? { field } : {}) };
  }
  if (error instanceof GeometryError) {
    const code = TOOL_ERROR_CODES.has(error.code) ? (error.code as ToolErrorCode) : "ERR_INVALID_GEOMETRY";
    return {
      code,
      message: error.message,
      ...(error.field !== undefined ? { field: error.field } : {}),
    };
  }
  return { code: "ERR_VALIDATION", message: "Tool execution failed unexpectedly" };
}

function collectCollisions(
  snapshot: ModelSnapshot,
  includeClearance: boolean,
  filterIds?: ReadonlySet<string>,
): {
  collisions: Array<{
    entityAId: string;
    entityBId: string;
    kind: "solid_overlap" | "clearance_violation";
    penetrationMeters: number;
    detail: string;
  }>;
  solidCollisionCount: number;
  clearanceViolationCount: number;
} {
  const collisions: Array<{
    entityAId: string;
    entityBId: string;
    kind: "solid_overlap" | "clearance_violation";
    penetrationMeters: number;
    detail: string;
  }> = [];
  let solidCollisionCount = 0;
  let clearanceViolationCount = 0;

  for (const floor of snapshot.floors) {
    const objects = snapshot.objects.filter((o) => o.floorId === floor.id);
    const walls = snapshot.walls.filter((w) => w.floorId === floor.id);
    const result = checkObjectCollisions(objects, walls, floor.elevation);
    for (const hit of result.solidCollisions) {
      if (filterIds && !filterIds.has(hit.entityAId) && !filterIds.has(hit.entityBId)) continue;
      solidCollisionCount += 1;
      collisions.push({
        entityAId: hit.entityAId,
        entityBId: hit.entityBId,
        kind: hit.kind,
        penetrationMeters: hit.penetrationMeters,
        detail: hit.detail,
      });
    }
    if (!includeClearance) continue;
    for (const hit of result.clearanceViolations) {
      if (filterIds && !filterIds.has(hit.entityAId) && !filterIds.has(hit.entityBId)) continue;
      clearanceViolationCount += 1;
      collisions.push({
        entityAId: hit.entityAId,
        entityBId: hit.entityBId,
        kind: hit.kind,
        penetrationMeters: hit.penetrationMeters,
        detail: hit.detail,
      });
    }
  }
  return { collisions, solidCollisionCount, clearanceViolationCount };
}

function collectUnverifiedMeasurements(
  snapshot: ModelSnapshot,
): Array<{ entityId: string; name: string; sourceType: MeasurementMetadata["sourceType"] }> {
  const entries: Array<{ entityId: string; name: string; sourceType: MeasurementMetadata["sourceType"] }> = [];
  const visit = (entityId: string, name: string, m: MeasurementMetadata): void => {
    if (UNVERIFIED_SOURCES.has(m.sourceType)) entries.push({ entityId, name, sourceType: m.sourceType });
  };
  for (const room of snapshot.rooms) visit(room.id, room.name, room.measurement);
  for (const wall of snapshot.walls) {
    visit(wall.id, wall.id, wall.measurement);
    for (const opening of wall.openings) visit(opening.id, opening.id, opening.measurement);
  }
  for (const obj of snapshot.objects) visit(obj.id, obj.name, obj.measurement);
  return entries;
}

function parseMaterialTargetType(raw: unknown): MaterialTargetType {
  if (typeof raw !== "string") {
    throw new ToolInputError("ERR_VALIDATION", '"targetType" must be a string', "targetType");
  }
  const mapped = MATERIAL_TARGET_MAP[raw];
  if (!mapped) {
    throw new ToolInputError("ERR_VALIDATION", `Unsupported targetType "${raw}"`, "targetType");
  }
  return mapped;
}

function parseCutRequirements(
  raw: unknown,
): Array<{ label: string; lengthMeters: number; quantity: number }> {
  if (!Array.isArray(raw)) {
    throw new ToolInputError("ERR_VALIDATION", '"requiredLengthsMeters" must be an array', "requiredLengthsMeters");
  }
  return raw.map((item, idx) => {
    const rec = asRecord(item, `requiredLengthsMeters[${idx}]`);
    checkAllowedKeys(rec, ["label", "lengthMeters", "quantity"]);
    const label = readString(rec, "label", true);
    const lengthMeters = readNumber(rec, "lengthMeters", true);
    const quantity = readNumber(rec, "quantity", true);
    if (lengthMeters <= 0) {
      throw new ToolInputError("ERR_VALIDATION", "lengthMeters must be positive", `requiredLengthsMeters.${idx}.lengthMeters`);
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new ToolInputError("ERR_VALIDATION", "quantity must be an integer >= 1", `requiredLengthsMeters.${idx}.quantity`);
    }
    return { label, lengthMeters, quantity };
  });
}

function pickEntitiesByIds<T extends { id: string }>(
  items: readonly T[],
  ids: readonly string[],
  label: string,
): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return ids.map((id) => {
    const found = byId.get(id);
    if (!found) throw new ToolInputError("ERR_NOT_FOUND", `${label} "${id}" not found`, "targetIds");
    return found;
  });
}

type ToolHandler = (args: Record<string, unknown>, context: ToolDispatchContext) => Promise<HandlerOutput>;

/**
 * Schema-validated dispatcher exposing deterministic HomeTwin planning, solar,
 * material, and cut-list tools to AI assistant providers.
 */
export class ToolDispatcher {
  private readonly scenarioService: ScenarioService;
  private readonly projectRepo: ProjectRepository;
  private readonly scenarioRepo: ScenarioRepository;
  private readonly handlers: ReadonlyMap<string, ToolHandler>;

  constructor(db: Kysely<HomeTwinDatabase>) {
    this.scenarioService = new ScenarioService(db);
    this.projectRepo = new ProjectRepository(db);
    this.scenarioRepo = new ScenarioRepository(db);
    this.handlers = new Map<string, ToolHandler>([
      ["get_project_summary", (args, ctx) => this.handleProjectSummary(args, ctx)],
      ["get_floor_geometry", (args, ctx) => this.handleFloorGeometry(args, ctx)],
      ["measure_distance", (args) => this.handleMeasureDistance(args)],
      ["check_collisions", (args, ctx) => this.handleCheckCollisions(args, ctx)],
      ["create_scenario_draft", (args, ctx) => this.handleCreateDraft(args, ctx)],
      ["apply_scenario_operations", (args, ctx) => this.handleApplyOperations(args, ctx)],
      ["get_scenario_diff", (args, ctx) => this.handleGetDiff(args, ctx)],
      ["validate_scenario", (args, ctx) => this.handleValidateScenario(args, ctx)],
      ["calculate_sun_position", (args, ctx) => this.handleSunPosition(args, ctx)],
      ["calculate_shadow_preview", (args, ctx) => this.handleShadowPreview(args, ctx)],
      ["estimate_material_quantity", (args, ctx) => this.handleEstimateMaterial(args, ctx)],
      ["optimise_board_cut_list", (args) => this.handleCutList(args)],
    ]);
  }

  getToolDefinitions(): ToolDefinition[] {
    return structuredClone([...TOOL_DEFINITIONS]);
  }

  async dispatch(toolName: string, rawArgs: unknown, context: ToolDispatchContext): Promise<ToolResult> {
    const safeToolName = typeof toolName === "string" && toolName.trim().length > 0 ? toolName : "unknown";
    try {
      if (!context || typeof context.projectId !== "string" || context.projectId.trim().length === 0) {
        throw new ToolInputError("ERR_VALIDATION", "context.projectId must be a non-empty string", "projectId");
      }
      const handler = this.handlers.get(safeToolName);
      if (!handler) {
        throw new ToolInputError("ERR_VALIDATION", `Unknown tool "${safeToolName}"`, "toolName");
      }
      const args = asRecord(rawArgs);
      const argProjectId = readString(args, "projectId", false);
      if (argProjectId !== undefined && argProjectId !== context.projectId) {
        throw new ToolInputError("ERR_VALIDATION", "projectId does not match active dispatch context", "projectId");
      }
      const out = await handler(args, context);
      return {
        ok: true,
        toolName: safeToolName,
        data: out.data,
        ...(out.units !== undefined ? { units: out.units } : {}),
        warnings: out.warnings ?? [],
        errors: [],
      };
    } catch (error) {
      return { ok: false, toolName: safeToolName, warnings: [], errors: [toToolError(error)] };
    }
  }

  private async loadProject(projectId: string): Promise<Project> {
    const project = await this.projectRepo.findById(projectId);
    if (!project) throw new ToolInputError("ERR_NOT_FOUND", `Project "${projectId}" not found`, "projectId");
    return project;
  }

  private async loadProjectAndScenario(
    projectId: string,
    scenarioId?: string,
  ): Promise<{ project: Project; scenario: Scenario }> {
    const project = await this.loadProject(projectId);
    const targetId = scenarioId ?? project.activeScenarioId;
    const scenario = await this.scenarioRepo.findById(project.id, targetId);
    if (!scenario) throw new ToolInputError("ERR_NOT_FOUND", `Scenario "${targetId}" not found`, "scenarioId");
    return { project, scenario };
  }

  private async handleProjectSummary(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "scenarioId", "includeExactLocation"]);
    const { project, scenario } = await this.loadProjectAndScenario(ctx.projectId, readString(args, "scenarioId", false));
    const includeExactLocation = readOptionalBool(args, "includeExactLocation") ?? false;
    const summary = serializeProjectContext({ project, scenario, includeExactLocation });
    const warnings: string[] = [];
    if (summary.missingCriticalFields.includes("location")) {
      warnings.push("Project location is unset; sun and shadow calculations require coordinates and IANA timezone.");
    }
    if (summary.missingCriticalFields.includes("floor_plan_calibration")) {
      warnings.push("One or more floor plans are uncalibrated; scale-dependent dimensions should be verified.");
    }
    return { data: summary, units: { distance: "m", area: "m2", angle: "deg" }, warnings };
  }

  private async handleFloorGeometry(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "scenarioId", "floorId"]);
    const { scenario } = await this.loadProjectAndScenario(ctx.projectId, readString(args, "scenarioId", false));
    const floorId = readString(args, "floorId", false);
    const { snapshot } = scenario;
    if (floorId !== undefined && !snapshot.floors.some((f) => f.id === floorId)) {
      throw new ToolInputError("ERR_NOT_FOUND", `Floor "${floorId}" not found`, "floorId");
    }
    const floors = floorId ? snapshot.floors.filter((f) => f.id === floorId) : snapshot.floors;
    const rooms = floorId ? snapshot.rooms.filter((r) => r.floorId === floorId) : snapshot.rooms;
    const walls = floorId ? snapshot.walls.filter((w) => w.floorId === floorId) : snapshot.walls;
    const objects = floorId ? snapshot.objects.filter((o) => o.floorId === floorId) : snapshot.objects;
    return {
      data: {
        scenarioId: scenario.id,
        floors: floors.map((f) => ({ ...f, netAreaSqMeters: computeFloorNetArea(rooms.filter((r) => r.floorId === f.id)) })),
        rooms: rooms.map((r) => ({
          ...r,
          areaSqMeters: polygonArea(r.boundary),
          perimeterMeters: polygonPerimeter(r.boundary),
        })),
        walls: walls.map((w) => {
          const seg = buildWallSegments(w);
          return {
            ...w,
            lengthMeters: wallLength(w.startPoint, w.endPoint),
            grossAreaSqM: seg.grossAreaSqM,
            openingAreaSqM: seg.openingAreaSqM,
            netAreaSqM: seg.netAreaSqM,
          };
        }),
        objects,
      },
      units: { distance: "m", area: "m2", angle: "deg" },
    };
  }

  private async handleMeasureDistance(args: Record<string, unknown>): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "pointA", "pointB"]);
    const pointA = parseSchema(Point3DSchema, args.pointA, "pointA");
    const pointB = parseSchema(Point3DSchema, args.pointB, "pointB");
    return {
      data: {
        euclideanMeters: measureDistance(pointA, pointB),
        horizontalMeters: measureDistance({ x: pointA.x, z: pointA.z }, { x: pointB.x, z: pointB.z }),
        verticalMeters: Math.abs(pointB.y - pointA.y),
      },
      units: { distance: "m" },
    };
  }

  private async handleCheckCollisions(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "scenarioId", "objectIds", "includeClearanceEnvelopes"]);
    const { scenario } = await this.loadProjectAndScenario(ctx.projectId, readString(args, "scenarioId", false));
    const objectIds = readStringArray(args, "objectIds", false);
    let filterIds: Set<string> | undefined;
    if (objectIds !== undefined) {
      const knownIds = new Set(scenario.snapshot.objects.map((o) => o.id));
      for (const id of objectIds) {
        if (!knownIds.has(id)) throw new ToolInputError("ERR_NOT_FOUND", `Object "${id}" not found`, "objectIds");
      }
      filterIds = new Set(objectIds);
    }
    const includeClearance = readOptionalBool(args, "includeClearanceEnvelopes") ?? true;
    const summary = collectCollisions(scenario.snapshot, includeClearance, filterIds);
    const warnings =
      summary.collisions.length > 0
        ? [`Detected ${summary.solidCollisionCount} solid overlap(s) and ${summary.clearanceViolationCount} clearance violation(s).`]
        : [];
    return {
      data: { hasCollisions: summary.collisions.length > 0, ...summary },
      units: { distance: "m" },
      warnings,
    };
  }

  private async handleCreateDraft(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "name", "description", "baseScenarioId", "assumptions"]);
    const name = readString(args, "name", true);
    const descriptionRaw = args.description;
    if (descriptionRaw !== undefined && typeof descriptionRaw !== "string") {
      throw new ToolInputError("ERR_VALIDATION", '"description" must be a string', "description");
    }
    const baseScenarioId = readString(args, "baseScenarioId", false);
    const assumptions = readStringArray(args, "assumptions", false);
    const draft = await this.scenarioService.createDraft({
      projectId: ctx.projectId,
      name,
      ...(descriptionRaw !== undefined ? { description: descriptionRaw } : {}),
      ...(baseScenarioId !== undefined ? { baseScenarioId } : {}),
      ...(assumptions !== undefined ? { assumptions } : {}),
    });
    return {
      data: {
        scenarioId: draft.id,
        name: draft.name,
        status: draft.status,
        baseScenarioId: draft.baseScenarioId,
        assumptions: draft.assumptions,
      },
    };
  }

  private async handleApplyOperations(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "scenarioId", "operations"]);
    const scenarioId = readString(args, "scenarioId", true);
    if (!Array.isArray(args.operations)) {
      throw new ToolInputError("ERR_VALIDATION", '"operations" must be an array', "operations");
    }
    const operations: ScenarioOperation[] = args.operations.map((op, idx) =>
      parseSchema(ScenarioOperationSchema, op, `operations.${idx}`),
    );
    const updated = await this.scenarioService.applyOperationsBatch(ctx.projectId, scenarioId, operations);
    return {
      data: {
        scenarioId: updated.id,
        status: updated.status,
        appliedCount: operations.length,
        totalOperationCount: updated.operations.length,
        snapshotCounts: {
          floors: updated.snapshot.floors.length,
          rooms: updated.snapshot.rooms.length,
          walls: updated.snapshot.walls.length,
          objects: updated.snapshot.objects.length,
        },
      },
      units: { distance: "m", area: "m2", angle: "deg" },
    };
  }

  private async handleGetDiff(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "scenarioId"]);
    const explicitId = readString(args, "scenarioId", false);
    const targetId = explicitId ?? (await this.loadProject(ctx.projectId)).activeScenarioId;
    const diff = await this.scenarioService.getDiff(ctx.projectId, targetId);
    return { data: diff, units: { distance: "m", angle: "deg" } };
  }

  private async handleValidateScenario(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "scenarioId"]);
    const { project, scenario } = await this.loadProjectAndScenario(ctx.projectId, readString(args, "scenarioId", false));
    const { snapshot } = scenario;
    const parsed = ModelSnapshotSchema.safeParse(snapshot);
    const structuralWarnings: string[] = [];
    const wallErrors: Array<{ wallId: string; code: string; message: string }> = [];
    if (!parsed.success) {
      for (const issue of parsed.error.issues) structuralWarnings.push(`Schema: ${issue.path.join(".")} — ${issue.message}`);
    }
    for (const wall of snapshot.walls) {
      try {
        buildWallSegments(wall);
      } catch (err) {
        const mapped = toToolError(err);
        wallErrors.push({ wallId: wall.id, code: mapped.code, message: mapped.message });
        structuralWarnings.push(`Wall ${wall.id}: ${mapped.message}`);
      }
    }
    const collisionSummary = collectCollisions(snapshot, true);
    const missingCriticalFields: string[] = [];
    if (project.location === null) {
      missingCriticalFields.push("location");
      structuralWarnings.push("Project location is unset; sun and shadow previews are unavailable.");
    }
    if (snapshot.floorPlans.some((p) => p.calibration === null)) {
      missingCriticalFields.push("floor_plan_calibration");
      structuralWarnings.push("One or more floor plans are uncalibrated; scale-dependent measurements need calibration.");
    }
    const unverifiedMeasurements = collectUnverifiedMeasurements(snapshot);
    if (unverifiedMeasurements.length > 0) {
      structuralWarnings.push(`${unverifiedMeasurements.length} measurement(s) are assumed, inferred, or unknown.`);
    }
    const collisionCount = collisionSummary.collisions.length;
    const valid = parsed.success && wallErrors.length === 0 && collisionCount === 0;
    return {
      data: {
        valid,
        schemaValid: parsed.success,
        collisionCount,
        solidCollisionCount: collisionSummary.solidCollisionCount,
        clearanceViolationCount: collisionSummary.clearanceViolationCount,
        wallErrors,
        structuralWarnings,
        missingCriticalFields,
        unverifiedMeasurements,
      },
      units: { distance: "m", area: "m2" },
      warnings: structuralWarnings,
    };
  }

  private async handleSunPosition(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "localDateTime", "latitude", "longitude", "ianaTimezone", "northAngleDegrees"]);
    const project = await this.loadProject(ctx.projectId);
    const localDateTime = readString(args, "localDateTime", true);
    const latArg = readNumber(args, "latitude", false);
    const lonArg = readNumber(args, "longitude", false);
    const tzArg = readString(args, "ianaTimezone", false);
    const hasExplicitLocation = latArg !== undefined || lonArg !== undefined || tzArg !== undefined;
    const candidateLocation = hasExplicitLocation
      ? {
          latitude: latArg ?? project.location?.latitude,
          longitude: lonArg ?? project.location?.longitude,
          ianaTimezone: tzArg ?? project.location?.ianaTimezone,
        }
      : project.location;
    if (
      !candidateLocation ||
      candidateLocation.latitude === undefined ||
      candidateLocation.longitude === undefined ||
      candidateLocation.ianaTimezone === undefined
    ) {
      throw new ToolInputError(
        "ERR_MISSING_LOCATION",
        "Project location (latitude, longitude, ianaTimezone) is not configured.",
        "location",
      );
    }
    const location = parseSchema(GeoLocationSchema, candidateLocation, "location");
    const northAngleDegrees = readNumber(args, "northAngleDegrees", false) ?? project.northAngleDegrees;
    const sun = calculateSunPosition({ location, localDateTime, northAngleDegrees });
    return {
      data: {
        azimuthDeg: sun.azimuthDeg,
        elevationDeg: sun.elevationDeg,
        isDaylight: sun.isDaylight,
        sunVector3D: sun.sunVector3D,
        utcTimestamp: sun.utcIso,
      },
      units: { azimuth: "deg", elevation: "deg" },
      warnings: [GLARE_DISCLAIMER],
    };
  }

  private async handleShadowPreview(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "scenarioId", "localDateTime", "targetObjectId"]);
    const { project, scenario } = await this.loadProjectAndScenario(ctx.projectId, readString(args, "scenarioId", false));
    if (project.location === null) {
      throw new ToolInputError(
        "ERR_MISSING_LOCATION",
        "Project location (latitude, longitude, ianaTimezone) is required for shadow preview.",
        "location",
      );
    }
    const localDateTime = readString(args, "localDateTime", true);
    const targetObjectId = readString(args, "targetObjectId", false);
    const sun = calculateSunPosition({
      location: project.location,
      localDateTime,
      northAngleDegrees: project.northAngleDegrees,
    });
    let isShaded = false;
    let targetShadedBy: string[] = [];
    if (targetObjectId !== undefined) {
      const target = scenario.snapshot.objects.find((o) => o.id === targetObjectId);
      if (!target) throw new ToolInputError("ERR_NOT_FOUND", `Target object "${targetObjectId}" not found`, "targetObjectId");
      const floorElevation = scenario.snapshot.floors.find((f) => f.id === target.floorId)?.elevation ?? 0;
      const occluders: Array<SceneObject | Wall> = [
        ...scenario.snapshot.walls.filter((w) => w.floorId === target.floorId),
        ...scenario.snapshot.objects.filter((o) => o.floorId === target.floorId),
      ];
      const shadow = checkObjectInShadow(sun.sunVector3D, target, occluders, floorElevation);
      isShaded = shadow.isShaded;
      targetShadedBy = shadow.shadedByIds;
    }
    const warnings = [GLARE_DISCLAIMER];
    if (!sun.isDaylight) warnings.push("Sun is below the horizon at this timestamp; geometric shading is not applicable.");
    return {
      data: {
        localDateTime,
        ianaTimezone: project.location.ianaTimezone,
        azimuthDeg: sun.azimuthDeg,
        elevationDeg: sun.elevationDeg,
        isDaylight: sun.isDaylight,
        sunVector3D: sun.sunVector3D,
        utcTimestamp: sun.utcIso,
        ...(targetObjectId !== undefined ? { targetObjectId } : {}),
        isShaded,
        targetShadedBy,
      },
      units: { azimuth: "deg", elevation: "deg" },
      warnings,
    };
  }

  private async handleEstimateMaterial(args: Record<string, unknown>, ctx: ToolDispatchContext): Promise<HandlerOutput> {
    checkAllowedKeys(args, [
      "projectId",
      "scenarioId",
      "targetType",
      "targetIds",
      "wastePercent",
      "unitCoverage",
      "coveragePerUnit",
      "packSize",
      "roundingRule",
    ]);
    const { scenario } = await this.loadProjectAndScenario(ctx.projectId, readString(args, "scenarioId", false));
    const targetType = parseMaterialTargetType(args.targetType);
    const targetIds = readStringArray(args, "targetIds", true);
    if (!targetIds) throw new ToolInputError("ERR_VALIDATION", '"targetIds" is required', "targetIds");
    const wastePercent = readNumber(args, "wastePercent", true);
    const unitCoverage = readNumber(args, "unitCoverage", false);
    const coverageArg = readNumber(args, "coveragePerUnit", false);
    if (unitCoverage !== undefined && coverageArg !== undefined && unitCoverage !== coverageArg) {
      throw new ToolInputError("ERR_VALIDATION", "unitCoverage and coveragePerUnit must match when both are provided", "unitCoverage");
    }
    const coveragePerUnit = unitCoverage ?? coverageArg;
    const packSize = readNumber(args, "packSize", false);
    const roundingRaw = readString(args, "roundingRule", false);
    if (roundingRaw !== undefined && !ROUNDING_RULES.has(roundingRaw as MaterialRoundingRule)) {
      throw new ToolInputError("ERR_VALIDATION", `Invalid roundingRule "${roundingRaw}"`, "roundingRule");
    }
    const roundingRule = roundingRaw as MaterialRoundingRule | undefined;
    const baseOpts = {
      wastePercent,
      ...(coveragePerUnit !== undefined ? { coveragePerUnit } : {}),
      ...(packSize !== undefined ? { packSize } : {}),
      ...(roundingRule !== undefined ? { roundingRule } : {}),
    };
    const result =
      targetType === "wall_area"
        ? estimateMaterialQuantity({
            ...baseOpts,
            targetType,
            walls: pickEntitiesByIds<Wall>(scenario.snapshot.walls, targetIds, "Wall"),
          })
        : estimateMaterialQuantity({
            ...baseOpts,
            targetType,
            rooms: pickEntitiesByIds<RoomArea>(scenario.snapshot.rooms, targetIds, "Room"),
          });
    return {
      data: {
        netQuantity: result.baseQuantity,
        wasteQuantity: result.wasteQuantity,
        totalWithWaste: result.adjustedQuantity,
        unit: result.unit,
        ...(result.unitsRequired !== undefined ? { packagesRequired: result.unitsRequired } : {}),
        formulaBreakdown: result.formulaBreakdown,
        assumptions: result.assumptions,
      },
      units: { quantity: result.unit, wastePercent: "%" },
      warnings: [...result.assumptions],
    };
  }

  private async handleCutList(args: Record<string, unknown>): Promise<HandlerOutput> {
    checkAllowedKeys(args, ["projectId", "requiredLengthsMeters", "stockLengthsMeters", "kerfMeters", "endTrimMeters"]);
    const cuts = parseCutRequirements(args.requiredLengthsMeters);
    const stockRaw = args.stockLengthsMeters;
    if (!Array.isArray(stockRaw) || stockRaw.length === 0) {
      throw new ToolInputError("ERR_VALIDATION", '"stockLengthsMeters" must be a non-empty array', "stockLengthsMeters");
    }
    const stockLengthsMeters = stockRaw.map((item, idx) => {
      if (typeof item !== "number" || !Number.isFinite(item) || item <= 0) {
        throw new ToolInputError("ERR_VALIDATION", "Stock length must be a positive finite number", `stockLengthsMeters.${idx}`);
      }
      return item;
    });
    const kerfMeters = readNumber(args, "kerfMeters", false) ?? 0;
    const endTrimMeters = readNumber(args, "endTrimMeters", false) ?? 0;
    const result = optimizeBoardCutList({ stockLengthsMeters, cuts, kerfMeters, endTrimMeters });
    const totalWasteMeters = result.totalKerfMeters + result.totalEndTrimMeters + result.totalOffcutMeters;
    return {
      data: {
        algorithm: result.algorithm,
        boards: result.boards.map((board) => ({
          boardIndex: board.boardIndex,
          stockLengthMeters: board.stockLengthMeters,
          usableLengthMeters: board.usableLengthMeters,
          cuts: board.cuts.map((c) => ({
            label: c.label,
            lengthMeters: c.lengthMeters,
            startOffsetMeters: c.startOffsetMeters,
          })),
          usedMeters: board.usedLengthMeters,
          kerfLossMeters: board.kerfLossMeters,
          endTrimMeters: board.endTrimMeters,
          offcutMeters: board.offcutMeters,
        })),
        summary: {
          totalBoards: result.totalBoards,
          totalStockMeters: result.totalStockMeters,
          totalUsedMeters: result.totalUsedMeters,
          totalKerfMeters: result.totalKerfMeters,
          totalEndTrimMeters: result.totalEndTrimMeters,
          totalWasteMeters,
          wastePercent: result.wastePercent,
        },
      },
      units: { length: "m", wastePercent: "%" },
    };
  }
}
