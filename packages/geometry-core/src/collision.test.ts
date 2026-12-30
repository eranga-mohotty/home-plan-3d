import { describe, expect, it } from "vitest";
import {
  ModelSnapshotSchema,
  type ClearanceEnvelope,
  type MeasurementMetadata,
  type SceneObject,
  type Wall,
} from "@hometwin/shared-schemas";
import poolPatioSample from "../../../samples/pool-patio.hometwin.json";
import {
  checkOBBCollision,
  checkObjectCollisions,
  computeFloorNetArea,
  measureDistance,
  objectToOBB,
  wallToOBB,
} from "./collision.js";
import { GeometryError } from "./polygon.js";
import { EPSILON } from "./units.js";

const TOLERANCE_DIGITS = 6; // matches 1e-6 tolerance in docs/TEST_FIXTURES_SPEC.md

const MEASURED: MeasurementMetadata = {
  sourceType: "measured",
  verifiedByUser: true,
  updatedAt: "2026-12-30T00:00:00.000Z",
};

function makeBox(
  id: string,
  position: { x: number; y: number; z: number },
  dimensions: { width: number; height: number; depth: number },
  rotationDeg = 0,
  clearance?: ClearanceEnvelope,
): SceneObject {
  return {
    id,
    floorId: "floor-ground",
    parentAreaId: null,
    name: id,
    category: "furniture",
    geometryType: "box",
    position,
    rotationDeg,
    dimensions,
    castsShadow: true,
    status: "existing",
    clearance,
    measurement: MEASURED,
  };
}

function makeWall(
  id: string,
  startPoint: { x: number; z: number },
  endPoint: { x: number; z: number },
  thickness = 0.2,
  height = 2.7,
): Wall {
  return {
    id,
    floorId: "floor-ground",
    startPoint,
    endPoint,
    thickness,
    height,
    isExterior: true,
    openings: [],
    measurement: MEASURED,
  };
}

describe("OBB SAT collision vectors (TEST_FIXTURES_SPEC Section 4)", () => {
  it("1. detects axis-aligned overlap of 0.5 m along X", () => {
    const a = objectToOBB(makeBox("a", { x: 1, y: 0, z: 1 }, { width: 2, height: 1, depth: 2 }));
    const b = objectToOBB(makeBox("b", { x: 2.5, y: 0, z: 1 }, { width: 2, height: 1, depth: 2 }));

    const result = checkOBBCollision(a, b);
    expect(result.collides).toBe(true);
    expect(result.penetrationMeters).toBeCloseTo(0.5, TOLERANCE_DIGITS);
    expect(result.verticalOverlapMeters).toBeCloseTo(1.0, TOLERANCE_DIGITS);
  });

  it("2. treats exact flush contact (and sub-EPSILON contact) as NOT colliding", () => {
    const a = objectToOBB(makeBox("a", { x: 1, y: 0, z: 1 }, { width: 2, height: 1, depth: 2 }));
    const b = objectToOBB(makeBox("b", { x: 3, y: 0, z: 1 }, { width: 2, height: 1, depth: 2 }));
    expect(checkOBBCollision(a, b).collides).toBe(false);
    expect(checkOBBCollision(a, b).penetrationMeters).toBe(0);

    const c = objectToOBB(
      makeBox("c", { x: 3 - EPSILON * 0.5, y: 0, z: 1 }, { width: 2, height: 1, depth: 2 }),
    );
    expect(checkOBBCollision(a, c).collides).toBe(false);

    const topFlush = objectToOBB(makeBox("top", { x: 1, y: 1, z: 1 }, { width: 2, height: 1, depth: 2 }));
    expect(checkOBBCollision(a, topFlush).collides).toBe(false);
    expect(checkOBBCollision(a, topFlush).verticalOverlapMeters).toBe(0);
  });

  it("3. treats vertically separated boxes (counter vs pergola beam) as NOT colliding", () => {
    const counter = objectToOBB(
      makeBox("counter", { x: 1, y: 0, z: 1 }, { width: 2, height: 0.9, depth: 0.75 }),
    );
    const beam = objectToOBB(
      makeBox("beam", { x: 1, y: 2.4, z: 1 }, { width: 2, height: 0.2, depth: 0.2 }),
    );

    const result = checkOBBCollision(counter, beam);
    expect(result.collides).toBe(false);
    expect(result.penetrationMeters).toBe(0);
    expect(result.verticalOverlapMeters).toBe(0);
  });

  it("4. detects 45-degree rotated cube corner SAT overlap at 1.2 m and clears at 1.25 m", () => {
    const rotated = objectToOBB(makeBox("rot", { x: 0, y: 0, z: 0 }, { width: 1, height: 1, depth: 1 }, 45));
    const closeCube = objectToOBB(makeBox("close", { x: 1.2, y: 0, z: 0 }, { width: 1, height: 1, depth: 1 }, 0));
    const clearCube = objectToOBB(makeBox("clear", { x: 1.25, y: 0, z: 0 }, { width: 1, height: 1, depth: 1 }, 0));

    const closeHit = checkOBBCollision(rotated, closeCube);
    expect(closeHit.collides).toBe(true);
    expect(closeHit.penetrationMeters).toBeCloseTo(Math.SQRT1_2 + 0.5 - 1.2, TOLERANCE_DIGITS);

    const clearHit = checkOBBCollision(rotated, clearCube);
    expect(clearHit.collides).toBe(false);
    expect(clearHit.penetrationMeters).toBe(0);
  });

  it("5. flags clearance violation of 0.25 m without reporting solid collision", () => {
    const counter = makeBox(
      "counter",
      { x: 1, y: 0, z: 0.375 },
      { width: 2.0, height: 0.9, depth: 0.75 },
      0,
      {
        frontMeters: 1.0,
        backMeters: 0,
        leftMeters: 0,
        rightMeters: 0,
        topMeters: 0,
        reason: "Walking path in front of counter",
      },
    );
    // Table depth 0.8 centered at z = 1.9 places its nearest edge at z = 1.5
    const table = makeBox("table", { x: 1, y: 0, z: 1.9 }, { width: 1.2, height: 0.75, depth: 0.8 });

    const { solidCollisions, clearanceViolations } = checkObjectCollisions([counter, table]);
    expect(solidCollisions).toHaveLength(0);
    expect(clearanceViolations).toHaveLength(1);
    const issue = clearanceViolations[0];
    expect(issue?.entityAId).toBe("counter");
    expect(issue?.entityBId).toBe("table");
    expect(issue?.kind).toBe("clearance_violation");
    expect(issue?.reason).toBe("Walking path in front of counter");
    expect(issue?.penetrationMeters).toBeCloseTo(0.25, TOLERANCE_DIGITS);
  });
});

describe("rotated clearance envelopes, walls, and edge cases", () => {
  it("rotates asymmetric clearance offsets using clockwise plan convention", () => {
    // rotationDeg = 90 CW: local +X -> world +Z, local +Z (front) -> world -X
    const obj = makeBox(
      "unit",
      { x: 5, y: 0, z: 5 },
      { width: 2, height: 1, depth: 1 },
      90,
      {
        frontMeters: 1.0,
        backMeters: 0.2,
        leftMeters: 0.3,
        rightMeters: 0.5,
        topMeters: 0.4,
        reason: "Service access",
      },
    );
    const obb = objectToOBB(obj, true);
    // World X span comes from local Z: [-0.5 - 1.0, +0.5 + 0.2] relative to x=5 => [3.5, 5.7]
    expect(obb.centerX).toBeCloseTo(4.6, TOLERANCE_DIGITS);
    expect(obb.halfDepth).toBeCloseTo(1.1, TOLERANCE_DIGITS);
    // World Z span comes from local X: [-1.0 - 0.3, +1.0 + 0.5] relative to z=5 => [3.7, 6.5]
    expect(obb.centerZ).toBeCloseTo(5.1, TOLERANCE_DIGITS);
    expect(obb.halfWidth).toBeCloseTo(1.4, TOLERANCE_DIGITS);
    expect(obb.yMin).toBeCloseTo(0, TOLERANCE_DIGITS);
    expect(obb.yMax).toBeCloseTo(1.4, TOLERANCE_DIGITS);
  });

  it("detects top clearance violation and avoids duplicating solid collisions", () => {
    const stove = makeBox(
      "stove",
      { x: 0, y: 0, z: 0 },
      { width: 0.8, height: 0.9, depth: 0.6 },
      0,
      { frontMeters: 0, backMeters: 0, leftMeters: 0, rightMeters: 0, topMeters: 0.8, reason: "Overhead hood clearance" },
    );
    const lowShelf = makeBox("shelf", { x: 0, y: 1.5, z: 0 }, { width: 0.8, height: 0.3, depth: 0.4 });
    const resTop = checkObjectCollisions([stove, lowShelf]);
    expect(resTop.solidCollisions).toHaveLength(0);
    expect(resTop.clearanceViolations).toHaveLength(1);
    expect(resTop.clearanceViolations[0]?.verticalOverlapMeters).toBeCloseTo(0.2, TOLERANCE_DIGITS);

    const overlapping = makeBox("overlap", { x: 0.2, y: 0, z: 0 }, { width: 0.8, height: 0.9, depth: 0.6 });
    const resSolid = checkObjectCollisions([stove, overlapping]);
    expect(resSolid.solidCollisions).toHaveLength(1);
    expect(resSolid.clearanceViolations).toHaveLength(0);
  });

  it("does not flag shared clearance aisles between non-colliding objects", () => {
    const clearance: ClearanceEnvelope = {
      frontMeters: 0.8,
      backMeters: 0,
      leftMeters: 0,
      rightMeters: 0,
      topMeters: 0,
      reason: "Walking aisle",
    };
    const chairA = makeBox("chairA", { x: 0, y: 0, z: 0 }, { width: 0.6, height: 0.9, depth: 0.6 }, 0, clearance);
    const chairB = makeBox("chairB", { x: 0, y: 0, z: 1.8 }, { width: 0.6, height: 0.9, depth: 0.6 }, 180, clearance);
    const res = checkObjectCollisions([chairA, chairB]);
    expect(res.solidCollisions).toHaveLength(0);
    expect(res.clearanceViolations).toHaveLength(0);
  });

  it("detects object-vs-wall solid and clearance issues and respects floorElevation", () => {
    const diagWall = makeWall("wall-diag", { x: 0, z: 0 }, { x: 4, z: 4 }, 0.2, 2.5);
    const wallOBB = wallToOBB(diagWall, 3.0);
    expect(wallOBB.yMin).toBeCloseTo(3.0, TOLERANCE_DIGITS);
    expect(wallOBB.yMax).toBeCloseTo(5.5, TOLERANCE_DIGITS);

    const sofaOnGround = makeBox("sofa-g0", { x: 2, y: 0, z: 2 }, { width: 1.0, height: 0.9, depth: 1.0 });
    expect(checkObjectCollisions([sofaOnGround], [diagWall], 3.0).solidCollisions).toHaveLength(0);
    expect(checkObjectCollisions([sofaOnGround], [diagWall], 0.0).solidCollisions).toHaveLength(1);

    const northWall = makeWall("wall-n", { x: 0, z: 0 }, { x: 5, z: 0 }, 0.2, 2.7);
    const cabinet = makeBox(
      "cab",
      { x: 2.5, y: 0, z: 0.8 },
      { width: 1.0, height: 1.0, depth: 0.6 },
      0,
      { frontMeters: 0, backMeters: 0.5, leftMeters: 0, rightMeters: 0, topMeters: 0, reason: "Rear ventilation" },
    );
    // Wall z in [-0.1, 0.1], cabinet solid z in [0.5, 1.1], clearance z in [0.0, 1.1] => 0.1 m violation
    const res = checkObjectCollisions([cabinet], [northWall]);
    expect(res.solidCollisions).toHaveLength(0);
    expect(res.clearanceViolations).toHaveLength(1);
    expect(res.clearanceViolations[0]?.entityBId).toBe("wall-n");
    expect(res.clearanceViolations[0]?.entityBKind).toBe("wall");
    expect(res.clearanceViolations[0]?.penetrationMeters).toBeCloseTo(0.1, TOLERANCE_DIGITS);
  });

  it("throws GeometryError(ERR_INVALID_GEOMETRY) for invalid wall or object dimensions", () => {
    expect(() => wallToOBB(makeWall("zero", { x: 1, z: 1 }, { x: 1, z: 1 }))).toThrow(GeometryError);
    expect(() => objectToOBB(makeBox("bad", { x: 0, y: 0, z: 0 }, { width: 0, height: 1, depth: 1 }))).toThrow(
      GeometryError,
    );
    expect(() => measureDistance({ x: Number.NaN, z: 0 }, { x: 1, z: 0 })).toThrow(GeometryError);
  });
});

describe("measureDistance and computeFloorNetArea", () => {
  it("computes 2D, 3D, and mixed Euclidean distances accurately", () => {
    expect(measureDistance({ x: 0, z: 0 }, { x: 3, z: 4 })).toBeCloseTo(5.0, TOLERANCE_DIGITS);
    expect(measureDistance({ x: 1, y: 2, z: 3 }, { x: 3, y: 5, z: 9 })).toBeCloseTo(7.0, TOLERANCE_DIGITS);
    expect(measureDistance({ x: 0, z: 0 }, { x: 3, y: 4, z: 0 })).toBeCloseTo(5.0, TOLERANCE_DIGITS);
  });

  it("returns 0 for empty rooms list and sums room polygon areas", () => {
    expect(computeFloorNetArea([])).toBe(0);
  });
});

describe("samples/pool-patio.hometwin.json sanity check", () => {
  it("computes expected areas and detects only exact architectural wall abutments", () => {
    const rawSnapshot = poolPatioSample.scenarios[0]?.snapshot;
    expect(rawSnapshot).toBeDefined();
    const snapshot = ModelSnapshotSchema.parse(rawSnapshot);

    // Patio 6x4 (24 m2) + Pool Zone 7x5 (35 m2) = 59 m2
    expect(computeFloorNetArea(snapshot.rooms)).toBeCloseTo(59.0, TOLERANCE_DIGITS);

    // Objects alone should have zero solid collisions and zero clearance violations
    const objOnly = checkObjectCollisions(snapshot.objects);
    expect(objOnly.solidCollisions).toHaveLength(0);
    expect(objOnly.clearanceViolations).toHaveLength(0);

    // With wall-house-rear (z in [-0.125, 0.125]), fence corner and roof eave legitimately intersect it,
    // while pool clearance (z >= 0.2) and pergola (z >= 0.5) remain completely clear.
    const withWalls = checkObjectCollisions(snapshot.objects, snapshot.walls);
    const solidPairs = withWalls.solidCollisions.map((c) => `${c.entityAId}->${c.entityBId}`).sort();
    expect(solidPairs).toEqual(["obj-fence-west->wall-house-rear", "obj-house-eave->wall-house-rear"]);
    expect(withWalls.clearanceViolations).toHaveLength(0);
  });
});
