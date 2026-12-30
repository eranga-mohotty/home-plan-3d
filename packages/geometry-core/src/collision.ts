import type {
  ClearanceEnvelope,
  Point2D,
  Point3D,
  RoomArea,
  SceneObject,
  Wall,
} from "@hometwin/shared-schemas";
import { GeometryError, polygonArea, wallLength } from "./polygon.js";
import { EPSILON, degToRad } from "./units.js";

export interface OBB3D {
  readonly id: string;
  readonly centerX: number;
  readonly centerZ: number;
  readonly halfWidth: number;
  readonly halfDepth: number;
  /** Unit vector in world XZ corresponding to local +X (width). */
  readonly axisX: Point2D;
  /** Unit vector in world XZ corresponding to local +Z (depth / front). */
  readonly axisZ: Point2D;
  readonly yMin: number;
  readonly yMax: number;
}

export interface OBBCollisionResult {
  readonly collides: boolean;
  readonly penetrationMeters: number;
  readonly verticalOverlapMeters: number;
}

export interface CollisionIssue {
  readonly entityAId: string;
  readonly entityBId: string;
  readonly entityAKind: "object";
  readonly entityBKind: "object" | "wall";
  readonly kind: "solid_overlap";
  readonly penetrationMeters: number;
  readonly verticalOverlapMeters: number;
  readonly detail: string;
}

export interface ClearanceIssue {
  readonly entityAId: string;
  readonly entityBId: string;
  readonly entityAKind: "object";
  readonly entityBKind: "object" | "wall";
  readonly kind: "clearance_violation";
  readonly penetrationMeters: number;
  readonly verticalOverlapMeters: number;
  readonly reason: string;
  readonly detail: string;
}

export interface ObjectCollisionsResult {
  readonly solidCollisions: CollisionIssue[];
  readonly clearanceViolations: ClearanceIssue[];
}

interface IndexedObjectOBB {
  readonly obj: SceneObject;
  readonly solidOBB: OBB3D;
  readonly clearanceOBB: OBB3D | null;
}

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

function assertFinite(value: number, label: string, field: string): void {
  if (!Number.isFinite(value)) {
    throw new GeometryError("ERR_INVALID_GEOMETRY", `${label} must be a finite number`, field);
  }
}

function assertPositiveDimension(value: number, label: string, field: string): void {
  if (!Number.isFinite(value) || value <= EPSILON) {
    throw new GeometryError("ERR_INVALID_GEOMETRY", `${label} must be a finite positive number`, field);
  }
}

function hasPositiveClearance(c: ClearanceEnvelope): boolean {
  return (
    c.frontMeters > EPSILON ||
    c.backMeters > EPSILON ||
    c.leftMeters > EPSILON ||
    c.rightMeters > EPSILON ||
    c.topMeters > EPSILON
  );
}

function assertValidClearance(c: ClearanceEnvelope): void {
  const fields: ReadonlyArray<[number, string]> = [
    [c.frontMeters, "clearance.frontMeters"],
    [c.backMeters, "clearance.backMeters"],
    [c.leftMeters, "clearance.leftMeters"],
    [c.rightMeters, "clearance.rightMeters"],
    [c.topMeters, "clearance.topMeters"],
  ];
  for (const [value, field] of fields) {
    if (!Number.isFinite(value) || value < 0) {
      throw new GeometryError("ERR_INVALID_GEOMETRY", `${field} must be a finite non-negative number`, field);
    }
  }
}

function projectHalfExtent(obb: OBB3D, axisX: number, axisZ: number): number {
  const projX = Math.abs(obb.axisX.x * axisX + obb.axisX.z * axisZ);
  const projZ = Math.abs(obb.axisZ.x * axisX + obb.axisZ.z * axisZ);
  return obb.halfWidth * projX + obb.halfDepth * projZ;
}

/**
 * Converts a SceneObject into a world-space 2D OBB (XZ plane) plus vertical Y interval.
 * `rotationDeg` is clockwise viewed from above (+Y down to -Y), so local +X maps to
 * `(cos(rad), sin(rad))` and local +Z (front) maps to `(-sin(rad), cos(rad))`.
 */
export function objectToOBB(obj: SceneObject, includeClearance = false): OBB3D {
  assertFinite(obj.position.x, "position.x", "position");
  assertFinite(obj.position.y, "position.y", "position");
  assertFinite(obj.position.z, "position.z", "position");
  assertFinite(obj.rotationDeg, "rotationDeg", "rotationDeg");
  assertPositiveDimension(obj.dimensions.width, "dimensions.width", "dimensions");
  assertPositiveDimension(obj.dimensions.height, "dimensions.height", "dimensions");
  assertPositiveDimension(obj.dimensions.depth, "dimensions.depth", "dimensions");

  const rad = degToRad(obj.rotationDeg);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const axisX: Point2D = { x: normalizeZero(cos), z: normalizeZero(sin) };
  const axisZ: Point2D = { x: normalizeZero(-sin), z: normalizeZero(cos) };

  const clearance = includeClearance ? obj.clearance : undefined;
  if (clearance !== undefined) assertValidClearance(clearance);

  const left = clearance?.leftMeters ?? 0;
  const right = clearance?.rightMeters ?? 0;
  const back = clearance?.backMeters ?? 0;
  const front = clearance?.frontMeters ?? 0;
  const top = clearance?.topMeters ?? 0;

  const localOffsetX = (right - left) / 2;
  const localOffsetZ = (front - back) / 2;

  return {
    id: obj.id,
    centerX: normalizeZero(obj.position.x + axisX.x * localOffsetX + axisZ.x * localOffsetZ),
    centerZ: normalizeZero(obj.position.z + axisX.z * localOffsetX + axisZ.z * localOffsetZ),
    halfWidth: (obj.dimensions.width + left + right) / 2,
    halfDepth: (obj.dimensions.depth + back + front) / 2,
    axisX,
    axisZ,
    yMin: normalizeZero(obj.position.y),
    yMax: normalizeZero(obj.position.y + obj.dimensions.height + top),
  };
}

/**
 * Converts a Wall segment into a world-space OBB aligned along startPoint -> endPoint.
 */
export function wallToOBB(wall: Wall, floorElevation = 0): OBB3D {
  assertFinite(wall.startPoint.x, "startPoint.x", "startPoint");
  assertFinite(wall.startPoint.z, "startPoint.z", "startPoint");
  assertFinite(wall.endPoint.x, "endPoint.x", "endPoint");
  assertFinite(wall.endPoint.z, "endPoint.z", "endPoint");
  assertFinite(floorElevation, "floorElevation", "floorElevation");
  assertPositiveDimension(wall.thickness, "thickness", "thickness");
  assertPositiveDimension(wall.height, "height", "height");

  const dx = wall.endPoint.x - wall.startPoint.x;
  const dz = wall.endPoint.z - wall.startPoint.z;
  const length = wallLength(wall.startPoint, wall.endPoint);
  if (!Number.isFinite(length) || length <= EPSILON) {
    throw new GeometryError("ERR_INVALID_GEOMETRY", `Wall "${wall.id}" length must be greater than zero`, "endPoint");
  }

  const ux = dx / length;
  const uz = dz / length;

  return {
    id: wall.id,
    centerX: normalizeZero((wall.startPoint.x + wall.endPoint.x) / 2),
    centerZ: normalizeZero((wall.startPoint.z + wall.endPoint.z) / 2),
    halfWidth: length / 2,
    halfDepth: wall.thickness / 2,
    axisX: { x: normalizeZero(ux), z: normalizeZero(uz) },
    axisZ: { x: normalizeZero(-uz), z: normalizeZero(ux) },
    yMin: normalizeZero(floorElevation),
    yMax: normalizeZero(floorElevation + wall.height),
  };
}

/**
 * Tests two OBBs using vertical interval overlap and 2D Separating Axis Theorem (SAT)
 * across the 4 edge normals. Exact flush contact within EPSILON is not a collision.
 */
export function checkOBBCollision(a: OBB3D, b: OBB3D): OBBCollisionResult {
  const verticalOverlap = Math.min(a.yMax, b.yMax) - Math.max(a.yMin, b.yMin);
  if (verticalOverlap <= EPSILON) {
    return { collides: false, penetrationMeters: 0, verticalOverlapMeters: 0 };
  }

  const dx = b.centerX - a.centerX;
  const dz = b.centerZ - a.centerZ;
  const axes: readonly Point2D[] = [a.axisX, a.axisZ, b.axisX, b.axisZ];

  let minOverlap = Infinity;
  for (const axis of axes) {
    const axisLength = Math.hypot(axis.x, axis.z);
    if (!Number.isFinite(axisLength) || axisLength <= EPSILON) {
      throw new GeometryError("ERR_INVALID_GEOMETRY", "OBB axis vector must be non-zero and finite", "axis");
    }
    const nx = axis.x / axisLength;
    const nz = axis.z / axisLength;
    const centerDistance = Math.abs(dx * nx + dz * nz);
    const overlap = projectHalfExtent(a, nx, nz) + projectHalfExtent(b, nx, nz) - centerDistance;

    if (overlap <= EPSILON) {
      return { collides: false, penetrationMeters: 0, verticalOverlapMeters: verticalOverlap };
    }
    if (overlap < minOverlap) minOverlap = overlap;
  }

  return { collides: true, penetrationMeters: minOverlap, verticalOverlapMeters: verticalOverlap };
}

function maybeRecordClearance(
  target: ClearanceIssue[],
  owner: IndexedObjectOBB,
  intruderId: string,
  intruderKind: "object" | "wall",
  intruderOBB: OBB3D,
): void {
  if (owner.clearanceOBB === null || owner.obj.clearance === undefined) return;
  const hit = checkOBBCollision(owner.clearanceOBB, intruderOBB);
  if (!hit.collides) return;
  target.push({
    entityAId: owner.obj.id,
    entityBId: intruderId,
    entityAKind: "object",
    entityBKind: intruderKind,
    kind: "clearance_violation",
    penetrationMeters: hit.penetrationMeters,
    verticalOverlapMeters: hit.verticalOverlapMeters,
    reason: owner.obj.clearance.reason,
    detail: `${intruderKind} "${intruderId}" violates clearance of "${owner.obj.id}" (${owner.obj.clearance.reason}) by ${hit.penetrationMeters.toFixed(3)} m`,
  });
}

function recordPairIssues(
  result: ObjectCollisionsResult,
  entryA: IndexedObjectOBB,
  entryBId: string,
  entryBKind: "object" | "wall",
  entryBSolid: OBB3D,
  entryB?: IndexedObjectOBB,
): void {
  const hit = checkOBBCollision(entryA.solidOBB, entryBSolid);
  if (hit.collides) {
    result.solidCollisions.push({
      entityAId: entryA.obj.id,
      entityBId: entryBId,
      entityAKind: "object",
      entityBKind: entryBKind,
      kind: "solid_overlap",
      penetrationMeters: hit.penetrationMeters,
      verticalOverlapMeters: hit.verticalOverlapMeters,
      detail: `object "${entryA.obj.id}" overlaps ${entryBKind} "${entryBId}" by ${hit.penetrationMeters.toFixed(3)} m`,
    });
    return;
  }
  maybeRecordClearance(result.clearanceViolations, entryA, entryBId, entryBKind, entryBSolid);
  if (entryB !== undefined) {
    maybeRecordClearance(result.clearanceViolations, entryB, entryA.obj.id, "object", entryA.solidOBB);
  }
}

/**
 * Checks pairwise solid collisions and clearance-envelope violations among scene objects
 * and optional walls (placed at `floorElevation`, defaulting to 0 m). Clearances are tested
 * against solid volumes only, and solid-colliding pairs are omitted from `clearanceViolations`.
 */
export function checkObjectCollisions(
  objects: readonly SceneObject[],
  walls: readonly Wall[] = [],
  floorElevation = 0,
): ObjectCollisionsResult {
  const result: ObjectCollisionsResult = { solidCollisions: [], clearanceViolations: [] };
  const entries: IndexedObjectOBB[] = objects.map((obj) => ({
    obj,
    solidOBB: objectToOBB(obj, false),
    clearanceOBB: obj.clearance !== undefined && hasPositiveClearance(obj.clearance) ? objectToOBB(obj, true) : null,
  }));
  const wallOBBs = walls.map((wall) => wallToOBB(wall, floorElevation));

  for (let i = 0; i < entries.length; i++) {
    const entryA = entries[i];
    if (!entryA) continue;
    for (let j = i + 1; j < entries.length; j++) {
      const entryB = entries[j];
      if (!entryB) continue;
      recordPairIssues(result, entryA, entryB.obj.id, "object", entryB.solidOBB, entryB);
    }
    for (const wallOBB of wallOBBs) {
      recordPairIssues(result, entryA, wallOBB.id, "wall", wallOBB);
    }
  }
  return result;
}

/**
 * Computes Euclidean distance in meters between two 2D ({ x, z }) or 3D ({ x, y, z }) points.
 */
export function measureDistance(a: Point2D | Point3D, b: Point2D | Point3D): number {
  const ay = "y" in a ? a.y : 0;
  const by = "y" in b ? b.y : 0;
  assertFinite(a.x, "a.x", "a");
  assertFinite(ay, "a.y", "a");
  assertFinite(a.z, "a.z", "a");
  assertFinite(b.x, "b.x", "b");
  assertFinite(by, "b.y", "b");
  assertFinite(b.z, "b.z", "b");
  return Math.hypot(b.x - a.x, by - ay, b.z - a.z);
}

/**
 * Sums the shoelace polygon area (m²) across all provided rooms/areas.
 */
export function computeFloorNetArea(rooms: readonly RoomArea[]): number {
  return rooms.reduce((sum, room) => sum + polygonArea(room.boundary), 0);
}
