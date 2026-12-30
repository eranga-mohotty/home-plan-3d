import type { Opening, Wall } from "@hometwin/shared-schemas";
import { GeometryError, wallLength } from "./polygon.js";
import { EPSILON } from "./units.js";

export type WallSegmentKind = "full" | "sill" | "header";

export interface WallSegment {
  readonly kind: WallSegmentKind;
  readonly xStart: number;
  readonly xEnd: number;
  readonly yStart: number;
  readonly yEnd: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly areaSqM: number;
  readonly openingId?: string;
}

export interface WallOpeningFrame {
  readonly openingId: string;
  readonly type: Opening["type"];
  readonly xStart: number;
  readonly xEnd: number;
  readonly yStart: number;
  readonly yEnd: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly areaSqM: number;
}

export interface WallSegmentationResult {
  readonly wallId: string;
  readonly length: number;
  readonly height: number;
  readonly thickness: number;
  readonly segments: WallSegment[];
  readonly openingFrames: WallOpeningFrame[];
  readonly grossAreaSqM: number;
  readonly openingAreaSqM: number;
  readonly netAreaSqM: number;
}

function validateWallDimensions(wall: Wall): number {
  const length = wallLength(wall.startPoint, wall.endPoint);
  if (!Number.isFinite(length) || length <= EPSILON) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      "Wall length must be greater than zero",
      "endPoint",
    );
  }
  if (!Number.isFinite(wall.height) || wall.height <= EPSILON) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      "Wall height must be greater than zero",
      "height",
    );
  }
  if (!Number.isFinite(wall.thickness) || wall.thickness <= EPSILON) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      "Wall thickness must be greater than zero",
      "thickness",
    );
  }
  return length;
}

function validateOpeningBounds(opening: Opening, wall: Wall, length: number): void {
  if (opening.wallId !== wall.id) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      `Opening "${opening.id}" wallId "${opening.wallId}" does not match wall id "${wall.id}"`,
      "openings",
    );
  }
  if (
    !Number.isFinite(opening.offsetAlongWall) ||
    !Number.isFinite(opening.width) ||
    !Number.isFinite(opening.sillHeight) ||
    !Number.isFinite(opening.height)
  ) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      `Opening "${opening.id}" contains non-finite dimensions`,
      "openings",
    );
  }
  if (
    opening.offsetAlongWall < -EPSILON ||
    opening.width <= EPSILON ||
    opening.offsetAlongWall + opening.width > length + EPSILON
  ) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      `Opening "${opening.id}" horizontal bounds [${opening.offsetAlongWall}, ${opening.offsetAlongWall + opening.width}] exceed wall length ${length}`,
      "openings",
    );
  }
  if (
    opening.sillHeight < -EPSILON ||
    opening.height <= EPSILON ||
    opening.sillHeight + opening.height > wall.height + EPSILON
  ) {
    throw new GeometryError(
      "ERR_INVALID_GEOMETRY",
      `Opening "${opening.id}" vertical bounds [${opening.sillHeight}, ${opening.sillHeight + opening.height}] exceed wall height ${wall.height}`,
      "openings",
    );
  }
}

function validateAndSortOpenings(wall: Wall, length: number): Opening[] {
  for (const opening of wall.openings) {
    validateOpeningBounds(opening, wall, length);
  }

  const sorted = [...wall.openings].sort((a, b) =>
    a.offsetAlongWall !== b.offsetAlongWall
      ? a.offsetAlongWall - b.offsetAlongWall
      : a.id.localeCompare(b.id),
  );

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (!prev || !curr) continue;
    const prevEnd = prev.offsetAlongWall + prev.width;
    if (prevEnd > curr.offsetAlongWall + EPSILON) {
      throw new GeometryError(
        "ERR_INVALID_GEOMETRY",
        `Opening "${curr.id}" overlaps with "${prev.id}"`,
        "openings",
      );
    }
  }

  return sorted;
}

function createSegment(
  kind: WallSegmentKind,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number,
  depth: number,
  openingId?: string,
): WallSegment | null {
  const width = xEnd - xStart;
  const height = yEnd - yStart;
  if (width <= EPSILON || height <= EPSILON) {
    return null;
  }
  const segment: WallSegment = {
    kind,
    xStart,
    xEnd,
    yStart,
    yEnd,
    centerX: (xStart + xEnd) / 2,
    centerY: (yStart + yEnd) / 2,
    width,
    height,
    depth,
    areaSqM: width * height,
  };
  return openingId === undefined ? segment : { ...segment, openingId };
}

function createOpeningFrame(
  opening: Opening,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number,
  depth: number,
): WallOpeningFrame {
  const width = xEnd - xStart;
  const height = yEnd - yStart;
  return {
    openingId: opening.id,
    type: opening.type,
    xStart,
    xEnd,
    yStart,
    yEnd,
    centerX: (xStart + xEnd) / 2,
    centerY: (yStart + yEnd) / 2,
    width,
    height,
    depth,
    areaSqM: width * height,
  };
}

function pushIfSolid(segments: WallSegment[], candidate: WallSegment | null): void {
  if (candidate !== null) {
    segments.push(candidate);
  }
}

/**
 * Deterministic 1D sweep partitioning a wall into watertight, non-overlapping
 * solid box segments ("full", "sill", "header") plus opening frame metadata.
 */
export function buildWallSegments(wall: Wall): WallSegmentationResult {
  const length = validateWallDimensions(wall);
  const sortedOpenings = validateAndSortOpenings(wall, length);
  const segments: WallSegment[] = [];
  const openingFrames: WallOpeningFrame[] = [];

  let cursor = 0;

  for (const opening of sortedOpenings) {
    const xStart = Math.max(cursor, Math.min(length, opening.offsetAlongWall));
    const xEnd = Math.max(
      xStart,
      Math.min(length, opening.offsetAlongWall + opening.width),
    );
    const yStart = Math.max(0, Math.min(wall.height, opening.sillHeight));
    const yEnd = Math.max(
      yStart,
      Math.min(wall.height, opening.sillHeight + opening.height),
    );

    if (xStart > cursor + EPSILON) {
      pushIfSolid(
        segments,
        createSegment("full", cursor, xStart, 0, wall.height, wall.thickness),
      );
    }

    if (yStart > EPSILON) {
      pushIfSolid(
        segments,
        createSegment("sill", xStart, xEnd, 0, yStart, wall.thickness, opening.id),
      );
    }

    if (yEnd < wall.height - EPSILON) {
      pushIfSolid(
        segments,
        createSegment(
          "header",
          xStart,
          xEnd,
          yEnd,
          wall.height,
          wall.thickness,
          opening.id,
        ),
      );
    }

    openingFrames.push(
      createOpeningFrame(opening, xStart, xEnd, yStart, yEnd, wall.thickness),
    );

    cursor = xEnd;
  }

  if (cursor < length - EPSILON) {
    pushIfSolid(
      segments,
      createSegment("full", cursor, length, 0, wall.height, wall.thickness),
    );
  }

  const grossAreaSqM = length * wall.height;
  const openingAreaSqM = openingFrames.reduce((sum, frame) => sum + frame.areaSqM, 0);
  const netAreaSqM = segments.reduce((sum, segment) => sum + segment.areaSqM, 0);

  return {
    wallId: wall.id,
    length,
    height: wall.height,
    thickness: wall.thickness,
    segments,
    openingFrames,
    grossAreaSqM,
    openingAreaSqM,
    netAreaSqM,
  };
}

export function wallGrossArea(wall: Wall): number {
  return validateWallDimensions(wall) * wall.height;
}

export function wallNetArea(wall: Wall): number {
  return buildWallSegments(wall).netAreaSqM;
}
