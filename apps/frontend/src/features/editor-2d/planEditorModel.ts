import {
  degToRad,
  EPSILON,
  feetToMeters,
  metersToFeet,
  polygonArea,
  polygonPerimeter,
  wallAngleRad,
  wallLength,
} from "@hometwin/geometry-core";
import {
  type Floor,
  type MeasurementSourceType,
  MIN_WALL_LENGTH_METERS,
  type Opening,
  type Point2D,
  type RoomArea,
  type SceneObject,
  type UnitSystem,
  type Wall,
} from "@hometwin/shared-schemas";

export type PlanToolMode = "select" | "draw_wall";

export interface SelectedPlanEntity {
  kind: "wall" | "room" | "object";
  id: string;
}

/** Floor metadata paired with the entities belonging to that floor. */
export interface PlanFloorModel {
  floor: Floor;
  rooms: RoomArea[];
  walls: Wall[];
  objects: SceneObject[];
}

export interface PlanBounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  width: number;
  height: number;
}

export interface PlanViewBox {
  minX: number;
  minZ: number;
  width: number;
  height: number;
}

export interface NearestEndpointMatch {
  point: Point2D;
  wallId: string;
  distance: number;
}

export interface SnapResult {
  point: Point2D;
  snappedTo: "endpoint" | "grid" | "none";
}

export interface GridLine {
  position: number;
  isMajor: boolean;
}

export interface GridData {
  vertical: GridLine[];
  horizontal: GridLine[];
  minorStep: number;
  majorStep: number;
}

export interface RoomViewData {
  id: string;
  name: string;
  isOutdoor: boolean;
  pointsAttr: string;
  centroid: Point2D;
  areaSqM: number;
  perimeterM: number;
  areaLabel: string;
  sourceType: MeasurementSourceType;
}

export interface OpeningViewData {
  id: string;
  type: Opening["type"];
  start: Point2D;
  end: Point2D;
  outerLineA?: { start: Point2D; end: Point2D };
  outerLineB?: { start: Point2D; end: Point2D };
  centerLine?: { start: Point2D; end: Point2D };
  doorLeaf?: { start: Point2D; end: Point2D };
  doorArcPath?: string;
}

export interface WallViewData {
  id: string;
  wall: Wall;
  length: number;
  angleRad: number;
  midpoint: Point2D;
  labelPoint: Point2D;
  labelAngleDeg: number;
  lengthLabel: string;
  outlinePointsAttr: string;
  openings: OpeningViewData[];
  sourceType: MeasurementSourceType;
}

export interface ObjectViewData {
  id: string;
  name: string;
  category: SceneObject["category"];
  x: number;
  z: number;
  width: number;
  depth: number;
  rotationDeg: number;
  colorHex: string;
  status: SceneObject["status"];
  sourceType: MeasurementSourceType;
}

export const DEFAULT_GRID_STEP_METERS = 0.5;
export const DEFAULT_WALL_THICKNESS_METERS = 0.15;
export const DEFAULT_ENDPOINT_SNAP_THRESHOLD_METERS = 0.25;
export const DEFAULT_PLAN_PADDING_METERS = 1.5;
const MIN_VIEWBOX_SPAN_METERS = 1.0;
const MAX_VIEWBOX_SPAN_METERS = 250.0;
const MAX_GRID_LINES_PER_AXIS = 120;
const SQ_METERS_TO_SQ_FEET = metersToFeet(1) * metersToFeet(1);

function normalizeZero(value: number): number {
  return Math.abs(value) < EPSILON ? 0 : value;
}

function getWallUnitVectors(wall: Wall): {
  angleRad: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
} {
  const angle = wallAngleRad(wall.startPoint, wall.endPoint);
  const tx = Math.cos(angle);
  const tz = Math.sin(angle);
  // +90 deg clockwise in plan (+X right, +Z down): inward normal for CW room loops.
  return { angleRad: angle, tx, tz, nx: -tz, nz: tx };
}

export function snapPointToGrid(point: Point2D, gridStepMeters: number): Point2D {
  if (!Number.isFinite(gridStepMeters) || gridStepMeters <= EPSILON) {
    return { x: point.x, z: point.z };
  }
  return {
    x: normalizeZero(Math.round(point.x / gridStepMeters) * gridStepMeters),
    z: normalizeZero(Math.round(point.z / gridStepMeters) * gridStepMeters),
  };
}

export function findNearestEndpoint(
  point: Point2D,
  walls: readonly Wall[],
  thresholdMeters: number,
): NearestEndpointMatch | null {
  if (!Number.isFinite(thresholdMeters) || thresholdMeters < 0) {
    return null;
  }
  let best: NearestEndpointMatch | null = null;
  for (const wall of walls) {
    const candidates = [wall.startPoint, wall.endPoint];
    for (const candidate of candidates) {
      const distance = wallLength(point, candidate);
      if (distance <= thresholdMeters + EPSILON && (best === null || distance < best.distance)) {
        best = { point: { x: candidate.x, z: candidate.z }, wallId: wall.id, distance };
      }
    }
  }
  return best;
}

export function snapPointToEndpoints(
  point: Point2D,
  walls: readonly Wall[],
  thresholdMeters: number,
): Point2D {
  const match = findNearestEndpoint(point, walls, thresholdMeters);
  return match ? match.point : { x: point.x, z: point.z };
}

export function snapDrawPoint(
  point: Point2D,
  walls: readonly Wall[],
  gridStepMeters: number,
  endpointThresholdMeters = DEFAULT_ENDPOINT_SNAP_THRESHOLD_METERS,
): SnapResult {
  const endpoint = findNearestEndpoint(point, walls, endpointThresholdMeters);
  if (endpoint) {
    return { point: endpoint.point, snappedTo: "endpoint" };
  }
  if (Number.isFinite(gridStepMeters) && gridStepMeters > EPSILON) {
    return { point: snapPointToGrid(point, gridStepMeters), snappedTo: "grid" };
  }
  return { point: { x: point.x, z: point.z }, snappedTo: "none" };
}

export function minEditableWallLength(wall: Wall): number {
  let minLen = MIN_WALL_LENGTH_METERS;
  for (const opening of wall.openings) {
    const end = opening.offsetAlongWall + opening.width;
    if (end > minLen) {
      minLen = end;
    }
  }
  return minLen;
}

/**
 * Resizes a wall along its unit direction vector (via wallAngleRad), keeping startPoint fixed.
 * Returns the original wall unchanged if newLengthMeters < MIN_WALL_LENGTH_METERS or non-finite.
 */
export function resizeWallLength(wall: Wall, newLengthMeters: number): Wall {
  if (!Number.isFinite(newLengthMeters) || newLengthMeters < MIN_WALL_LENGTH_METERS) {
    return wall;
  }
  if (wallLength(wall.startPoint, wall.endPoint) <= EPSILON) {
    return wall;
  }
  const angle = wallAngleRad(wall.startPoint, wall.endPoint);
  const endPoint: Point2D = {
    x: normalizeZero(wall.startPoint.x + Math.cos(angle) * newLengthMeters),
    z: normalizeZero(wall.startPoint.z + Math.sin(angle) * newLengthMeters),
  };
  return { ...wall, endPoint };
}

export function formatLength(meters: number, unitSystem: UnitSystem): string {
  if (unitSystem === "imperial") {
    return `${metersToFeet(meters).toFixed(2)} ft`;
  }
  return `${meters.toFixed(2)} m`;
}

export function formatArea(sqMeters: number, unitSystem: UnitSystem): string {
  if (unitSystem === "imperial") {
    return `${(sqMeters * SQ_METERS_TO_SQ_FEET).toFixed(2)} ft²`;
  }
  return `${sqMeters.toFixed(2)} m²`;
}

export function formatNumericLengthValue(meters: number, unitSystem: UnitSystem): string {
  const value = unitSystem === "imperial" ? metersToFeet(meters) : meters;
  return Number(value.toFixed(4)).toString();
}

export function parseNumericLengthInput(raw: string, unitSystem: UnitSystem): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return unitSystem === "imperial" ? feetToMeters(parsed) : parsed;
}

export function getGridStepForUnits(unitSystem: UnitSystem): number {
  return unitSystem === "imperial" ? feetToMeters(1) : DEFAULT_GRID_STEP_METERS;
}

function getRotatedObjectCorners(obj: SceneObject): Point2D[] {
  const rad = degToRad(obj.rotationDeg);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = obj.dimensions.width / 2;
  const hd = obj.dimensions.depth / 2;
  const local: Point2D[] = [
    { x: -hw, z: -hd },
    { x: hw, z: -hd },
    { x: hw, z: hd },
    { x: -hw, z: hd },
  ];
  return local.map((c) => ({
    x: obj.position.x + c.x * cos - c.z * sin,
    z: obj.position.z + c.x * sin + c.z * cos,
  }));
}

export function computePlanBounds(
  floor: PlanFloorModel,
  paddingMeters = DEFAULT_PLAN_PADDING_METERS,
): PlanBounds {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;

  const include = (x: number, z: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  for (const wall of floor.walls) {
    const pad = wall.thickness / 2;
    include(wall.startPoint.x - pad, wall.startPoint.z - pad);
    include(wall.startPoint.x + pad, wall.startPoint.z + pad);
    include(wall.endPoint.x - pad, wall.endPoint.z - pad);
    include(wall.endPoint.x + pad, wall.endPoint.z + pad);
  }
  for (const room of floor.rooms) {
    for (const pt of room.boundary) {
      include(pt.x, pt.z);
    }
  }
  for (const obj of floor.objects) {
    for (const corner of getRotatedObjectCorners(obj)) {
      include(corner.x, corner.z);
    }
    if (obj.polygon2D) {
      for (const pt of obj.polygon2D) {
        include(pt.x, pt.z);
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: -2, minZ: -2, maxX: 6, maxZ: 6, width: 8, height: 8 };
  }

  const p = Math.max(0, paddingMeters);
  const bMinX = minX - p;
  const bMinZ = minZ - p;
  const bMaxX = maxX + p;
  const bMaxZ = maxZ + p;
  return {
    minX: bMinX,
    minZ: bMinZ,
    maxX: bMaxX,
    maxZ: bMaxZ,
    width: Math.max(MIN_VIEWBOX_SPAN_METERS, bMaxX - bMinX),
    height: Math.max(MIN_VIEWBOX_SPAN_METERS, bMaxZ - bMinZ),
  };
}

export function boundsToViewBox(bounds: PlanBounds): PlanViewBox {
  return { minX: bounds.minX, minZ: bounds.minZ, width: bounds.width, height: bounds.height };
}

export function zoomViewBox(
  viewBox: PlanViewBox,
  anchor: Point2D,
  factor: number,
): PlanViewBox {
  const nextWidth = Math.min(
    MAX_VIEWBOX_SPAN_METERS,
    Math.max(MIN_VIEWBOX_SPAN_METERS, viewBox.width * factor),
  );
  const scale = nextWidth / viewBox.width;
  const nextHeight = viewBox.height * scale;
  const relX = (anchor.x - viewBox.minX) / viewBox.width;
  const relZ = (anchor.z - viewBox.minZ) / viewBox.height;
  return {
    minX: anchor.x - relX * nextWidth,
    minZ: anchor.z - relZ * nextHeight,
    width: nextWidth,
    height: nextHeight,
  };
}

export function panViewBox(viewBox: PlanViewBox, deltaWorldX: number, deltaWorldZ: number): PlanViewBox {
  return {
    minX: viewBox.minX - deltaWorldX,
    minZ: viewBox.minZ - deltaWorldZ,
    width: viewBox.width,
    height: viewBox.height,
  };
}

export function clientToWorldPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  viewBox: PlanViewBox,
): Point2D {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: viewBox.minX + viewBox.width / 2, z: viewBox.minZ + viewBox.height / 2 };
  }
  const scale = Math.min(rect.width / viewBox.width, rect.height / viewBox.height);
  const renderedWidth = viewBox.width * scale;
  const renderedHeight = viewBox.height * scale;
  const offsetX = (rect.width - renderedWidth) / 2;
  const offsetY = (rect.height - renderedHeight) / 2;
  return {
    x: viewBox.minX + (clientX - rect.left - offsetX) / scale,
    z: viewBox.minZ + (clientY - rect.top - offsetY) / scale,
  };
}

export function screenDeltaToWorldDelta(
  dxPx: number,
  dyPx: number,
  rect: { width: number; height: number },
  viewBox: PlanViewBox,
): Point2D {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, z: 0 };
  }
  const scale = Math.min(rect.width / viewBox.width, rect.height / viewBox.height);
  return { x: dxPx / scale, z: dyPx / scale };
}

function buildAxisGridLines(min: number, max: number, minor: number, major: number): GridLine[] {
  const lines: GridLine[] = [];
  const startIdx = Math.floor(min / minor);
  const endIdx = Math.ceil(max / minor);
  const ratio = Math.max(1, Math.round(major / minor));
  for (let i = startIdx; i <= endIdx; i++) {
    lines.push({ position: normalizeZero(i * minor), isMajor: Math.abs(i % ratio) === 0 });
  }
  return lines;
}

export function computeGridData(viewBox: PlanViewBox, unitSystem: UnitSystem): GridData {
  let minorStep = unitSystem === "imperial" ? feetToMeters(1) : DEFAULT_GRID_STEP_METERS;
  let majorStep = unitSystem === "imperial" ? feetToMeters(5) : 1.0;
  const maxSpan = Math.max(viewBox.width, viewBox.height);
  while (maxSpan / minorStep > MAX_GRID_LINES_PER_AXIS) {
    minorStep *= 2;
    majorStep *= 2;
  }
  return {
    vertical: buildAxisGridLines(viewBox.minX, viewBox.minX + viewBox.width, minorStep, majorStep),
    horizontal: buildAxisGridLines(viewBox.minZ, viewBox.minZ + viewBox.height, minorStep, majorStep),
    minorStep,
    majorStep,
  };
}

function computePolygonCentroid(vertices: readonly Point2D[]): Point2D {
  let twiceArea = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    if (!a || !b) continue;
    const cross = a.x * b.z - b.x * a.z;
    twiceArea += cross;
    cx += (a.x + b.x) * cross;
    cz += (a.z + b.z) * cross;
  }
  if (Math.abs(twiceArea) <= EPSILON) {
    const sum = vertices.reduce((acc, p) => ({ x: acc.x + p.x, z: acc.z + p.z }), { x: 0, z: 0 });
    return { x: sum.x / vertices.length, z: sum.z / vertices.length };
  }
  return { x: cx / (3 * twiceArea), z: cz / (3 * twiceArea) };
}

export function buildRoomViewData(rooms: readonly RoomArea[], unitSystem: UnitSystem): RoomViewData[] {
  return rooms.map((room) => {
    const areaSqM = polygonArea(room.boundary);
    return {
      id: room.id,
      name: room.name,
      isOutdoor: room.isOutdoor,
      pointsAttr: room.boundary.map((p) => `${p.x},${p.z}`).join(" "),
      centroid: computePolygonCentroid(room.boundary),
      areaSqM,
      perimeterM: polygonPerimeter(room.boundary),
      areaLabel: formatArea(areaSqM, unitSystem),
      sourceType: room.measurement.sourceType,
    };
  });
}

function buildOpeningViewData(
  opening: Opening,
  wall: Wall,
  tx: number,
  tz: number,
  nx: number,
  nz: number,
): OpeningViewData {
  const start: Point2D = {
    x: wall.startPoint.x + tx * opening.offsetAlongWall,
    z: wall.startPoint.z + tz * opening.offsetAlongWall,
  };
  const end: Point2D = {
    x: start.x + tx * opening.width,
    z: start.z + tz * opening.width,
  };
  const offset = wall.thickness * 0.24;

  if (opening.type === "window") {
    return {
      id: opening.id,
      type: opening.type,
      start,
      end,
      outerLineA: {
        start: { x: start.x + nx * offset, z: start.z + nz * offset },
        end: { x: end.x + nx * offset, z: end.z + nz * offset },
      },
      outerLineB: {
        start: { x: start.x - nx * offset, z: start.z - nz * offset },
        end: { x: end.x - nx * offset, z: end.z - nz * offset },
      },
      centerLine: { start, end },
    };
  }

  if (opening.type === "sliding_door") {
    const mid: Point2D = { x: (start.x + end.x) / 2, z: (start.z + end.z) / 2 };
    const shift = wall.thickness * 0.14;
    return {
      id: opening.id,
      type: opening.type,
      start,
      end,
      outerLineA: {
        start: { x: start.x + nx * shift, z: start.z + nz * shift },
        end: { x: mid.x + tx * 0.06 + nx * shift, z: mid.z + tz * 0.06 + nz * shift },
      },
      outerLineB: {
        start: { x: mid.x - tx * 0.06 - nx * shift, z: mid.z - tz * 0.06 - nz * shift },
        end: { x: end.x - nx * shift, z: end.z - nz * shift },
      },
    };
  }

  if (opening.type === "archway") {
    return { id: opening.id, type: opening.type, start, end, centerLine: { start, end } };
  }

  const swing = opening.swingDirection ?? "inward_left";
  if (swing === "none") {
    return { id: opening.id, type: opening.type, start, end, centerLine: { start, end } };
  }

  const isRight = swing === "inward_right" || swing === "outward_right";
  const dirSign = swing === "outward_left" || swing === "outward_right" ? -1 : 1;
  const hinge = isRight ? end : start;
  const arcStart = isRight ? start : end;
  const leafEnd: Point2D = {
    x: hinge.x + nx * dirSign * opening.width,
    z: hinge.z + nz * dirSign * opening.width,
  };
  const fromX = arcStart.x - hinge.x;
  const fromZ = arcStart.z - hinge.z;
  const toX = leafEnd.x - hinge.x;
  const toZ = leafEnd.z - hinge.z;
  const sweepFlag = fromX * toZ - fromZ * toX >= 0 ? 1 : 0;
  const r = opening.width;
  return {
    id: opening.id,
    type: opening.type,
    start,
    end,
    doorLeaf: { start: hinge, end: leafEnd },
    doorArcPath: `M ${arcStart.x} ${arcStart.z} A ${r} ${r} 0 0 ${sweepFlag} ${leafEnd.x} ${leafEnd.z}`,
  };
}

export function buildWallViewData(walls: readonly Wall[], unitSystem: UnitSystem): WallViewData[] {
  return walls
    .filter((wall) => wallLength(wall.startPoint, wall.endPoint) > EPSILON)
    .map((wall) => {
      const length = wallLength(wall.startPoint, wall.endPoint);
      const { angleRad, tx, tz, nx, nz } = getWallUnitVectors(wall);
      const midpoint: Point2D = {
        x: (wall.startPoint.x + wall.endPoint.x) / 2,
        z: (wall.startPoint.z + wall.endPoint.z) / 2,
      };
      const labelOffset = wall.thickness / 2 + 0.28;
      const halfT = wall.thickness / 2;
      const c1 = `${wall.startPoint.x + nx * halfT},${wall.startPoint.z + nz * halfT}`;
      const c2 = `${wall.endPoint.x + nx * halfT},${wall.endPoint.z + nz * halfT}`;
      const c3 = `${wall.endPoint.x - nx * halfT},${wall.endPoint.z - nz * halfT}`;
      const c4 = `${wall.startPoint.x - nx * halfT},${wall.startPoint.z - nz * halfT}`;
      const rawDeg = (angleRad * 180) / Math.PI;
      const labelAngleDeg = rawDeg > 90 || rawDeg < -90 ? rawDeg + 180 : rawDeg;
      return {
        id: wall.id,
        wall,
        length,
        angleRad,
        midpoint,
        labelPoint: { x: midpoint.x - nx * labelOffset, z: midpoint.z - nz * labelOffset },
        labelAngleDeg,
        lengthLabel: formatLength(length, unitSystem),
        outlinePointsAttr: `${c1} ${c2} ${c3} ${c4}`,
        openings: wall.openings.map((o) => buildOpeningViewData(o, wall, tx, tz, nx, nz)),
        sourceType: wall.measurement.sourceType,
      };
    });
}

export function buildObjectViewData(objects: readonly SceneObject[]): ObjectViewData[] {
  return objects.map((obj) => ({
    id: obj.id,
    name: obj.name,
    category: obj.category,
    x: obj.position.x,
    z: obj.position.z,
    width: obj.dimensions.width,
    depth: obj.dimensions.depth,
    rotationDeg: obj.rotationDeg,
    colorHex: obj.colorHex ?? "#94a3b8",
    status: obj.status,
    sourceType: obj.measurement.sourceType,
  }));
}

export function createWallFromPoints(
  floorId: string,
  startPoint: Point2D,
  endPoint: Point2D,
  ceilingHeight: number,
  id?: string,
): Wall | null {
  if (wallLength(startPoint, endPoint) < MIN_WALL_LENGTH_METERS) {
    return null;
  }
  return {
    id: id ?? crypto.randomUUID(),
    floorId,
    startPoint: { x: startPoint.x, z: startPoint.z },
    endPoint: { x: endPoint.x, z: endPoint.z },
    thickness: DEFAULT_WALL_THICKNESS_METERS,
    height: ceilingHeight,
    isExterior: false,
    openings: [],
    measurement: {
      sourceType: "assumed",
      verifiedByUser: false,
      updatedAt: new Date().toISOString(),
    },
  };
}
