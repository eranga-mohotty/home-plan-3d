import {
  type CalibrationResult,
  computeCalibration,
  feetToMeters,
  pixelToWorld,
  worldToPixel,
} from "@hometwin/geometry-core";
import type {
  FloorPlanMimeType,
  FloorPlanReference,
  Opening,
  PixelPoint,
  Point2D,
  RoomArea,
  Wall,
} from "@hometwin/shared-schemas";
import type { FloorPlanExtractionCandidates } from "../../shared/api";
import type { PlanFloorModel } from "../editor-2d/planEditorModel";

export type CalibrationUnit = "m" | "cm" | "mm" | "ft" | "in";

export const CALIBRATION_UNITS: readonly CalibrationUnit[] = ["m", "cm", "mm", "ft", "in"];
export const DEFAULT_PREVIEW_METERS_PER_PIXEL = 0.02;
export const MAX_FLOOR_PLAN_BYTES = 25 * 1024 * 1024;

export interface FloorPlanDisplayScale {
  metersPerPixel: number;
  originPixel: PixelPoint;
  widthMeters: number;
  heightMeters: number;
  originWorldX: number;
  originWorldZ: number;
  isCalibrated: boolean;
}

export interface CalibrationPreview {
  result: CalibrationResult | null;
  knownDistanceMeters: number | null;
  error: string | null;
}

export interface FileValidationResult {
  mimeType: FloorPlanMimeType | null;
  error: string | null;
}

/**
 * Converts a positive length in m, cm, mm, ft, or in to meters.
 * Uses feetToMeters from @hometwin/geometry-core for imperial units.
 */
export function distanceInputToMeters(value: number, unit: CalibrationUnit): number | null {
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  switch (unit) {
    case "m":
      return value;
    case "cm":
      return value / 100;
    case "mm":
      return value / 1000;
    case "ft":
      return feetToMeters(value);
    case "in":
      return feetToMeters(value / 12);
  }
}

export function parseDistanceToMeters(raw: string, unit: CalibrationUnit): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const numeric = Number(trimmed);
  return distanceInputToMeters(numeric, unit);
}

/**
 * Computes world-space placement and scale for a floor-plan image.
 * Uncalibrated images render at previewMetersPerPixel anchored at origin { u: 0, v: 0 }
 * so worldPoint <-> pixel conversions match visual clicks identically.
 */
export function getFloorPlanDisplayScale(
  asset: FloorPlanReference,
  previewMetersPerPixel = DEFAULT_PREVIEW_METERS_PER_PIXEL,
): FloorPlanDisplayScale {
  const isCalibrated = asset.calibration !== null;
  const metersPerPixel = asset.calibration?.metersPerPixel ?? previewMetersPerPixel;
  const originPixel: PixelPoint = asset.calibration?.originPixel ?? { u: 0, v: 0 };
  const topLeftWorld = pixelToWorld({ u: 0, v: 0 }, { metersPerPixel }, originPixel);
  return {
    metersPerPixel,
    originPixel,
    widthMeters: asset.widthPx * metersPerPixel,
    heightMeters: asset.heightPx * metersPerPixel,
    originWorldX: topLeftWorld.x,
    originWorldZ: topLeftWorld.z,
    isCalibrated,
  };
}

export function worldPointToAssetPixel(
  worldPoint: Point2D,
  asset: FloorPlanReference,
  previewMetersPerPixel = DEFAULT_PREVIEW_METERS_PER_PIXEL,
): PixelPoint {
  const scale = getFloorPlanDisplayScale(asset, previewMetersPerPixel);
  return worldToPixel(worldPoint, { metersPerPixel: scale.metersPerPixel }, scale.originPixel);
}

export function assetPixelToWorldPoint(
  pixel: PixelPoint,
  asset: FloorPlanReference,
  previewMetersPerPixel = DEFAULT_PREVIEW_METERS_PER_PIXEL,
): Point2D {
  const scale = getFloorPlanDisplayScale(asset, previewMetersPerPixel);
  return pixelToWorld(pixel, { metersPerPixel: scale.metersPerPixel }, scale.originPixel);
}

/**
 * Computes a live calibration preview using computeCalibration from @hometwin/geometry-core.
 */
export function previewCalibration(
  pixelA: PixelPoint | null,
  pixelB: PixelPoint | null,
  rawDistance: string,
  unit: CalibrationUnit,
): CalibrationPreview {
  const knownDistanceMeters = parseDistanceToMeters(rawDistance, unit);
  if (!pixelA || !pixelB) {
    return { result: null, knownDistanceMeters, error: null };
  }
  if (knownDistanceMeters === null) {
    return {
      result: null,
      knownDistanceMeters: null,
      error: rawDistance.trim().length > 0 ? "Known distance must be a positive number." : null,
    };
  }
  try {
    const result = computeCalibration(pixelA, pixelB, knownDistanceMeters);
    return { result, knownDistanceMeters, error: null };
  } catch (error) {
    return {
      result: null,
      knownDistanceMeters,
      error: error instanceof Error ? error.message : "Invalid calibration points or distance.",
    };
  }
}

export function normalizeNorthAngleDegrees(degrees: number): number {
  if (!Number.isFinite(degrees)) {
    return 0;
  }
  const normalized = ((degrees % 360) + 360) % 360;
  return normalized === 360 || normalized === 0 ? 0 : Number(normalized.toFixed(4));
}

export function validateFloorPlanFile(file: {
  name: string;
  type: string;
  size: number;
}): FileValidationResult {
  const lowerName = file.name.toLowerCase();
  const isPdf = file.type === "application/pdf" || lowerName.endsWith(".pdf");
  if (isPdf) {
    return {
      mimeType: null,
      error:
        "PDF upload is not supported directly in this build. Please convert the floor plan to PNG or JPEG first.",
    };
  }

  let mimeType: FloorPlanMimeType | null = null;
  if (file.type === "image/png" || (file.type === "" && lowerName.endsWith(".png"))) {
    mimeType = "image/png";
  } else if (
    file.type === "image/jpeg" ||
    (file.type === "" && (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")))
  ) {
    mimeType = "image/jpeg";
  }

  if (!mimeType) {
    return {
      mimeType: null,
      error: "Unsupported file type. Please select a PNG (.png) or JPEG (.jpg/.jpeg) image.",
    };
  }

  if (file.size <= 0) {
    return { mimeType: null, error: "Selected file is empty." };
  }
  if (file.size > MAX_FLOOR_PLAN_BYTES) {
    return { mimeType: null, error: "Floor plan exceeds the 25 MB maximum file size." };
  }
  return { mimeType, error: null };
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read floor plan file."));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Unexpected file encoding result."));
        return;
      }
      const commaIndex = result.indexOf(",");
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function allocateUniqueId(baseId: string, usedIds: Set<string>): string {
  let candidate = baseId;
  let suffix = 1;
  while (usedIds.has(candidate)) {
    candidate = `${baseId}-inferred-${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function normalizeInferredOpening(
  opening: Opening,
  wallId: string,
  usedOpeningIds: Set<string>,
): Opening {
  const id = allocateUniqueId(opening.id, usedOpeningIds);
  return {
    ...opening,
    id,
    wallId,
    measurement: {
      ...opening.measurement,
      sourceType: "inferred",
      verifiedByUser: false,
    },
  };
}

/**
 * Appends explicitly accepted inferred walls (with optional opening selection) and rooms
 * onto the active floor WITHOUT modifying, removing, or overwriting any existing entity.
 * Every merged wall, opening, and room is strictly tagged inferred + verifiedByUser: false.
 */
export function mergeAcceptedCandidates(
  floor: PlanFloorModel,
  candidates: FloorPlanExtractionCandidates,
  acceptedWallIds: ReadonlySet<string>,
  acceptedRoomIds: ReadonlySet<string>,
  acceptedOpeningIds?: ReadonlySet<string>,
): PlanFloorModel {
  const usedWallIds = new Set(floor.walls.map((w) => w.id));
  const usedOpeningIds = new Set(floor.walls.flatMap((w) => w.openings.map((o) => o.id)));
  const usedRoomIds = new Set(floor.rooms.map((r) => r.id));

  const appendedWalls: Wall[] = [];
  for (const wall of candidates.walls) {
    if (!acceptedWallIds.has(wall.id)) continue;
    const nextWallId = allocateUniqueId(wall.id, usedWallIds);
    const keptOpenings = acceptedOpeningIds
      ? wall.openings.filter((o) => acceptedOpeningIds.has(o.id))
      : wall.openings;
    appendedWalls.push({
      ...wall,
      id: nextWallId,
      floorId: floor.floor.id,
      openings: keptOpenings.map((o) => normalizeInferredOpening(o, nextWallId, usedOpeningIds)),
      measurement: {
        ...wall.measurement,
        sourceType: "inferred",
        verifiedByUser: false,
      },
    });
  }

  const appendedRooms: RoomArea[] = [];
  for (const room of candidates.rooms) {
    if (!acceptedRoomIds.has(room.id)) continue;
    const nextRoomId = allocateUniqueId(room.id, usedRoomIds);
    appendedRooms.push({
      ...room,
      id: nextRoomId,
      floorId: floor.floor.id,
      measurement: {
        ...room.measurement,
        sourceType: "inferred",
        verifiedByUser: false,
      },
    });
  }

  if (appendedWalls.length === 0 && appendedRooms.length === 0) {
    return floor;
  }
  return {
    ...floor,
    walls: [...floor.walls, ...appendedWalls],
    rooms: [...floor.rooms, ...appendedRooms],
  };
}
