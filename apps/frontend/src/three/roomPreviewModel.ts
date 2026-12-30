import {
  polygonArea,
  polygonPerimeter,
  wallAngleRad,
  wallLength,
  wallThreeRotationY,
} from "@hometwin/geometry-core";
import {
  type Opening,
  type OpeningType,
  type Point2D,
  type Point3D,
  type RoomArea,
  RoomAreaSchema,
  type Wall,
  WallSchema,
} from "@hometwin/shared-schemas";
import rawRectRoomSample from "../../../../samples/rect-room.hometwin.json";

export const ROOM_DIMENSION_LIMITS = {
  minWidth: 1.0,
  maxWidth: 20.0,
  minDepth: 1.0,
  maxDepth: 20.0,
  minHeight: 1.5,
  maxHeight: 6.0,
} as const;

export interface RoomDimensionsInput {
  width: number;
  depth: number;
  ceilingHeight: number;
}

export interface RoomPreviewOpeningMarker {
  id: string;
  type: OpeningType;
  localX: number;
  localY: number;
  width: number;
  height: number;
  sillHeight: number;
  offsetAlongWall: number;
}

export interface RoomPreviewWall {
  id: string;
  wall: Wall;
  length: number;
  angleRad: number;
  rotationY: number;
  center: Point3D;
  openingMarkers: RoomPreviewOpeningMarker[];
}

export interface RoomPreviewModel {
  projectName: string;
  roomName: string;
  measurementSourceType: RoomArea["measurement"]["sourceType"];
  dimensions: RoomDimensionsInput;
  floorElevation: number;
  floorBoundary: Point2D[];
  floorCenterXZ: Point2D;
  floorAreaSqMeters: number;
  floorPerimeterMeters: number;
  walls: RoomPreviewWall[];
  openingCount: number;
}

interface ParsedRectRoomFixture {
  projectName: string;
  floorElevation: number;
  baseDimensions: RoomDimensionsInput;
  originXZ: Point2D;
  room: RoomArea;
  walls: Wall[];
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function getBounds(points: readonly Point2D[]): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  const first = points[0];
  if (!first) {
    throw new Error("Room boundary must contain at least one vertex");
  }
  let minX = first.x;
  let maxX = first.x;
  let minZ = first.z;
  let maxZ = first.z;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.z < minZ) minZ = point.z;
    if (point.z > maxZ) maxZ = point.z;
  }
  return { minX, maxX, minZ, maxZ };
}

function parseFixture(): ParsedRectRoomFixture {
  const scenario = rawRectRoomSample.scenarios[0];
  const floor = scenario?.snapshot.floors[0];
  const rawRoom = scenario?.snapshot.rooms[0];
  const rawWalls = scenario?.snapshot.walls;
  if (!scenario || !floor || !rawRoom || !rawWalls || rawWalls.length === 0) {
    throw new Error("Invalid rect-room.hometwin.json sample fixture");
  }

  const room = RoomAreaSchema.parse(rawRoom);
  const walls = rawWalls.map((wall) => WallSchema.parse(wall));
  const bounds = getBounds(room.boundary);

  return {
    projectName: rawRectRoomSample.project.name,
    floorElevation: floor.elevation,
    baseDimensions: {
      width: bounds.maxX - bounds.minX,
      depth: bounds.maxZ - bounds.minZ,
      ceilingHeight: floor.ceilingHeight,
    },
    originXZ: { x: bounds.minX, z: bounds.minZ },
    room,
    walls,
  };
}

const RECT_ROOM_FIXTURE = parseFixture();

export const DEFAULT_ROOM_DIMENSIONS: RoomDimensionsInput = {
  ...RECT_ROOM_FIXTURE.baseDimensions,
};

function scalePoint(
  point: Point2D,
  origin: Point2D,
  scaleX: number,
  scaleZ: number,
): Point2D {
  return {
    x: origin.x + (point.x - origin.x) * scaleX,
    z: origin.z + (point.z - origin.z) * scaleZ,
  };
}

function scaleOpeningToWall(
  opening: Opening,
  originalWallLength: number,
  nextWallLength: number,
  nextWallHeight: number,
): Opening {
  const width = Math.min(opening.width, Math.max(0.05, nextWallLength));
  const ratio = originalWallLength > 0 ? nextWallLength / originalWallLength : 1;
  const maxOffset = Math.max(0, nextWallLength - width);
  const offsetAlongWall = clamp(opening.offsetAlongWall * ratio, 0, maxOffset);

  const sillHeight = clamp(opening.sillHeight, 0, Math.max(0, nextWallHeight - 0.1));
  const height = clamp(opening.height, 0.05, Math.max(0.05, nextWallHeight - sillHeight));

  return {
    ...opening,
    offsetAlongWall,
    width,
    sillHeight,
    height,
  };
}

function buildWallRenderModel(
  baseWall: Wall,
  origin: Point2D,
  scaleX: number,
  scaleZ: number,
  nextCeilingHeight: number,
  floorElevation: number,
): RoomPreviewWall {
  const originalLength = wallLength(baseWall.startPoint, baseWall.endPoint);
  const startPoint = scalePoint(baseWall.startPoint, origin, scaleX, scaleZ);
  const endPoint = scalePoint(baseWall.endPoint, origin, scaleX, scaleZ);
  const length = wallLength(startPoint, endPoint);
  const angleRad = wallAngleRad(startPoint, endPoint);
  const rotationY = wallThreeRotationY(startPoint, endPoint);

  const scaledOpenings = baseWall.openings.map((opening) =>
    scaleOpeningToWall(opening, originalLength, length, nextCeilingHeight),
  );

  const wall: Wall = {
    ...baseWall,
    startPoint,
    endPoint,
    height: nextCeilingHeight,
    openings: scaledOpenings,
  };

  const openingMarkers: RoomPreviewOpeningMarker[] = scaledOpenings.map((opening) => ({
    id: opening.id,
    type: opening.type,
    localX: -length / 2 + opening.offsetAlongWall + opening.width / 2,
    localY: -nextCeilingHeight / 2 + opening.sillHeight + opening.height / 2,
    width: opening.width,
    height: opening.height,
    sillHeight: opening.sillHeight,
    offsetAlongWall: opening.offsetAlongWall,
  }));

  return {
    id: wall.id,
    wall,
    length,
    angleRad,
    rotationY,
    center: {
      x: (startPoint.x + endPoint.x) / 2,
      y: floorElevation + nextCeilingHeight / 2,
      z: (startPoint.z + endPoint.z) / 2,
    },
    openingMarkers,
  };
}

export function buildRoomPreviewModel(input: RoomDimensionsInput): RoomPreviewModel {
  const width = clamp(input.width, ROOM_DIMENSION_LIMITS.minWidth, ROOM_DIMENSION_LIMITS.maxWidth);
  const depth = clamp(input.depth, ROOM_DIMENSION_LIMITS.minDepth, ROOM_DIMENSION_LIMITS.maxDepth);
  const ceilingHeight = clamp(
    input.ceilingHeight,
    ROOM_DIMENSION_LIMITS.minHeight,
    ROOM_DIMENSION_LIMITS.maxHeight,
  );

  const scaleX = width / RECT_ROOM_FIXTURE.baseDimensions.width;
  const scaleZ = depth / RECT_ROOM_FIXTURE.baseDimensions.depth;
  const origin = RECT_ROOM_FIXTURE.originXZ;

  const floorBoundary = RECT_ROOM_FIXTURE.room.boundary.map((vertex) =>
    scalePoint(vertex, origin, scaleX, scaleZ),
  );
  const bounds = getBounds(floorBoundary);
  const walls = RECT_ROOM_FIXTURE.walls.map((wall) =>
    buildWallRenderModel(
      wall,
      origin,
      scaleX,
      scaleZ,
      ceilingHeight,
      RECT_ROOM_FIXTURE.floorElevation,
    ),
  );

  return {
    projectName: RECT_ROOM_FIXTURE.projectName,
    roomName: RECT_ROOM_FIXTURE.room.name,
    measurementSourceType: RECT_ROOM_FIXTURE.room.measurement.sourceType,
    dimensions: { width, depth, ceilingHeight },
    floorElevation: RECT_ROOM_FIXTURE.floorElevation,
    floorBoundary,
    floorCenterXZ: {
      x: (bounds.minX + bounds.maxX) / 2,
      z: (bounds.minZ + bounds.maxZ) / 2,
    },
    floorAreaSqMeters: polygonArea(floorBoundary),
    floorPerimeterMeters: polygonPerimeter(floorBoundary),
    walls,
    openingCount: walls.reduce((sum, entry) => sum + entry.openingMarkers.length, 0),
  };
}
