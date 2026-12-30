import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ProjectExportEnvelopeSchema,
  ToolDefinitionSchema,
  ToolResultSchema,
  type FloorPlanReference,
  type Project,
  type ProjectExportEnvelope,
  type Scenario,
  type SceneObject,
  type ToolResult,
} from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it } from "vitest";
import {
  ProjectRepository,
  ScenarioRepository,
  initDatabase,
  type DatabaseConnection,
} from "../infrastructure/db/index.js";
import { ScenarioService } from "./ScenarioService.js";
import { ToolDispatcher } from "./ToolDispatcher.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLES_DIR = resolve(__dirname, "../../../../samples");
const BASE_TIME = "2026-12-01T00:00:00.000Z";
const GLARE_DISCLAIMER =
  "Sun position is geometric only and does not constitute an optical screen glare or daylight certification.";

const EXPECTED_TOOLS = [
  "apply_scenario_operations",
  "calculate_shadow_preview",
  "calculate_sun_position",
  "check_collisions",
  "create_scenario_draft",
  "estimate_material_quantity",
  "get_floor_geometry",
  "get_project_summary",
  "get_scenario_diff",
  "measure_distance",
  "optimise_board_cut_list",
  "validate_scenario",
];

function loadSample(fileName: string): ProjectExportEnvelope {
  const raw = readFileSync(join(SAMPLES_DIR, fileName), "utf8");
  return ProjectExportEnvelopeSchema.parse(JSON.parse(raw) as unknown);
}

async function seedSample(
  conn: DatabaseConnection,
  fileName: string,
  projectId: string,
): Promise<{ project: Project; base: Scenario }> {
  const sample = loadSample(fileName);
  const baseSample = sample.scenarios.find((s) => s.id === sample.project.baseScenarioId);
  if (!baseSample) throw new Error(`Missing base scenario in ${fileName}`);
  const baseId = `${projectId}-base`;
  const project: Project = {
    ...sample.project,
    id: projectId,
    baseScenarioId: baseId,
    activeScenarioId: baseId,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
  const base: Scenario = {
    ...baseSample,
    id: baseId,
    projectId,
    baseScenarioId: null,
    status: "base",
    operations: [],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
  await new ProjectRepository(conn.db).create(project);
  await new ScenarioRepository(conn.db).create(base);
  return { project, base };
}

function makeObject(overrides: Partial<SceneObject> & Pick<SceneObject, "id" | "floorId" | "name" | "position" | "dimensions">): SceneObject {
  return {
    parentAreaId: null,
    category: "furniture",
    geometryType: "box",
    rotationDeg: 0,
    castsShadow: true,
    status: "proposed",
    measurement: {
      sourceType: "assumed",
      verifiedByUser: false,
      updatedAt: BASE_TIME,
    },
    ...overrides,
  };
}

function assertValidResult(result: ToolResult): ToolResult {
  return ToolResultSchema.parse(result);
}

describe("ToolDispatcher", () => {
  const connections: DatabaseConnection[] = [];

  async function setup() {
    const conn = await initDatabase(":memory:");
    connections.push(conn);
    return { conn, dispatcher: new ToolDispatcher(conn.db), scenarioService: new ScenarioService(conn.db) };
  }

  afterEach(async () => {
    while (connections.length > 0) {
      const conn = connections.pop();
      if (conn) await conn.close();
    }
  });

  it("exposes validated cloned definitions for all 12 tools", async () => {
    const { dispatcher } = await setup();
    const defs = dispatcher.getToolDefinitions();
    expect(defs).toHaveLength(12);
    expect(defs.map((d) => d.name).sort()).toEqual(EXPECTED_TOOLS);
    for (const def of defs) ToolDefinitionSchema.parse(def);

    const first = defs[0];
    if (!first) throw new Error("Expected tool definition");
    first.name = "mutated";
    expect(dispatcher.getToolDefinitions()[0]?.name).not.toBe("mutated");
  });

  it("returns project summaries with location redaction default and floor geometry metrics", async () => {
    const { conn, dispatcher } = await setup();
    const pool = await seedSample(conn, "pool-patio.hometwin.json", "proj-pool");
    const rect = await seedSample(conn, "rect-room.hometwin.json", "proj-rect");

    const redacted = assertValidResult(await dispatcher.dispatch("get_project_summary", {}, { projectId: pool.project.id }));
    expect(redacted.ok).toBe(true);
    const redactedData = redacted.data as {
      project: { location: { hasLocation: boolean; latitude?: number; timezone?: string } };
      rooms: Array<{ id: string; areaSqMeters: number }>;
    };
    expect(redactedData.project.location.hasLocation).toBe(true);
    expect(redactedData.project.location.timezone).toBe("Asia/Colombo");
    expect(redactedData.project.location.latitude).toBeUndefined();
    expect(redactedData.rooms.find((r) => r.id === "area-patio")?.areaSqMeters).toBeCloseTo(24, 6);
    expect(redactedData.rooms.find((r) => r.id === "area-pool-deck")?.areaSqMeters).toBeCloseTo(35, 6);

    const withCoords = assertValidResult(
      await dispatcher.dispatch("get_project_summary", { includeExactLocation: true }, { projectId: pool.project.id }),
    );
    expect((withCoords.data as { project: { location: { latitude?: number } } }).project.location.latitude).toBeCloseTo(6.848, 3);

    const rectSummary = assertValidResult(await dispatcher.dispatch("get_project_summary", {}, { projectId: rect.project.id }));
    expect((rectSummary.data as { missingCriticalFields: string[] }).missingCriticalFields).toContain("location");
    expect(rectSummary.warnings.some((w) => w.toLowerCase().includes("location"))).toBe(true);

    const geom = assertValidResult(await dispatcher.dispatch("get_floor_geometry", { floorId: "floor-0" }, { projectId: rect.project.id }));
    expect(geom.ok).toBe(true);
    const geomData = geom.data as {
      floors: Array<{ netAreaSqMeters: number }>;
      rooms: Array<{ areaSqMeters: number; perimeterMeters: number }>;
      walls: Array<{ id: string; lengthMeters: number; netAreaSqM: number }>;
    };
    expect(geomData.floors[0]?.netAreaSqMeters).toBeCloseTo(12, 6);
    expect(geomData.rooms[0]?.perimeterMeters).toBeCloseTo(14, 6);
    const north = geomData.walls.find((w) => w.id === "wall-north");
    expect(north?.lengthMeters).toBeCloseTo(4, 6);
    expect(north?.netAreaSqM).toBeCloseTo(9.0, 6);

    const badFloor = assertValidResult(await dispatcher.dispatch("get_floor_geometry", { floorId: "missing" }, { projectId: rect.project.id }));
    expect(badFloor.ok).toBe(false);
    expect(badFloor.errors[0]?.code).toBe("ERR_NOT_FOUND");
  });

  it("measures 3D, horizontal, and vertical distances deterministically", async () => {
    const { dispatcher } = await setup();
    const res = assertValidResult(
      await dispatcher.dispatch(
        "measure_distance",
        { pointA: { x: 0, y: 1, z: 0 }, pointB: { x: 3, y: 13, z: 4 } },
        { projectId: "any-proj" },
      ),
    );
    expect(res.ok).toBe(true);
    expect(res.units).toEqual({ distance: "m" });
    const data = res.data as { euclideanMeters: number; horizontalMeters: number; verticalMeters: number };
    expect(data.horizontalMeters).toBeCloseTo(5, 6);
    expect(data.verticalMeters).toBeCloseTo(12, 6);
    expect(data.euclideanMeters).toBeCloseTo(13, 6);

    const bad = assertValidResult(await dispatcher.dispatch("measure_distance", { pointA: { x: "bad", y: 0, z: 0 } }, { projectId: "any-proj" }));
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]?.code).toBe("ERR_VALIDATION");
  });

  it("enforces ERR_SCENARIO_READONLY on base/approved/archived and mutates draft leaving base untouched", async () => {
    const { conn, dispatcher, scenarioService } = await setup();
    const { project, base } = await seedSample(conn, "pool-patio.hometwin.json", "proj-pool");

    const screenObj = makeObject({
      id: "obj-screen-1",
      floorId: "floor-ground",
      parentAreaId: "area-patio",
      name: "Cinema Screen",
      category: "cinema_screen",
      geometryType: "screen_plane",
      position: { x: 3.0, y: 0.4, z: 2.2 },
      dimensions: { width: 2.4, height: 1.35, depth: 0.1 },
    });

    const rejectBase = assertValidResult(
      await dispatcher.dispatch(
        "apply_scenario_operations",
        { scenarioId: base.id, operations: [{ type: "ADD_OBJECT", object: screenObj }] },
        { projectId: project.id },
      ),
    );
    expect(rejectBase.ok).toBe(false);
    expect(rejectBase.errors[0]?.code).toBe("ERR_SCENARIO_READONLY");

    const created = assertValidResult(
      await dispatcher.dispatch(
        "create_scenario_draft",
        { name: "Cinema Draft", assumptions: ["Screen width assumed 2.4 m"] },
        { projectId: project.id },
      ),
    );
    expect(created.ok).toBe(true);
    const draftId = (created.data as { scenarioId: string }).scenarioId;

    const applied = assertValidResult(
      await dispatcher.dispatch(
        "apply_scenario_operations",
        {
          scenarioId: draftId,
          operations: [
            { type: "ADD_OBJECT", object: screenObj },
            { type: "ROTATE_OBJECT", objectId: "obj-screen-1", rotationDeg: 15 },
          ],
        },
        { projectId: project.id },
      ),
    );
    expect(applied.ok).toBe(true);
    expect((applied.data as { appliedCount: number }).appliedCount).toBe(2);

    const diff = assertValidResult(await dispatcher.dispatch("get_scenario_diff", { scenarioId: draftId }, { projectId: project.id }));
    expect(diff.ok).toBe(true);
    const diffData = diff.data as { added: SceneObject[]; removed: SceneObject[]; modified: unknown[] };
    expect(diffData.added.map((o) => o.id)).toEqual(["obj-screen-1"]);
    expect(diffData.removed).toHaveLength(0);

    const baseReloaded = await scenarioService.getScenario(project.id, base.id);
    expect(baseReloaded.snapshot.objects.some((o) => o.id === "obj-screen-1")).toBe(false);

    const approval = await scenarioService.approveDraft(project.id, draftId);
    for (const readonlyId of [approval.approvedScenarioId, approval.archivedScenarioId]) {
      const rejected = assertValidResult(
        await dispatcher.dispatch(
          "apply_scenario_operations",
          { scenarioId: readonlyId, operations: [{ type: "DELETE_OBJECT", objectId: "obj-pergola-1" }] },
          { projectId: project.id },
        ),
      );
      expect(rejected.ok).toBe(false);
      expect(rejected.errors[0]?.code).toBe("ERR_SCENARIO_READONLY");
    }
  });

  it("checks solid overlaps, clearance violations, and validates scenarios including uncalibrated plans and wall errors", async () => {
    const { conn, dispatcher, scenarioService } = await setup();
    const rect = await seedSample(conn, "rect-room.hometwin.json", "proj-rect");
    const pool = await seedSample(conn, "pool-patio.hometwin.json", "proj-pool");

    const cleanRect = assertValidResult(await dispatcher.dispatch("check_collisions", {}, { projectId: rect.project.id }));
    expect(cleanRect.ok).toBe(true);
    expect((cleanRect.data as { hasCollisions: boolean }).hasCollisions).toBe(false);

    const validRect = assertValidResult(await dispatcher.dispatch("validate_scenario", {}, { projectId: rect.project.id }));
    expect((validRect.data as { valid: boolean; unverifiedMeasurements: unknown[] }).valid).toBe(true);
    expect((validRect.data as { unverifiedMeasurements: unknown[] }).unverifiedMeasurements).toHaveLength(0);

    const poolCheck = assertValidResult(await dispatcher.dispatch("check_collisions", {}, { projectId: pool.project.id }));
    const poolCollisions = (poolCheck.data as {
      collisions: Array<{ entityAId: string; entityBId: string; kind: string }>;
      solidCollisionCount: number;
      clearanceViolationCount: number;
    });
    expect(poolCollisions.solidCollisionCount).toBe(2);
    expect(poolCollisions.clearanceViolationCount).toBe(0);
    expect(
      poolCollisions.collisions.map((c) => `${c.entityAId}:${c.entityBId}`).sort(),
    ).toEqual(["obj-fence-west:wall-house-rear", "obj-house-eave:wall-house-rear"]);

    const validPool = assertValidResult(await dispatcher.dispatch("validate_scenario", {}, { projectId: pool.project.id }));
    expect((validPool.data as { valid: boolean }).valid).toBe(false);
    expect((validPool.data as { collisionCount: number }).collisionCount).toBe(2);
    const poolUnverified = (validPool.data as { unverifiedMeasurements: Array<{ entityId: string; sourceType: string }> }).unverifiedMeasurements;
    expect(poolUnverified.map((u) => u.entityId).sort()).toEqual(["obj-fence-west", "obj-house-eave"]);

    const draft = await scenarioService.createDraft({ projectId: rect.project.id, name: "Collision Draft" });
    await scenarioService.applyOperationsBatch(rect.project.id, draft.id, [
      {
        type: "ADD_OBJECT",
        object: makeObject({
          id: "obj-clearance-chair",
          floorId: "floor-0",
          parentAreaId: "room-study",
          name: "Desk Chair",
          position: { x: 2.0, y: 0, z: 1.3 },
          dimensions: { width: 0.6, height: 0.9, depth: 0.6 },
        }),
      },
      {
        type: "ADD_OBJECT",
        object: makeObject({
          id: "obj-overlap-box",
          floorId: "floor-0",
          parentAreaId: "room-study",
          name: "Overlapping Box",
          position: { x: 2.0, y: 0, z: 0.5 },
          dimensions: { width: 0.5, height: 0.5, depth: 0.5 },
        }),
      },
    ]);

    const withClearance = assertValidResult(
      await dispatcher.dispatch("check_collisions", { scenarioId: draft.id, includeClearanceEnvelopes: true }, { projectId: rect.project.id }),
    );
    const wcData = withClearance.data as { solidCollisionCount: number; clearanceViolationCount: number };
    expect(wcData.solidCollisionCount).toBeGreaterThanOrEqual(1);
    expect(wcData.clearanceViolationCount).toBeGreaterThanOrEqual(1);

    const solidOnly = assertValidResult(
      await dispatcher.dispatch(
        "check_collisions",
        { scenarioId: draft.id, objectIds: ["obj-overlap-box"], includeClearanceEnvelopes: false },
        { projectId: rect.project.id },
      ),
    );
    expect((solidOnly.data as { clearanceViolationCount: number; solidCollisionCount: number }).clearanceViolationCount).toBe(0);
    expect((solidOnly.data as { solidCollisionCount: number }).solidCollisionCount).toBeGreaterThanOrEqual(1);

    const missingFilter = assertValidResult(
      await dispatcher.dispatch("check_collisions", { scenarioId: draft.id, objectIds: ["nope"] }, { projectId: rect.project.id }),
    );
    expect(missingFilter.errors[0]?.code).toBe("ERR_NOT_FOUND");

    const uncalibratedPlan: FloorPlanReference = {
      id: "plan-1",
      floorId: "floor-0",
      fileName: "study.png",
      mimeType: "image/png",
      widthPx: 800,
      heightPx: 600,
      storageKey: "plans/study.png",
      opacity: 0.5,
      locked: false,
      calibration: null,
    };
    const badDraft = await scenarioService.getScenario(rect.project.id, draft.id);
    const northWall = badDraft.snapshot.walls.find((w) => w.id === "wall-north");
    if (!northWall) throw new Error("Expected wall-north");
    await conn.db
      .updateTable("scenarios")
      .set({
        data_json: JSON.stringify({
          ...badDraft,
          snapshot: {
            ...badDraft.snapshot,
            floorPlans: [uncalibratedPlan],
            walls: badDraft.snapshot.walls.map((w) =>
              w.id === "wall-north"
                ? { ...w, openings: w.openings.map((o) => ({ ...o, offsetAlongWall: 3.5 })) }
                : w,
            ),
          },
        }),
      })
      .where("id", "=", draft.id)
      .execute();

    const rawDraftRow = await conn.db.selectFrom("scenarios").select("data_json").where("id", "=", draft.id).executeTakeFirstOrThrow();
    expect(rawDraftRow.data_json).toContain("plan-1");

    // Verify validate_scenario surfaces schema/collision/calibration failures on an uncalibrated snapshot.
    const planDraft = await scenarioService.createDraft({ projectId: rect.project.id, name: "Plan Draft" });
    await scenarioService.patchScenario(rect.project.id, planDraft.id, {
      snapshot: { ...planDraft.snapshot, floorPlans: [uncalibratedPlan] },
    });
    const planCheck = assertValidResult(await dispatcher.dispatch("validate_scenario", { scenarioId: planDraft.id }, { projectId: rect.project.id }));
    expect((planCheck.data as { missingCriticalFields: string[] }).missingCriticalFields).toContain("floor_plan_calibration");
    expect((planCheck.data as { valid: boolean }).valid).toBe(true);

    const invalidCheck = assertValidResult(await dispatcher.dispatch("validate_scenario", { scenarioId: draft.id }, { projectId: rect.project.id }));
    expect(invalidCheck.ok).toBe(false);
    expect(invalidCheck.errors[0]?.code).toBe("ERR_VALIDATION");
  });

  it("computes sun position and shadow preview on pool-patio afternoon sun and returns ERR_MISSING_LOCATION when unset", async () => {
    const { conn, dispatcher, scenarioService } = await setup();
    const pool = await seedSample(conn, "pool-patio.hometwin.json", "proj-pool");
    const rect = await seedSample(conn, "rect-room.hometwin.json", "proj-rect");

    const missingSun = assertValidResult(
      await dispatcher.dispatch("calculate_sun_position", { localDateTime: "2026-07-15T16:00" }, { projectId: rect.project.id }),
    );
    expect(missingSun.ok).toBe(false);
    expect(missingSun.errors[0]?.code).toBe("ERR_MISSING_LOCATION");

    const partialSun = assertValidResult(
      await dispatcher.dispatch("calculate_sun_position", { localDateTime: "2026-07-15T16:00", latitude: 6.848 }, { projectId: rect.project.id }),
    );
    expect(partialSun.ok).toBe(false);
    expect(partialSun.errors[0]?.code).toBe("ERR_MISSING_LOCATION");

    const missingShadow = assertValidResult(
      await dispatcher.dispatch("calculate_shadow_preview", { localDateTime: "2026-07-15T16:00" }, { projectId: rect.project.id }),
    );
    expect(missingShadow.ok).toBe(false);
    expect(missingShadow.errors[0]?.code).toBe("ERR_MISSING_LOCATION");

    const afternoonSun = assertValidResult(
      await dispatcher.dispatch("calculate_sun_position", { localDateTime: "2026-07-15T16:00" }, { projectId: pool.project.id }),
    );
    expect(afternoonSun.ok).toBe(true);
    expect(afternoonSun.warnings).toContain(GLARE_DISCLAIMER);
    const sunData = afternoonSun.data as {
      azimuthDeg: number;
      elevationDeg: number;
      isDaylight: boolean;
      sunVector3D: { x: number; y: number; z: number };
      utcTimestamp: string;
    };
    expect(sunData.isDaylight).toBe(true);
    expect(sunData.azimuthDeg).toBeGreaterThan(250);
    expect(sunData.elevationDeg).toBeGreaterThan(15);
    expect(sunData.utcTimestamp.endsWith("Z")).toBe(true);
    expect(Math.hypot(sunData.sunVector3D.x, sunData.sunVector3D.y, sunData.sunVector3D.z)).toBeCloseTo(1, 6);

    const draft = await scenarioService.createDraft({ projectId: pool.project.id, name: "Screen Shadow Draft" });
    await scenarioService.applyOperationsBatch(pool.project.id, draft.id, [
      {
        type: "ADD_OBJECT",
        object: makeObject({
          id: "obj-screen-pergola",
          floorId: "floor-ground",
          parentAreaId: "area-patio",
          name: "Pergola Cinema Screen",
          category: "cinema_screen",
          geometryType: "screen_plane",
          position: { x: 3.0, y: 0.4, z: 2.2 },
          dimensions: { width: 2.4, height: 1.35, depth: 0.1 },
          castsShadow: false,
        }),
      },
      {
        type: "ADD_OBJECT",
        object: makeObject({
          id: "obj-screen-open",
          floorId: "floor-ground",
          parentAreaId: "area-pool-deck",
          name: "Open Lawn Screen",
          category: "cinema_screen",
          geometryType: "screen_plane",
          position: { x: 12.0, y: 0.4, z: 12.0 },
          dimensions: { width: 2.4, height: 1.35, depth: 0.1 },
          castsShadow: false,
        }),
      },
    ]);

    const pergolaShadow = assertValidResult(
      await dispatcher.dispatch(
        "calculate_shadow_preview",
        { scenarioId: draft.id, localDateTime: "2026-07-15T16:00", targetObjectId: "obj-screen-pergola" },
        { projectId: pool.project.id },
      ),
    );
    expect(pergolaShadow.ok).toBe(true);
    expect(pergolaShadow.warnings).toContain(GLARE_DISCLAIMER);
    const pergolaData = pergolaShadow.data as { isShaded: boolean; targetShadedBy: string[]; ianaTimezone: string };
    expect(pergolaData.ianaTimezone).toBe("Asia/Colombo");
    expect(pergolaData.isShaded).toBe(true);
    expect(pergolaData.targetShadedBy).toContain("obj-pergola-1");

    const openShadow = assertValidResult(
      await dispatcher.dispatch(
        "calculate_shadow_preview",
        { scenarioId: draft.id, localDateTime: "2026-07-15T16:00", targetObjectId: "obj-screen-open" },
        { projectId: pool.project.id },
      ),
    );
    expect((openShadow.data as { isShaded: boolean; targetShadedBy: string[] }).isShaded).toBe(false);
    expect((openShadow.data as { targetShadedBy: string[] }).targetShadedBy).toEqual([]);

    const nightShadow = assertValidResult(
      await dispatcher.dispatch(
        "calculate_shadow_preview",
        { scenarioId: draft.id, localDateTime: "2026-07-15T22:00", targetObjectId: "obj-screen-pergola" },
        { projectId: pool.project.id },
      ),
    );
    expect((nightShadow.data as { isDaylight: boolean; isShaded: boolean }).isDaylight).toBe(false);
    expect((nightShadow.data as { isShaded: boolean }).isShaded).toBe(false);
    expect(nightShadow.warnings).toContain(GLARE_DISCLAIMER);
    expect(nightShadow.warnings.some((w) => w.toLowerCase().includes("horizon"))).toBe(true);
  });

  it("estimates material quantities for both naming conventions and optimizes board cut lists", async () => {
    const { conn, dispatcher } = await setup();
    const rect = await seedSample(conn, "rect-room.hometwin.json", "proj-rect");

    for (const targetType of ["room_floor", "floor_area"] as const) {
      const floorRes = assertValidResult(
        await dispatcher.dispatch(
          "estimate_material_quantity",
          { targetType, targetIds: ["room-study"], wastePercent: 10, unitCoverage: 2, roundingRule: "ceil" },
          { projectId: rect.project.id },
        ),
      );
      expect(floorRes.ok).toBe(true);
      const fd = floorRes.data as { netQuantity: number; wasteQuantity: number; totalWithWaste: number; unit: string; packagesRequired?: number };
      expect(fd.netQuantity).toBeCloseTo(12, 6);
      expect(fd.wasteQuantity).toBeCloseTo(1.2, 6);
      expect(fd.totalWithWaste).toBeCloseTo(13.2, 6);
      expect(fd.unit).toBe("m2");
      expect(fd.packagesRequired).toBe(7);
    }

    for (const targetType of ["wall_surface", "wall_area"] as const) {
      const wallRes = assertValidResult(
        await dispatcher.dispatch(
          "estimate_material_quantity",
          { targetType, targetIds: ["wall-north"], wastePercent: 0 },
          { projectId: rect.project.id },
        ),
      );
      expect(wallRes.ok).toBe(true);
      expect((wallRes.data as { netQuantity: number }).netQuantity).toBeCloseTo(9.0, 6);
    }

    for (const targetType of ["linear_perimeter", "perimeter_linear"] as const) {
      const perimRes = assertValidResult(
        await dispatcher.dispatch(
          "estimate_material_quantity",
          { targetType, targetIds: ["room-study"], wastePercent: 5 },
          { projectId: rect.project.id },
        ),
      );
      expect(perimRes.ok).toBe(true);
      const pd = perimRes.data as { netQuantity: number; totalWithWaste: number; unit: string };
      expect(pd.netQuantity).toBeCloseTo(14, 6);
      expect(pd.totalWithWaste).toBeCloseTo(14.7, 6);
      expect(pd.unit).toBe("m");
    }

    const badTarget = assertValidResult(
      await dispatcher.dispatch(
        "estimate_material_quantity",
        { targetType: "room_floor", targetIds: ["room-missing"], wastePercent: 10 },
        { projectId: rect.project.id },
      ),
    );
    expect(badTarget.ok).toBe(false);
    expect(badTarget.errors[0]?.code).toBe("ERR_NOT_FOUND");

    const cutRes = assertValidResult(
      await dispatcher.dispatch(
        "optimise_board_cut_list",
        {
          requiredLengthsMeters: [
            { label: "joist", lengthMeters: 2.0, quantity: 2 },
            { label: "blocking", lengthMeters: 0.5, quantity: 2 },
          ],
          stockLengthsMeters: [2.4, 3.0],
          kerfMeters: 0.003,
          endTrimMeters: 0.02,
        },
        { projectId: rect.project.id },
      ),
    );
    expect(cutRes.ok).toBe(true);
    const cd = cutRes.data as {
      algorithm: string;
      boards: Array<{ usedMeters: number; endTrimMeters: number }>;
      summary: { totalBoards: number; totalStockMeters: number; totalUsedMeters: number; totalWasteMeters: number };
    };
    expect(cd.algorithm).toBe("BFD_heuristic");
    expect(cd.summary.totalBoards).toBe(3);
    expect(cd.summary.totalUsedMeters).toBeCloseTo(5.0, 6);
    expect(cd.summary.totalWasteMeters).toBeCloseTo(cd.summary.totalStockMeters - cd.summary.totalUsedMeters, 6);

    const tooLong = assertValidResult(
      await dispatcher.dispatch(
        "optimise_board_cut_list",
        {
          requiredLengthsMeters: [{ label: "beam", lengthMeters: 2.38, quantity: 1 }],
          stockLengthsMeters: [2.4],
          kerfMeters: 0.003,
          endTrimMeters: 0.02,
        },
        { projectId: rect.project.id },
      ),
    );
    expect(tooLong.ok).toBe(false);
    expect(tooLong.errors[0]?.code).toBe("ERR_CUT_EXCEEDS_STOCK");
  });

  it("rejects unknown tools, prototype keys, mismatched projectId, invalid args, and extra fields without throwing", async () => {
    const { conn, dispatcher } = await setup();
    const { project } = await seedSample(conn, "rect-room.hometwin.json", "proj-rect");

    for (const badName of ["does_not_exist", "toString", "__proto__", ""]) {
      const res = assertValidResult(await dispatcher.dispatch(badName, {}, { projectId: project.id }));
      expect(res.ok).toBe(false);
      expect(res.errors[0]?.code).toBe("ERR_VALIDATION");
      expect(res.errors[0]?.field).toBe("toolName");
    }

    const crossProj = assertValidResult(
      await dispatcher.dispatch("get_project_summary", { projectId: "other-project" }, { projectId: project.id }),
    );
    expect(crossProj.ok).toBe(false);
    expect(crossProj.errors[0]?.code).toBe("ERR_VALIDATION");

    const extraArg = assertValidResult(
      await dispatcher.dispatch("get_project_summary", { unexpected: true }, { projectId: project.id }),
    );
    expect(extraArg.ok).toBe(false);
    expect(extraArg.errors[0]?.code).toBe("ERR_VALIDATION");
    expect(extraArg.errors[0]?.field).toBe("unexpected");

    const blankCtx = assertValidResult(await dispatcher.dispatch("measure_distance", {}, { projectId: "   " }));
    expect(blankCtx.ok).toBe(false);
    expect(blankCtx.errors[0]?.code).toBe("ERR_VALIDATION");
  });
});
