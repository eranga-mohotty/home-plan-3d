import { RoomAreaSchema, WallSchema } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  buildRoomPreviewModel,
  DEFAULT_ROOM_DIMENSIONS,
  ROOM_DIMENSION_LIMITS,
} from "./roomPreviewModel.js";

describe("roomPreviewModel", () => {
  it("loads the default 4x3x2.7 rect-room fixture with valid schema geometry", () => {
    const model = buildRoomPreviewModel(DEFAULT_ROOM_DIMENSIONS);

    expect(model.dimensions).toEqual({ width: 4.0, depth: 3.0, ceilingHeight: 2.7 });
    expect(model.walls).toHaveLength(4);
    expect(model.openingCount).toBe(2);
    expect(model.floorAreaSqMeters).toBeCloseTo(12.0, 6);
    expect(model.floorPerimeterMeters).toBeCloseTo(14.0, 6);
    expect(model.floorCenterXZ.x).toBeCloseTo(2.0, 6);
    expect(model.floorCenterXZ.z).toBeCloseTo(1.5, 6);

    const northWall = model.walls.find((entry) => entry.id === "wall-north");
    const eastWall = model.walls.find((entry) => entry.id === "wall-east");
    const southWall = model.walls.find((entry) => entry.id === "wall-south");
    const westWall = model.walls.find((entry) => entry.id === "wall-west");

    expect(northWall?.length).toBeCloseTo(4.0, 6);
    expect(northWall?.rotationY).toBeCloseTo(0, 6);
    expect(northWall?.center).toEqual({ x: 2.0, y: 1.35, z: 0.0 });

    expect(eastWall?.length).toBeCloseTo(3.0, 6);
    expect(eastWall?.rotationY).toBeCloseTo(-Math.PI / 2, 6);
    expect(eastWall?.center).toEqual({ x: 4.0, y: 1.35, z: 1.5 });

    expect(southWall?.length).toBeCloseTo(4.0, 6);
    expect(southWall?.rotationY).toBeCloseTo(-Math.PI, 6);
    expect(southWall?.center).toEqual({ x: 2.0, y: 1.35, z: 3.0 });

    expect(westWall?.length).toBeCloseTo(3.0, 6);
    expect(westWall?.rotationY).toBeCloseTo(Math.PI / 2, 6);
    expect(westWall?.center).toEqual({ x: 0.0, y: 1.35, z: 1.5 });
  });

  it("scales width, depth, and ceiling height while preserving walls and valid openings", () => {
    const model = buildRoomPreviewModel({ width: 6.0, depth: 5.0, ceilingHeight: 3.2 });

    expect(model.walls).toHaveLength(4);
    expect(model.openingCount).toBe(2);
    expect(model.floorAreaSqMeters).toBeCloseTo(30.0, 6);
    expect(model.floorPerimeterMeters).toBeCloseTo(22.0, 6);
    expect(model.floorCenterXZ.x).toBeCloseTo(3.0, 6);
    expect(model.floorCenterXZ.z).toBeCloseTo(2.5, 6);

    const northWall = model.walls.find((entry) => entry.id === "wall-north");
    const eastWall = model.walls.find((entry) => entry.id === "wall-east");
    const southWall = model.walls.find((entry) => entry.id === "wall-south");
    const westWall = model.walls.find((entry) => entry.id === "wall-west");

    expect(northWall?.length).toBeCloseTo(6.0, 6);
    expect(northWall?.center.x).toBeCloseTo(3.0, 6);
    expect(northWall?.center.y).toBeCloseTo(1.6, 6);
    expect(northWall?.center.z).toBeCloseTo(0.0, 6);

    expect(eastWall?.length).toBeCloseTo(5.0, 6);
    expect(eastWall?.center.x).toBeCloseTo(6.0, 6);
    expect(eastWall?.center.z).toBeCloseTo(2.5, 6);

    expect(southWall?.length).toBeCloseTo(6.0, 6);
    expect(southWall?.center.z).toBeCloseTo(5.0, 6);

    expect(westWall?.length).toBeCloseTo(5.0, 6);
    expect(westWall?.center.x).toBeCloseTo(0.0, 6);

    // North window offsetAlongWall scales proportionally with wall length while keeping width at 1.5m.
    const windowMarker = northWall?.openingMarkers[0];
    expect(windowMarker?.width).toBeCloseTo(1.5, 6);
    expect(windowMarker?.offsetAlongWall).toBeCloseTo(1.875, 6);

    // Every scaled wall passes shared Zod domain invariants.
    for (const entry of model.walls) {
      expect(WallSchema.safeParse(entry.wall).success).toBe(true);
    }
    expect(
      RoomAreaSchema.safeParse({
        id: "room-study",
        floorId: "floor-0",
        name: model.roomName,
        category: "other",
        isOutdoor: false,
        boundary: model.floorBoundary,
        measurement: {
          sourceType: model.measurementSourceType,
          verifiedByUser: true,
          updatedAt: "2026-12-30T00:00:00.000Z",
        },
      }).success,
    ).toBe(true);
  });

  it("clamps dimensions and opening bounds cleanly at minimum allowed sizes", () => {
    const model = buildRoomPreviewModel({ width: 0.2, depth: 0.3, ceilingHeight: 0.5 });

    expect(model.dimensions).toEqual({
      width: ROOM_DIMENSION_LIMITS.minWidth,
      depth: ROOM_DIMENSION_LIMITS.minDepth,
      ceilingHeight: ROOM_DIMENSION_LIMITS.minHeight,
    });
    expect(model.walls).toHaveLength(4);
    expect(model.openingCount).toBe(2);

    for (const entry of model.walls) {
      expect(WallSchema.safeParse(entry.wall).success).toBe(true);
      for (const marker of entry.openingMarkers) {
        expect(marker.offsetAlongWall).toBeGreaterThanOrEqual(0);
        expect(marker.offsetAlongWall + marker.width).toBeLessThanOrEqual(entry.length + 1e-6);
        expect(marker.sillHeight + marker.height).toBeLessThanOrEqual(
          model.dimensions.ceilingHeight + 1e-6,
        );
      }
    }
  });
});
