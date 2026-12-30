import type { PixelPoint, Point2D } from "@hometwin/shared-schemas";
import { GeometryError, wallLength } from "./polygon.js";
import { EPSILON } from "./units.js";

export interface CalibrationScale {
  readonly metersPerPixel: number;
}

export interface CalibrationResult extends CalibrationScale {
  readonly id?: string;
  readonly pixelA: PixelPoint;
  readonly pixelB: PixelPoint;
  readonly knownDistanceMeters: number;
  readonly pixelDistance: number;
}

const DEFAULT_ORIGIN_PIXEL: PixelPoint = { u: 0, v: 0 };

function assertFinitePixel(pixel: PixelPoint, field: string): void {
  if (!Number.isFinite(pixel.u) || !Number.isFinite(pixel.v)) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      `${field} coordinates must be finite numbers`,
      field,
    );
  }
}

function assertFinitePoint2D(point: Point2D, field: string): void {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      `${field} coordinates must be finite numbers`,
      field,
    );
  }
}

function assertValidMetersPerPixel(calibration: CalibrationScale): number {
  const { metersPerPixel } = calibration;
  if (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0) {
    throw new GeometryError(
      "ERR_VALIDATION",
      "Calibration metersPerPixel must be a finite positive number",
      "metersPerPixel",
    );
  }
  return metersPerPixel;
}

/**
 * Computes validated linear scale calibration from two distinct pixel points
 * and their known real-world distance in meters.
 */
export function computeCalibration(
  pixelA: PixelPoint,
  pixelB: PixelPoint,
  knownDistanceMeters: number,
  id?: string,
): CalibrationResult {
  if (!Number.isFinite(knownDistanceMeters) || knownDistanceMeters <= 0) {
    throw new GeometryError(
      "ERR_VALIDATION",
      "knownDistanceMeters must be a finite positive number",
      "knownDistanceMeters",
    );
  }
  assertFinitePixel(pixelA, "pixelA");
  assertFinitePixel(pixelB, "pixelB");

  const pixelDistance = Math.hypot(pixelB.u - pixelA.u, pixelB.v - pixelA.v);
  if (!Number.isFinite(pixelDistance) || pixelDistance <= EPSILON) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      "Calibration points pixelA and pixelB must be distinct",
      "pixelB",
    );
  }

  const metersPerPixel = knownDistanceMeters / pixelDistance;
  if (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0) {
    throw new GeometryError(
      "ERR_VALIDATION",
      "Computed metersPerPixel must be a finite positive number",
      "metersPerPixel",
    );
  }

  const result: CalibrationResult = {
    pixelA: { u: pixelA.u, v: pixelA.v },
    pixelB: { u: pixelB.u, v: pixelB.v },
    knownDistanceMeters,
    pixelDistance,
    metersPerPixel,
  };
  return id === undefined ? result : { ...result, id };
}

/**
 * Maps a 2D floor-plan pixel { u, v } (+u right, +v down) to world { x, z }
 * meters (+X plan right, +Z plan down). Defaults originPixel to { u: 0, v: 0 }.
 */
export function pixelToWorld(
  pixel: PixelPoint,
  calibration: CalibrationScale,
  originPixel: PixelPoint = DEFAULT_ORIGIN_PIXEL,
): Point2D {
  const metersPerPixel = assertValidMetersPerPixel(calibration);
  assertFinitePixel(pixel, "pixel");
  assertFinitePixel(originPixel, "originPixel");

  const x = (pixel.u - originPixel.u) * metersPerPixel;
  const z = (pixel.v - originPixel.v) * metersPerPixel;
  return {
    x: x === 0 ? 0 : x,
    z: z === 0 ? 0 : z,
  };
}

/**
 * Exact inverse of pixelToWorld: maps world { x, z } meters back to floor-plan
 * pixel { u, v }. Defaults originPixel to { u: 0, v: 0 }.
 */
export function worldToPixel(
  world: Point2D,
  calibration: CalibrationScale,
  originPixel: PixelPoint = DEFAULT_ORIGIN_PIXEL,
): PixelPoint {
  const metersPerPixel = assertValidMetersPerPixel(calibration);
  assertFinitePoint2D(world, "world");
  assertFinitePixel(originPixel, "originPixel");

  const u = originPixel.u + world.x / metersPerPixel;
  const v = originPixel.v + world.z / metersPerPixel;
  return {
    u: u === 0 ? 0 : u,
    v: v === 0 ? 0 : v,
  };
}

export function distanceMeters(a: Point2D, b: Point2D): number {
  return wallLength(a, b);
}
