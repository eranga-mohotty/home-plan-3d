import { describe, expect, it } from "vitest";
import rectRoomSample from "../../../samples/rect-room.hometwin.json";
import {
  Dimensions3DSchema,
  MeasurementMetadataSchema,
  MeasurementSourceTypeSchema,
  Point2DSchema,
  Point3DSchema,
  RoomAreaSchema,
  SourceTypeSchema,
  WallSchema,
  type MeasurementMetadata,
  type Opening,
  type Wall,
} from "./index.js";

const validMeasurement: MeasurementMetadata = {
  sourceType: "measured",
  sourceReference: "Laser measure",
  uncertaintyMeters: 0.005,
  verifiedByUser: true,
  updatedAt: "2026-12-30T00:00:00.000Z",
};

function makeOpening(overrides: Partial<Opening> = {}): Opening {
  return {
    id: "open-1",
    wallId: "wall-1",
    type: "door",
    offsetAlongWall: 0.5,
    width: 0.9,
    height: 2.1,
    sillHeight: 0.0,
    swingDirection: "inward_left",
    measurement: validMeasurement,
    ...overrides,
  };
}

function makeWall(overrides: Partial<Wall> = {}): Wall {
  return {
    id: "wall-1",
    floorId: "floor-0",
    startPoint: { x: 0, z: 0 },
    endPoint: { x: 5, z: 0 },
    thickness: 0.15,
    height: 2.7,
    isExterior: false,
    openings: [],
    measurement: validMeasurement,
    ...overrides,
  };
}

describe("core geometry value schemas", () => {
  it("validates MeasurementSourceType and SourceType alias identically", () => {
    expect(SourceTypeSchema).toBe(MeasurementSourceTypeSchema);
    for (const value of [
      "measured",
      "documented",
      "inferred",
      "assumed",
      "unknown",
    ]) {
      expect(MeasurementSourceTypeSchema.safeParse(value).success).toBe(true);
    }
    expect(MeasurementSourceTypeSchema.safeParse("estimated").success).toBe(false);
  });

  it("validates MeasurementMetadata invariants", () => {
    expect(MeasurementMetadataSchema.safeParse(validMeasurement).success).toBe(true);
    expect(
      MeasurementMetadataSchema.safeParse({
        sourceType: "assumed",
        verifiedByUser: false,
        updatedAt: "2026-12-30T00:00:00Z",
      }).success,
    ).toBe(true);
    expect(
      MeasurementMetadataSchema.safeParse({
        ...validMeasurement,
        uncertaintyMeters: -0.01,
      }).success,
    ).toBe(false);
    expect(
      MeasurementMetadataSchema.safeParse({
        ...validMeasurement,
        updatedAt: "not-a-timestamp",
      }).success,
    ).toBe(false);
  });

  it("validates Point2D, Point3D, and Dimensions3D", () => {
    expect(Point2DSchema.safeParse({ x: 4, z: 3 }).success).toBe(true);
    expect(Point2DSchema.safeParse({ x: Number.NaN, z: 0 }).success).toBe(false);
    expect(Point3DSchema.safeParse({ x: 1, y: 2.7, z: -3 }).success).toBe(true);
    expect(Point3DSchema.safeParse({ x: 1, y: Number.POSITIVE_INFINITY, z: 0 }).success).toBe(false);

    expect(Dimensions3DSchema.safeParse({ width: 1.6, height: 0.75, depth: 0.8 }).success).toBe(true);
    expect(Dimensions3DSchema.safeParse({ width: 0.001, height: 0.5, depth: 0.5 }).success).toBe(false);
    expect(Dimensions3DSchema.safeParse({ width: 0, height: 0.5, depth: 0.5 }).success).toBe(false);
  });
});

describe("WallSchema invariants", () => {
  it("accepts a wall with valid door and window openings", () => {
    const wall = makeWall({
      openings: [
        makeOpening({ id: "door-1", offsetAlongWall: 0.5, width: 0.9, sillHeight: 0, height: 2.1 }),
        makeOpening({
          id: "win-1",
          type: "window",
          offsetAlongWall: 2.4,
          width: 1.5,
          sillHeight: 0.9,
          height: 1.2,
          swingDirection: "none",
        }),
      ],
    });
    expect(WallSchema.safeParse(wall).success).toBe(true);
  });

  it("allows flush non-overlapping openings and boundary-exact opening bounds", () => {
    const wall = makeWall({
      endPoint: { x: 2.0, z: 0 },
      height: 2.7,
      openings: [
        makeOpening({ id: "open-a", offsetAlongWall: 0, width: 1.0, sillHeight: 0, height: 2.7 }),
        makeOpening({ id: "open-b", offsetAlongWall: 1.0, width: 1.0, sillHeight: 0.9, height: 1.8 }),
      ],
    });
    expect(WallSchema.safeParse(wall).success).toBe(true);
  });

  it("rejects short, overly thin/thick, or overly short/tall walls", () => {
    expect(WallSchema.safeParse(makeWall({ endPoint: { x: 0.04, z: 0 } })).success).toBe(false);
    expect(WallSchema.safeParse(makeWall({ thickness: 0.019 })).success).toBe(false);
    expect(WallSchema.safeParse(makeWall({ thickness: 2.1 })).success).toBe(false);
    expect(WallSchema.safeParse(makeWall({ height: 0.19 })).success).toBe(false);
    expect(WallSchema.safeParse(makeWall({ height: 20.1 })).success).toBe(false);
  });

  it("rejects openings that mismatch wallId, exceed bounds, or overlap", () => {
    expect(
      WallSchema.safeParse(makeWall({ openings: [makeOpening({ wallId: "other-wall" })] })).success,
    ).toBe(false);
    expect(
      WallSchema.safeParse(makeWall({ openings: [makeOpening({ offsetAlongWall: 4.5, width: 0.8 })] })).success,
    ).toBe(false);
    expect(
      WallSchema.safeParse(makeWall({ openings: [makeOpening({ sillHeight: 1.5, height: 1.5 })] })).success,
    ).toBe(false);
    expect(
      WallSchema.safeParse(
        makeWall({
          openings: [
            makeOpening({ id: "open-a", offsetAlongWall: 0.5, width: 0.9 }),
            makeOpening({ id: "open-b", offsetAlongWall: 1.3, width: 1.0 }),
          ],
        }),
      ).success,
    ).toBe(false);
  });
});

describe("RoomAreaSchema invariants", () => {
  it("accepts a valid room and rejects < 3 points or tiny area", () => {
    expect(
      RoomAreaSchema.safeParse({
        id: "room-1",
        floorId: "floor-0",
        name: "Tiny Valid Room",
        category: "other",
        isOutdoor: false,
        boundary: [
          { x: 0, z: 0 },
          { x: 0.1, z: 0 },
          { x: 0.1, z: 0.1 },
          { x: 0, z: 0.1 },
        ],
        measurement: validMeasurement,
      }).success,
    ).toBe(true);

    expect(
      RoomAreaSchema.safeParse({
        id: "room-2",
        floorId: "floor-0",
        name: "Line",
        category: "other",
        isOutdoor: false,
        boundary: [
          { x: 0, z: 0 },
          { x: 4, z: 0 },
        ],
        measurement: validMeasurement,
      }).success,
    ).toBe(false);

    expect(
      RoomAreaSchema.safeParse({
        id: "room-3",
        floorId: "floor-0",
        name: "Collinear",
        category: "other",
        isOutdoor: false,
        boundary: [
          { x: 0, z: 0 },
          { x: 2, z: 0 },
          { x: 4, z: 0 },
        ],
        measurement: validMeasurement,
      }).success,
    ).toBe(false);
  });
});

describe("samples/rect-room.hometwin.json compatibility", () => {
  it("parses all rooms and walls from the golden rect-room fixture", () => {
    const snapshot = rectRoomSample.scenarios[0]?.snapshot;
    expect(snapshot).toBeDefined();
    if (!snapshot) return;

    expect(snapshot.rooms.length).toBeGreaterThan(0);
    for (const room of snapshot.rooms) {
      expect(RoomAreaSchema.safeParse(room).success).toBe(true);
    }

    expect(snapshot.walls.length).toBe(4);
    for (const wall of snapshot.walls) {
      expect(WallSchema.safeParse(wall).success).toBe(true);
    }
  });
});
