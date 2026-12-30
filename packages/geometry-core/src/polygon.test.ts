import { describe, expect, it } from "vitest";
import rectRoomSample from "../../../samples/rect-room.hometwin.json";
import {
  EPSILON,
  GeometryError,
  polygonArea,
  polygonPerimeter,
  wallAngleRad,
  wallLength,
  wallThreeRotationY,
} from "./index.js";

const TOLERANCE_DIGITS = 6; // matches 1e-6 tolerance in docs/TEST_FIXTURES_SPEC.md

describe("polygonArea and polygonPerimeter (TEST_FIXTURES_SPEC Section 2)", () => {
  it("computes simple 4m x 3m rectangle independent of winding order", () => {
    const cw = [
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 3 },
      { x: 0, z: 3 },
    ];
    const ccw = [...cw].reverse();

    expect(polygonArea(cw)).toBeCloseTo(12.0, TOLERANCE_DIGITS);
    expect(polygonArea(ccw)).toBeCloseTo(12.0, TOLERANCE_DIGITS);
    expect(polygonPerimeter(cw)).toBeCloseTo(14.0, TOLERANCE_DIGITS);
    expect(polygonPerimeter(ccw)).toBeCloseTo(14.0, TOLERANCE_DIGITS);
  });

  it("computes concave L-shaped room area and perimeter", () => {
    const lShape = [
      { x: 0, z: 0 },
      { x: 6, z: 0 },
      { x: 6, z: 2 },
      { x: 2, z: 2 },
      { x: 2, z: 5 },
      { x: 0, z: 5 },
    ];
    const reversed = [...lShape].reverse();

    expect(polygonArea(lShape)).toBeCloseTo(18.0, TOLERANCE_DIGITS);
    expect(polygonArea(reversed)).toBeCloseTo(18.0, TOLERANCE_DIGITS);
    expect(polygonPerimeter(lShape)).toBeCloseTo(22.0, TOLERANCE_DIGITS);
    expect(polygonPerimeter(reversed)).toBeCloseTo(22.0, TOLERANCE_DIGITS);
  });

  it("throws GeometryError(ERR_INVALID_GEOMETRY) when fewer than 3 vertices", () => {
    const twoPoints = [
      { x: 0, z: 0 },
      { x: 4, z: 0 },
    ];
    expect(() => polygonArea(twoPoints)).toThrow(GeometryError);
    expect(() => polygonPerimeter(twoPoints)).toThrow(GeometryError);
    try {
      polygonArea(twoPoints);
    } catch (error) {
      expect(error).toBeInstanceOf(GeometryError);
      expect((error as GeometryError).code).toBe("ERR_INVALID_GEOMETRY");
    }
  });
});

describe("wallLength, wallAngleRad, and wallThreeRotationY", () => {
  it("matches exact angle vectors from TEST_FIXTURES_SPEC Section 2", () => {
    expect(wallLength({ x: 0, z: 0 }, { x: 4, z: 0 })).toBeCloseTo(4.0, TOLERANCE_DIGITS);
    expect(wallAngleRad({ x: 0, z: 0 }, { x: 4, z: 0 })).toBeCloseTo(0, TOLERANCE_DIGITS);
    expect(wallThreeRotationY({ x: 0, z: 0 }, { x: 4, z: 0 })).toBe(0);

    expect(wallLength({ x: 0, z: 0 }, { x: 0, z: 3 })).toBeCloseTo(3.0, TOLERANCE_DIGITS);
    expect(wallAngleRad({ x: 0, z: 0 }, { x: 0, z: 3 })).toBeCloseTo(Math.PI / 2, TOLERANCE_DIGITS);
    expect(wallThreeRotationY({ x: 0, z: 0 }, { x: 0, z: 3 })).toBeCloseTo(-Math.PI / 2, TOLERANCE_DIGITS);

    expect(wallLength({ x: 4, z: 3 }, { x: 0, z: 3 })).toBeCloseTo(4.0, TOLERANCE_DIGITS);
    expect(wallAngleRad({ x: 4, z: 3 }, { x: 0, z: 3 })).toBeCloseTo(Math.PI, TOLERANCE_DIGITS);
    expect(wallThreeRotationY({ x: 4, z: 3 }, { x: 0, z: 3 })).toBeCloseTo(-Math.PI, TOLERANCE_DIGITS);
  });

  it("aligns local +X onto normalized wall vector under Three.js Y-up rotation", () => {
    const cases = [
      { start: { x: 0, z: 0 }, end: { x: 4, z: 0 } },
      { start: { x: 0, z: 0 }, end: { x: 0, z: 3 } },
      { start: { x: 4, z: 3 }, end: { x: 0, z: 3 } },
      { start: { x: 0, z: 3 }, end: { x: 0, z: 0 } },
      { start: { x: 1, z: 2 }, end: { x: 4, z: 6 } },
      { start: { x: 4, z: 6 }, end: { x: 1, z: 2 } },
    ];

    for (const { start, end } of cases) {
      const length = wallLength(start, end);
      const ry = wallThreeRotationY(start, end);
      // Rotating +X=(1,0,0) by ry around +Y yields (cos(ry), 0, -sin(ry))
      const rotatedX = Math.cos(ry);
      const rotatedZ = -Math.sin(ry);
      expect(Math.abs(rotatedX - (end.x - start.x) / length)).toBeLessThan(EPSILON);
      expect(Math.abs(rotatedZ - (end.z - start.z) / length)).toBeLessThan(EPSILON);
    }
  });

  it("rejects zero-length walls for angle calculation", () => {
    expect(wallLength({ x: 2, z: 3 }, { x: 2, z: 3 })).toBe(0);
    expect(() => wallAngleRad({ x: 2, z: 3 }, { x: 2, z: 3 })).toThrow(GeometryError);
    expect(() => wallThreeRotationY({ x: 2, z: 3 }, { x: 2, z: 3 })).toThrow(GeometryError);
  });
});

describe("samples/rect-room.hometwin.json geometry checks", () => {
  it("computes exact room area, perimeter, wall lengths, and angles", () => {
    const snapshot = rectRoomSample.scenarios[0]?.snapshot;
    expect(snapshot).toBeDefined();
    if (!snapshot) return;

    const room = snapshot.rooms[0];
    expect(room).toBeDefined();
    if (!room) return;

    expect(polygonArea(room.boundary)).toBeCloseTo(12.0, TOLERANCE_DIGITS);
    expect(polygonPerimeter(room.boundary)).toBeCloseTo(14.0, TOLERANCE_DIGITS);

    const byId = new Map(snapshot.walls.map((w) => [w.id, w]));
    const north = byId.get("wall-north");
    const east = byId.get("wall-east");
    const south = byId.get("wall-south");
    const west = byId.get("wall-west");

    expect(north && wallLength(north.startPoint, north.endPoint)).toBeCloseTo(4.0, TOLERANCE_DIGITS);
    expect(north && wallThreeRotationY(north.startPoint, north.endPoint)).toBeCloseTo(0, TOLERANCE_DIGITS);
    expect(east && wallLength(east.startPoint, east.endPoint)).toBeCloseTo(3.0, TOLERANCE_DIGITS);
    expect(east && wallThreeRotationY(east.startPoint, east.endPoint)).toBeCloseTo(-Math.PI / 2, TOLERANCE_DIGITS);
    expect(south && wallLength(south.startPoint, south.endPoint)).toBeCloseTo(4.0, TOLERANCE_DIGITS);
    expect(south && wallThreeRotationY(south.startPoint, south.endPoint)).toBeCloseTo(-Math.PI, TOLERANCE_DIGITS);
    expect(west && wallLength(west.startPoint, west.endPoint)).toBeCloseTo(3.0, TOLERANCE_DIGITS);
    expect(west && wallThreeRotationY(west.startPoint, west.endPoint)).toBeCloseTo(Math.PI / 2, TOLERANCE_DIGITS);
  });
});
