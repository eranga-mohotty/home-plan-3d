import type { Point2D } from "@hometwin/shared-schemas";
import { EPSILON } from "./units.js";

export type GeometryErrorCode =
  | "ERR_VALIDATION"
  | "ERR_INVALID_GEOMETRY"
  | "ERR_CUT_EXCEEDS_STOCK";

export class GeometryError extends Error {
  readonly code: GeometryErrorCode;
  readonly field?: string;

  constructor(code: GeometryErrorCode, message: string, field?: string) {
    super(message);
    this.name = "GeometryError";
    this.code = code;
    this.field = field;
  }
}

export function wallLength(start: Point2D, end: Point2D): number {
  return Math.hypot(end.x - start.x, end.z - start.z);
}

export function wallAngleRad(start: Point2D, end: Point2D): number {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  if (Math.hypot(dx, dz) <= EPSILON) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      "Cannot compute angle of a zero-length wall",
      "endPoint",
    );
  }
  return Math.atan2(dz, dx);
}

/**
 * Right-handed Y-up rotation around +Y aligning local +X along the wall vector.
 * Positive rotation around +Y rotates +X toward -Z, so rotation.y = -atan2(dz, dx).
 */
export function wallThreeRotationY(start: Point2D, end: Point2D): number {
  const angle = wallAngleRad(start, end);
  return angle === 0 ? 0 : -angle;
}

export function polygonArea(vertices: readonly Point2D[]): number {
  if (vertices.length < 3) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      "Polygon must contain at least 3 vertices",
      "vertices",
    );
  }
  let twiceSignedArea = 0;
  for (let i = 0; i < vertices.length; i++) {
    const current = vertices[i];
    const next = vertices[(i + 1) % vertices.length];
    if (!current || !next) continue;
    twiceSignedArea += current.x * next.z - next.x * current.z;
  }
  return Math.abs(twiceSignedArea) / 2;
}

export function polygonPerimeter(vertices: readonly Point2D[]): number {
  if (vertices.length < 3) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      "Polygon must contain at least 3 vertices",
      "vertices",
    );
  }
  let total = 0;
  for (let i = 0; i < vertices.length; i++) {
    const current = vertices[i];
    const next = vertices[(i + 1) % vertices.length];
    if (!current || !next) continue;
    total += wallLength(current, next);
  }
  return total;
}
