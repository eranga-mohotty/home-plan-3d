import { describe, expect, it } from "vitest";
import americanFarmhouseSample from "../../../samples/american-farmhouse-extended.hometwin.json";
import poolPatioSample from "../../../samples/pool-patio.hometwin.json";
import rectRoomSample from "../../../samples/rect-room.hometwin.json";
import {
  ApprovalResultSchema,
  AssistantMessageSchema,
  AssistantTurnResponseSchema,
  CalibrationLineSchema,
  FloorPlanReferenceSchema,
  FloorSchema,
  GeoLocationSchema,
  ModelSnapshotSchema,
  OpeningSchema,
  PlanCalibrationSchema,
  ProjectExportEnvelopeSchema,
  ProjectLocationSchema,
  ProjectSchema,
  ScenarioDiffSchema,
  ScenarioOperationSchema,
  SceneObjectSchema,
  ToolCallLogEntrySchema,
  ToolErrorCodeSchema,
  ToolResultSchema,
  WallSchema,
  createToolResultSchema,
  type MeasurementMetadata,
  type SceneObject,
} from "./index.js";

const validMeasurement: MeasurementMetadata = {
  sourceType: "measured",
  sourceReference: "Laser measure",
  uncertaintyMeters: 0.005,
  verifiedByUser: true,
  updatedAt: "2026-12-30T00:00:00.000Z",
};

function makeSceneObject(overrides: Partial<SceneObject> = {}): SceneObject {
  return {
    id: "obj-sofa-1",
    floorId: "floor-0",
    parentAreaId: null,
    name: "Outdoor Sofa",
    category: "furniture",
    geometryType: "box",
    position: { x: 2, y: 0, z: 2 },
    rotationDeg: 0,
    dimensions: { width: 2.2, height: 0.85, depth: 0.9 },
    castsShadow: true,
    status: "existing",
    measurement: validMeasurement,
    ...overrides,
  };
}

describe("golden sample export envelopes", () => {
  it("parses rect-room.hometwin.json cleanly", () => {
    const parsed = ProjectExportEnvelopeSchema.parse(rectRoomSample);
    expect(parsed.project.id).toBe("proj-rect-01");
    expect(parsed.scenarios).toHaveLength(1);
    expect(parsed.scenarios[0]?.snapshot.walls).toHaveLength(4);
    expect(parsed.scenarios[0]?.snapshot.objects).toHaveLength(2);
  });

  it("parses pool-patio.hometwin.json cleanly", () => {
    const parsed = ProjectExportEnvelopeSchema.parse(poolPatioSample);
    expect(parsed.project.id).toBe("proj-pool-01");
    expect(parsed.project.location?.ianaTimezone).toBe("Asia/Colombo");
    expect(parsed.scenarios[0]?.snapshot.objects).toHaveLength(4);
  });

  it("parses american-farmhouse-extended.hometwin.json cleanly", () => {
    const parsed = ProjectExportEnvelopeSchema.parse(americanFarmhouseSample);
    expect(parsed.project.id).toBe("proj-farmhouse-extended-01");
    expect(parsed.project.displayUnitSystem).toBe("imperial");
    expect(parsed.project.location?.ianaTimezone).toBe("America/New_York");
    expect(parsed.scenarios).toHaveLength(1);
    expect(parsed.scenarios[0]?.snapshot.floors).toHaveLength(2);
    expect(parsed.scenarios[0]?.snapshot.rooms).toHaveLength(17);
    expect(parsed.scenarios[0]?.snapshot.walls).toHaveLength(30);
    expect(parsed.scenarios[0]?.snapshot.objects).toHaveLength(19);
  });

  it("rejects mismatched scenario projectId and dangling base/active scenario refs", () => {
    const badProjectId = structuredClone(rectRoomSample);
    badProjectId.scenarios[0].projectId = "other-project";
    expect(ProjectExportEnvelopeSchema.safeParse(badProjectId).success).toBe(false);

    const badActive = structuredClone(rectRoomSample);
    badActive.project.activeScenarioId = "missing-scenario";
    expect(ProjectExportEnvelopeSchema.safeParse(badActive).success).toBe(false);

    const badBase = structuredClone(rectRoomSample);
    badBase.project.baseScenarioId = "missing-base";
    expect(ProjectExportEnvelopeSchema.safeParse(badBase).success).toBe(false);
  });
});

describe("project, location, calibration, and floor plan schemas", () => {
  it("validates GeoLocation and ProjectLocation alias bounds and timezone", () => {
    expect(ProjectLocationSchema).toBe(GeoLocationSchema);
    expect(
      GeoLocationSchema.safeParse({
        latitude: 6.848,
        longitude: 79.9265,
        ianaTimezone: "Asia/Colombo",
      }).success,
    ).toBe(true);

    expect(
      GeoLocationSchema.safeParse({
        latitude: 91,
        longitude: 0,
        ianaTimezone: "UTC",
      }).success,
    ).toBe(false);
    expect(
      GeoLocationSchema.safeParse({
        latitude: -90.1,
        longitude: 0,
        ianaTimezone: "UTC",
      }).success,
    ).toBe(false);
    expect(
      GeoLocationSchema.safeParse({
        latitude: 0,
        longitude: 180.5,
        ianaTimezone: "UTC",
      }).success,
    ).toBe(false);
    expect(
      GeoLocationSchema.safeParse({
        latitude: 0,
        longitude: -181,
        ianaTimezone: "UTC",
      }).success,
    ).toBe(false);
    expect(
      GeoLocationSchema.safeParse({
        latitude: 0,
        longitude: 0,
        ianaTimezone: "Mars/Olympus_Mons",
      }).success,
    ).toBe(false);
  });

  it("enforces northAngleDegrees in [0, 360) and non-blank ids/names", () => {
    const base = rectRoomSample.project;
    expect(ProjectSchema.safeParse(base).success).toBe(true);
    expect(ProjectSchema.safeParse({ ...base, northAngleDegrees: 359.9 }).success).toBe(true);
    expect(ProjectSchema.safeParse({ ...base, northAngleDegrees: 360 }).success).toBe(false);
    expect(ProjectSchema.safeParse({ ...base, northAngleDegrees: -1 }).success).toBe(false);
    expect(ProjectSchema.safeParse({ ...base, name: "   " }).success).toBe(false);
    expect(ProjectSchema.safeParse({ ...base, id: "" }).success).toBe(false);
  });

  it("validates CalibrationLine and PlanCalibration alias invariants", () => {
    expect(PlanCalibrationSchema).toBe(CalibrationLineSchema);
    const valid = {
      pixelA: { u: 0, v: 0 },
      pixelB: { u: 200, v: 0 },
      knownDistanceMeters: 4,
      metersPerPixel: 0.02,
      originPixel: { u: 0, v: 0 },
      calibratedAt: "2026-12-30T00:00:00.000Z",
    };
    expect(CalibrationLineSchema.safeParse(valid).success).toBe(true);
    expect(CalibrationLineSchema.safeParse({ ...valid, metersPerPixel: 0 }).success).toBe(false);
    expect(CalibrationLineSchema.safeParse({ ...valid, metersPerPixel: -0.02 }).success).toBe(false);
    expect(CalibrationLineSchema.safeParse({ ...valid, metersPerPixel: 0.1 }).success).toBe(false);
    expect(
      CalibrationLineSchema.safeParse({
        ...valid,
        pixelB: { u: 0, v: 0 },
      }).success,
    ).toBe(false);
  });

  it("rejects absolute or traversing FloorPlanReference storageKey and bad opacity", () => {
    const valid = {
      id: "plan-1",
      floorId: "floor-0",
      fileName: "ground.png",
      mimeType: "image/png" as const,
      widthPx: 1200,
      heightPx: 800,
      storageKey: "plans/ground.png",
      opacity: 0.75,
      locked: false,
      calibration: null,
    };
    expect(FloorPlanReferenceSchema.safeParse(valid).success).toBe(true);
    expect(FloorPlanReferenceSchema.safeParse({ ...valid, storageKey: "/etc/passwd" }).success).toBe(false);
    expect(FloorPlanReferenceSchema.safeParse({ ...valid, storageKey: "plans/../secret.png" }).success).toBe(false);
    expect(FloorPlanReferenceSchema.safeParse({ ...valid, storageKey: "C:\\plans\\a.png" }).success).toBe(false);
    expect(FloorPlanReferenceSchema.safeParse({ ...valid, opacity: 1.2 }).success).toBe(false);
  });

  it("validates Floor height bounds", () => {
    expect(
      FloorSchema.safeParse({
        id: "floor-0",
        name: "Ground Floor",
        levelIndex: 0,
        elevation: 0,
        ceilingHeight: 2.7,
      }).success,
    ).toBe(true);
    expect(
      FloorSchema.safeParse({
        id: "floor-0",
        name: "Ground Floor",
        levelIndex: 0,
        elevation: 0,
        ceilingHeight: 0,
      }).success,
    ).toBe(false);
  });
});

describe("wall, opening, scene object, and snapshot invariants", () => {
  it("rejects degenerate walls (<= 0.05 m) and out-of-bounds openings", () => {
    const baseWall = {
      id: "wall-1",
      floorId: "floor-0",
      startPoint: { x: 0, z: 0 },
      endPoint: { x: 0.05, z: 0 },
      thickness: 0.15,
      height: 2.7,
      isExterior: false,
      openings: [],
      measurement: validMeasurement,
    };
    expect(WallSchema.safeParse({ ...baseWall, endPoint: { x: 0, z: 0 } }).success).toBe(false);
    expect(WallSchema.safeParse({ ...baseWall, endPoint: { x: 0.049, z: 0 } }).success).toBe(false);

    const outOfBoundsOpening = OpeningSchema.parse({
      id: "open-1",
      wallId: "wall-1",
      type: "door",
      offsetAlongWall: 3.5,
      width: 1.0,
      height: 2.1,
      sillHeight: 0,
      measurement: validMeasurement,
    });
    expect(
      WallSchema.safeParse({
        ...baseWall,
        endPoint: { x: 4, z: 0 },
        openings: [outOfBoundsOpening],
      }).success,
    ).toBe(false);
  });

  it("rejects negative/tiny object dimensions, bad rotationDeg, and missing extruded polygon2D", () => {
    expect(SceneObjectSchema.safeParse(makeSceneObject()).success).toBe(true);
    expect(
      SceneObjectSchema.safeParse(
        makeSceneObject({ dimensions: { width: -1, height: 1, depth: 1 } }),
      ).success,
    ).toBe(false);
    expect(
      SceneObjectSchema.safeParse(
        makeSceneObject({ dimensions: { width: 1, height: 0.001, depth: 1 } }),
      ).success,
    ).toBe(false);
    expect(
      SceneObjectSchema.safeParse(makeSceneObject({ rotationDeg: 360 })).success,
    ).toBe(false);
    expect(
      SceneObjectSchema.safeParse(makeSceneObject({ colorHex: "oak" })).success,
    ).toBe(false);
    expect(
      SceneObjectSchema.safeParse(
        makeSceneObject({ geometryType: "extruded_polygon" }),
      ).success,
    ).toBe(false);
    expect(
      SceneObjectSchema.safeParse(
        makeSceneObject({
          geometryType: "extruded_polygon",
          polygon2D: [
            { x: 0, z: 0 },
            { x: 2, z: 0 },
            { x: 1, z: 1.5 },
          ],
        }),
      ).success,
    ).toBe(true);
  });

  it("rejects dangling floorId and parentAreaId inside ModelSnapshot", () => {
    const baseSnapshot = rectRoomSample.scenarios[0].snapshot;
    const badFloorRef = structuredClone(baseSnapshot);
    badFloorRef.objects[0].floorId = "floor-missing";
    expect(ModelSnapshotSchema.safeParse(badFloorRef).success).toBe(false);

    const badParentRef = structuredClone(baseSnapshot);
    badParentRef.objects[0].parentAreaId = "room-missing";
    expect(ModelSnapshotSchema.safeParse(badParentRef).success).toBe(false);
  });
});

describe("scenario operation and diff schemas", () => {
  it("validates valid ScenarioOperation payloads and rejects invalid ones", () => {
    expect(
      ScenarioOperationSchema.safeParse({
        type: "ADD_OBJECT",
        object: makeSceneObject(),
      }).success,
    ).toBe(true);
    expect(
      ScenarioOperationSchema.safeParse({
        type: "MOVE_OBJECT",
        objectId: "obj-1",
        position: { x: 1, y: 0, z: 2 },
      }).success,
    ).toBe(true);
    expect(
      ScenarioOperationSchema.safeParse({
        type: "ROTATE_OBJECT",
        objectId: "obj-1",
        rotationDeg: 180,
      }).success,
    ).toBe(true);
    expect(
      ScenarioOperationSchema.safeParse({
        type: "UPDATE_OBJECT",
        objectId: "obj-1",
        patch: { name: "Updated Desk" },
      }).success,
    ).toBe(true);
    expect(
      ScenarioOperationSchema.safeParse({
        type: "UPDATE_OBJECT",
        objectId: "obj-1",
        patch: { id: "cannot-mutate-id" },
      }).success,
    ).toBe(false);
    expect(
      ScenarioOperationSchema.safeParse({
        type: "ROTATE_OBJECT",
        objectId: "obj-1",
        rotationDeg: 360,
      }).success,
    ).toBe(false);
    expect(
      ScenarioOperationSchema.safeParse({
        type: "DELETE_WALL",
        wallId: "",
      }).success,
    ).toBe(false);
    expect(
      ScenarioOperationSchema.safeParse({
        type: "UNKNOWN_OP",
        wallId: "wall-1",
      }).success,
    ).toBe(false);
  });

  it("validates ScenarioDiff and ApprovalResult shapes", () => {
    expect(
      ScenarioDiffSchema.safeParse({
        added: [makeSceneObject({ status: "proposed" })],
        removed: [],
        modified: [{ id: "obj-desk-1", name: "Work Desk", changedFields: ["position"] }],
      }).success,
    ).toBe(true);
    expect(
      ApprovalResultSchema.safeParse({
        approvedScenarioId: "scen-draft-1",
        archivedScenarioId: "scen-base-1",
        status: "approved",
        approvedAt: "2026-12-30T01:00:00.000Z",
      }).success,
    ).toBe(true);
  });
});

describe("AI tool contract schemas", () => {
  it("validates ToolErrorCode, ToolResult invariants, and assistant logs", () => {
    for (const code of [
      "ERR_VALIDATION",
      "ERR_NOT_FOUND",
      "ERR_SCENARIO_READONLY",
      "ERR_MISSING_CALIBRATION",
      "ERR_MISSING_LOCATION",
      "ERR_INVALID_GEOMETRY",
      "ERR_COLLISION",
      "ERR_CUT_EXCEEDS_STOCK",
    ]) {
      expect(ToolErrorCodeSchema.safeParse(code).success).toBe(true);
    }

    const okResult = ToolResultSchema.safeParse({
      ok: true,
      toolName: "measure_distance",
      data: { euclideanMeters: 5 },
      units: { distance: "m" },
      warnings: [],
      errors: [],
    });
    expect(okResult.success).toBe(true);

    const typedSchema = createToolResultSchema(FloorSchema);
    expect(
      typedSchema.safeParse({
        ok: true,
        toolName: "get_floor",
        data: {
          id: "floor-0",
          name: "Ground",
          levelIndex: 0,
          elevation: 0,
          ceilingHeight: 2.7,
        },
        warnings: [],
        errors: [],
      }).success,
    ).toBe(true);

    expect(
      ToolResultSchema.safeParse({
        ok: false,
        toolName: "add_object",
        warnings: [],
        errors: [],
      }).success,
    ).toBe(false);

    const failedResult = {
      ok: false,
      toolName: "add_object",
      warnings: ["Draft scenario required"],
      errors: [{ code: "ERR_SCENARIO_READONLY", message: "Base scenario is read-only" }],
    };
    expect(ToolResultSchema.safeParse(failedResult).success).toBe(true);
    expect(
      AssistantMessageSchema.safeParse({
        role: "assistant",
        content: "",
      }).success,
    ).toBe(true);
    expect(
      AssistantTurnResponseSchema.safeParse({
        text: "Checking project summary.",
        toolCalls: [{ id: "tc-1", name: "get_project_summary", arguments: { projectId: "p1" } }],
      }).success,
    ).toBe(true);
    expect(
      ToolCallLogEntrySchema.safeParse({
        id: "log-1",
        toolName: "add_object",
        arguments: { scenarioId: "s1" },
        result: failedResult,
        timestamp: "2026-12-30T01:00:00.000Z",
      }).success,
    ).toBe(true);
  });
});
