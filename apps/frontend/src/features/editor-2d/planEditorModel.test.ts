import { wallLength } from "@hometwin/geometry-core";
import { FloorSchema, RoomAreaSchema, SceneObjectSchema, WallSchema, type Wall } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import rawRectRoom from "../../../../../samples/rect-room.hometwin.json";
import {
  buildObjectViewData,
  buildRoomViewData,
  buildWallViewData,
  clientToWorldPoint,
  computeGridData,
  computePlanBounds,
  createWallFromPoints,
  formatArea,
  formatLength,
  minEditableWallLength,
  parseNumericLengthInput,
  type PlanFloorModel,
  resizeWallLength,
  snapDrawPoint,
  snapPointToEndpoints,
  snapPointToGrid,
  zoomViewBox,
} from "./planEditorModel";

function makeWall(start: { x: number; z: number }, end: { x: number; z: number }): Wall {
  return WallSchema.parse({
    id: "w-test",
    floorId: "floor-0",
    startPoint: start,
    endPoint: end,
    thickness: 0.15,
    height: 2.7,
    isExterior: false,
    openings: [],
    measurement: {
      sourceType: "measured",
      verifiedByUser: true,
      updatedAt: "2026-12-30T00:00:00.000Z",
    },
  });
}

function loadRectFloor(): PlanFloorModel {
  const snapshot = rawRectRoom.scenarios[0]?.snapshot;
  const floor = snapshot?.floors[0];
  if (!snapshot || !floor) throw new Error("Missing sample snapshot");
  return {
    floor: FloorSchema.parse(floor),
    rooms: snapshot.rooms.map((r) => RoomAreaSchema.parse(r)),
    walls: snapshot.walls.map((w) => WallSchema.parse(w)),
    objects: snapshot.objects.map((o) => SceneObjectSchema.parse(o)),
  };
}

describe("planEditorModel", () => {
  it("snaps points to the metric grid and handles zero/negative values", () => {
    expect(snapPointToGrid({ x: 1.24, z: 2.76 }, 0.5)).toEqual({ x: 1, z: 3 });
    expect(snapPointToGrid({ x: -0.1, z: 0.26 }, 0.5)).toEqual({ x: 0, z: 0.5 });
    expect(snapPointToGrid({ x: 1.23, z: 4.56 }, 0)).toEqual({ x: 1.23, z: 4.56 });
  });

  it("snaps points to the nearest wall endpoint within threshold", () => {
    const floor = loadRectFloor();
    expect(snapPointToEndpoints({ x: 3.92, z: 0.05 }, floor.walls, 0.2)).toEqual({ x: 4, z: 0 });
    expect(snapPointToEndpoints({ x: 2.0, z: 1.5 }, floor.walls, 0.2)).toEqual({ x: 2.0, z: 1.5 });
    expect(snapDrawPoint({ x: 3.92, z: 0.05 }, floor.walls, 0.5, 0.2).snappedTo).toBe("endpoint");
    expect(snapDrawPoint({ x: 2.1, z: 1.4 }, floor.walls, 0.5, 0.2)).toEqual({
      point: { x: 2, z: 1.5 },
      snappedTo: "grid",
    });
  });

  it("resizes wall length accurately along 0°, 90°, and diagonal directions", () => {
    const horizontal = resizeWallLength(makeWall({ x: 0, z: 0 }, { x: 4, z: 0 }), 5.5);
    expect(horizontal.startPoint).toEqual({ x: 0, z: 0 });
    expect(horizontal.endPoint.x).toBeCloseTo(5.5, 6);
    expect(horizontal.endPoint.z).toBeCloseTo(0, 6);
    expect(wallLength(horizontal.startPoint, horizontal.endPoint)).toBeCloseTo(5.5, 6);

    const vertical = resizeWallLength(makeWall({ x: 2, z: 1 }, { x: 2, z: 4 }), 6.0);
    expect(vertical.endPoint.x).toBeCloseTo(2, 6);
    expect(vertical.endPoint.z).toBeCloseTo(7, 6);
    expect(wallLength(vertical.startPoint, vertical.endPoint)).toBeCloseTo(6.0, 6);

    const diagonal = resizeWallLength(makeWall({ x: 1, z: 1 }, { x: 4, z: 5 }), 10.0);
    expect(diagonal.endPoint.x).toBeCloseTo(7, 6);
    expect(diagonal.endPoint.z).toBeCloseTo(9, 6);
    expect(wallLength(diagonal.startPoint, diagonal.endPoint)).toBeCloseTo(10.0, 6);
  });

  it("leaves wall unchanged when resizing below minimum length or non-finite", () => {
    const wall = makeWall({ x: 0, z: 0 }, { x: 4, z: 0 });
    expect(resizeWallLength(wall, 0.04)).toBe(wall);
    expect(resizeWallLength(wall, Number.NaN)).toBe(wall);
  });

  it("computes minimum editable length respecting existing openings", () => {
    const floor = loadRectFloor();
    const north = floor.walls.find((w) => w.id === "wall-north");
    if (!north) throw new Error("Missing north wall");
    // Window offset 1.25 + width 1.5 = 2.75m
    expect(minEditableWallLength(north)).toBeCloseTo(2.75, 6);
  });

  it("formats lengths and areas in metric and imperial without magic drift", () => {
    expect(formatLength(4, "metric")).toBe("4.00 m");
    expect(formatLength(0.3048, "imperial")).toBe("1.00 ft");
    expect(formatArea(12, "metric")).toBe("12.00 m²");
    expect(formatArea(0.3048 * 0.3048 * 10, "imperial")).toBe("10.00 ft²");
    expect(parseNumericLengthInput("10", "imperial")).toBeCloseTo(3.048, 6);
    expect(parseNumericLengthInput("5.5", "metric")).toBeCloseTo(5.5, 6);
    expect(parseNumericLengthInput("", "metric")).toBeNull();
  });

  it("computes plan bounds covering walls, rooms, and rotated objects with padding", () => {
    const floor = loadRectFloor();
    const bounds = computePlanBounds(floor, 1.0);
    // Exterior north/west walls have thickness 0.2m => half-thickness 0.1m extends past 0..4 and 0..3
    expect(bounds.minX).toBeCloseTo(-1.1, 6);
    expect(bounds.minZ).toBeCloseTo(-1.1, 6);
    expect(bounds.maxX).toBeCloseTo(5.1, 6);
    expect(bounds.maxZ).toBeCloseTo(4.1, 6);
    expect(bounds.width).toBeCloseTo(6.2, 6);
    expect(bounds.height).toBeCloseTo(5.2, 6);

    const rotatedObj = SceneObjectSchema.parse({
      ...floor.objects[0],
      id: "obj-wide-rot",
      position: { x: 4.0, y: 0, z: 1.5 },
      dimensions: { width: 4.0, height: 1.0, depth: 0.4 },
      rotationDeg: 90,
    });
    const objBounds = computePlanBounds({ floor: floor.floor, rooms: [], walls: [], objects: [rotatedObj] }, 0);
    // Rotated 90 deg: depth 0.4 spans X (±0.2), width 4.0 spans Z (±2.0)
    expect(objBounds.minX).toBeCloseTo(3.8, 6);
    expect(objBounds.maxX).toBeCloseTo(4.2, 6);
    expect(objBounds.minZ).toBeCloseTo(-0.5, 6);
    expect(objBounds.maxZ).toBeCloseTo(3.5, 6);

    const emptyBounds = computePlanBounds({ floor: floor.floor, rooms: [], walls: [], objects: [] });
    expect(emptyBounds.width).toBeGreaterThan(0);
    expect(emptyBounds.height).toBeGreaterThan(0);
  });

  it("builds room, wall opening, object, grid, and viewBox interaction data", () => {
    const floor = loadRectFloor();
    const rooms = buildRoomViewData(floor.rooms, "metric");
    expect(rooms[0]?.areaSqM).toBeCloseTo(12, 6);
    expect(rooms[0]?.areaLabel).toBe("12.00 m²");
    expect(rooms[0]?.centroid.x).toBeCloseTo(2, 6);
    expect(rooms[0]?.centroid.z).toBeCloseTo(1.5, 6);

    const walls = buildWallViewData(floor.walls, "metric");
    const south = walls.find((w) => w.id === "wall-south");
    expect(south?.openings[0]?.doorArcPath).toContain("A 0.9 0.9 0 0 1");
    const north = walls.find((w) => w.id === "wall-north");
    expect(north?.openings[0]?.outerLineA).toBeDefined();
    expect(north?.openings[0]?.outerLineB).toBeDefined();

    const objects = buildObjectViewData(floor.objects);
    expect(objects.find((o) => o.id === "obj-bookshelf-1")?.rotationDeg).toBe(90);

    const viewBox = { minX: -1, minZ: -1, width: 6, height: 5 };
    const world = clientToWorldPoint(300, 250, { left: 0, top: 0, width: 600, height: 500 }, viewBox);
    expect(world.x).toBeCloseTo(2, 6);
    expect(world.z).toBeCloseTo(1.5, 6);

    const zoomed = zoomViewBox(viewBox, world, 0.5);
    expect(zoomed.width).toBeCloseTo(3, 6);

    const metricGrid = computeGridData(viewBox, "metric");
    expect(metricGrid.minorStep).toBeCloseTo(0.5, 6);
    const imperialGrid = computeGridData(viewBox, "imperial");
    expect(imperialGrid.minorStep).toBeCloseTo(0.3048, 6);

    const created = createWallFromPoints("floor-0", { x: 0, z: 0 }, { x: 2, z: 0 }, 2.7, "wall-new");
    expect(created?.measurement.sourceType).toBe("assumed");
    expect(created?.thickness).toBe(0.15);
    expect(created?.height).toBe(2.7);
    expect(createWallFromPoints("floor-0", { x: 0, z: 0 }, { x: 0.01, z: 0 }, 2.7)).toBeNull();
  });
});
