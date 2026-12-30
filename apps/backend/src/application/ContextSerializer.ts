import {
  computeFloorNetArea,
  polygonArea,
  polygonPerimeter,
  wallLength,
} from "@hometwin/geometry-core";
import type {
  AreaCategory,
  Dimensions3D,
  EntityStatus,
  Floor,
  FloorPlanMimeType,
  FloorPlanReference,
  GeometryType,
  MeasurementMetadata,
  MeasurementSourceType,
  ObjectCategory,
  Point3D,
  Project,
  RoomArea,
  Scenario,
  ScenarioStatus,
  SceneObject,
  UnitSystem,
  Wall,
} from "@hometwin/shared-schemas";

export const DEFAULT_MAX_CONTEXT_BYTES = 12_000;
const MAX_TEXT_LENGTH = 160;
const MAX_FILE_NAME_LENGTH = 120;
const DATA_URI_PATTERN = /data:[^\s;,]+;base64,[A-Za-z0-9+/=_-]+/gi;
const SECRET_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._~+/=-]{16,})/g;

export interface SerializeProjectContextInput {
  readonly project: Project;
  readonly scenario: Scenario;
  readonly floorPlans?: readonly FloorPlanReference[];
  readonly maxBytes?: number;
  readonly includeExactLocation?: boolean;
}
export interface SerializedLocationSummary {
  readonly hasLocation: boolean;
  readonly timezone?: string;
  readonly hemisphere?: "N" | "S" | "equator";
  readonly longitudeHemisphere?: "E" | "W" | "prime_meridian";
  readonly latitude?: number;
  readonly longitude?: number;
  readonly label?: string;
}
export interface SerializedFloorSummary {
  readonly id: string; readonly name: string; readonly levelIndex: number;
  readonly elevationMeters: number; readonly ceilingHeightMeters: number;
  readonly netAreaSqMeters: number; readonly roomCount: number;
  readonly wallCount: number; readonly objectCount: number;
}
export interface SerializedRoomSummary {
  readonly id: string; readonly floorId: string; readonly name: string;
  readonly category: AreaCategory; readonly isOutdoor: boolean;
  readonly areaSqMeters: number; readonly perimeterMeters: number;
  readonly sourceType: MeasurementSourceType; readonly verifiedByUser: boolean;
}
export interface SerializedWallBounds {
  readonly minX: number; readonly maxX: number; readonly minZ: number;
  readonly maxZ: number; readonly spanX: number; readonly spanZ: number;
}
export interface SerializedWallItem {
  readonly id: string; readonly floorId: string; readonly lengthMeters: number;
  readonly thicknessMeters: number; readonly heightMeters: number;
  readonly isExterior: boolean; readonly openingCount: number;
  readonly sourceType: MeasurementSourceType; readonly verifiedByUser: boolean;
}
export interface SerializedWallSummary {
  readonly count: number; readonly openingCount: number;
  readonly totalLengthMeters: number; readonly bounds: SerializedWallBounds | null;
  readonly items: readonly SerializedWallItem[];
}
export interface SerializedObjectSummary {
  readonly id: string; readonly floorId: string; readonly name: string;
  readonly category: ObjectCategory; readonly geometryType: GeometryType;
  readonly dimensions: Dimensions3D; readonly position: Point3D;
  readonly rotationDeg: number; readonly status: EntityStatus;
  readonly sourceType: MeasurementSourceType; readonly verifiedByUser: boolean;
}
export interface SerializedFloorPlanSummary {
  readonly id: string; readonly floorId: string; readonly fileName: string;
  readonly mimeType: FloorPlanMimeType; readonly widthPx: number;
  readonly heightPx: number; readonly locked: boolean; readonly calibrated: boolean;
  readonly metersPerPixel?: number;
}
export type ProvenanceCounts = Record<MeasurementSourceType, number>;
export interface OmittedCounts {
  readonly floors: number; readonly rooms: number; readonly walls: number;
  readonly objects: number; readonly floorPlans: number; readonly assumptions: number;
}
export interface SerializedProjectContext {
  readonly project: {
    readonly id: string; readonly name: string; readonly unitSystem: UnitSystem;
    readonly northAngleDegrees: number; readonly location: SerializedLocationSummary;
  };
  readonly scenario: {
    readonly id: string; readonly name: string; readonly status: ScenarioStatus;
    readonly baseScenarioId: string | null; readonly operationCount: number;
    readonly assumptions: readonly string[];
  };
  readonly counts: {
    readonly floors: number; readonly rooms: number; readonly walls: number;
    readonly openings: number; readonly objects: number; readonly floorPlans: number;
  };
  readonly objectCountsByCategory: Partial<Record<ObjectCategory, number>>;
  readonly provenanceCounts: ProvenanceCounts;
  readonly unverifiedMeasurementCount: number;
  readonly missingCriticalFields: readonly string[];
  readonly floors: readonly SerializedFloorSummary[];
  readonly rooms: readonly SerializedRoomSummary[];
  readonly walls: SerializedWallSummary;
  readonly objects: readonly SerializedObjectSummary[];
  readonly floorPlans: readonly SerializedFloorPlanSummary[];
  readonly truncated: boolean;
  readonly omitted: OmittedCounts;
}

interface TrimLimits {
  floors: number; rooms: number; walls: number; objects: number;
  floorPlans: number; assumptions: number; projectName: string; scenarioName: string;
}
interface PreparedContextData {
  readonly project: Project; readonly scenario: Scenario;
  readonly projectName: string; readonly scenarioName: string;
  readonly location: SerializedLocationSummary;
  readonly floors: SerializedFloorSummary[]; readonly rooms: SerializedRoomSummary[];
  readonly walls: ReturnType<typeof summarizeWalls>;
  readonly objects: SerializedObjectSummary[];
  readonly floorPlans: SerializedFloorPlanSummary[];
  readonly assumptions: string[];
  readonly objectCountsByCategory: Partial<Record<ObjectCategory, number>>;
  readonly provenanceCounts: ProvenanceCounts;
  readonly unverifiedMeasurementCount: number;
  readonly missingCriticalFields: string[];
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const roundNumber = (value: number, decimals = 4): number => {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
};
const jsonByteLength = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

function sanitizeText(raw: string, maxLength = MAX_TEXT_LENGTH): string {
  const redacted = raw
    .replace(DATA_URI_PATTERN, "[redacted-data-uri]")
    .replace(SECRET_PATTERN, "[redacted-secret]")
    .trim();
  if (redacted.length <= maxLength) return redacted;
  return maxLength <= 3 ? redacted.slice(0, maxLength) : `${redacted.slice(0, maxLength - 3)}...`;
}

function summarizeLocation(
  location: Project["location"],
  includeExactLocation: boolean,
): SerializedLocationSummary {
  if (location === null) return { hasLocation: false };
  const hemisphere = location.latitude > 0 ? "N" : location.latitude < 0 ? "S" : "equator";
  const longitudeHemisphere =
    location.longitude > 0 ? "E" : location.longitude < 0 ? "W" : "prime_meridian";
  const base: SerializedLocationSummary = {
    hasLocation: true, timezone: location.ianaTimezone, hemisphere, longitudeHemisphere,
  };
  if (!includeExactLocation) return base;
  return {
    ...base,
    latitude: roundNumber(location.latitude, 6),
    longitude: roundNumber(location.longitude, 6),
    ...(location.label !== undefined ? { label: sanitizeText(location.label) } : {}),
  };
}

function summarizeFloors(
  floors: readonly Floor[], rooms: readonly RoomArea[],
  walls: readonly Wall[], objects: readonly SceneObject[],
): SerializedFloorSummary[] {
  return [...floors]
    .sort((a, b) => a.levelIndex - b.levelIndex || compareStrings(a.id, b.id))
    .map((floor) => {
      const floorRooms = rooms.filter((r) => r.floorId === floor.id);
      return {
        id: floor.id, name: sanitizeText(floor.name), levelIndex: floor.levelIndex,
        elevationMeters: roundNumber(floor.elevation),
        ceilingHeightMeters: roundNumber(floor.ceilingHeight),
        netAreaSqMeters: roundNumber(computeFloorNetArea(floorRooms)),
        roomCount: floorRooms.length,
        wallCount: walls.filter((w) => w.floorId === floor.id).length,
        objectCount: objects.filter((o) => o.floorId === floor.id).length,
      };
    });
}

function summarizeWalls(walls: readonly Wall[]): {
  openingCount: number; totalLengthMeters: number;
  bounds: SerializedWallBounds | null; items: SerializedWallItem[];
} {
  if (walls.length === 0) return { openingCount: 0, totalLengthMeters: 0, bounds: null, items: [] };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let openingCount = 0, totalLengthMeters = 0;
  const items = [...walls].sort((a, b) => compareStrings(a.id, b.id)).map((wall) => {
    const length = wallLength(wall.startPoint, wall.endPoint);
    totalLengthMeters += length;
    openingCount += wall.openings.length;
    minX = Math.min(minX, wall.startPoint.x, wall.endPoint.x);
    maxX = Math.max(maxX, wall.startPoint.x, wall.endPoint.x);
    minZ = Math.min(minZ, wall.startPoint.z, wall.endPoint.z);
    maxZ = Math.max(maxZ, wall.startPoint.z, wall.endPoint.z);
    return {
      id: wall.id, floorId: wall.floorId, lengthMeters: roundNumber(length),
      thicknessMeters: roundNumber(wall.thickness), heightMeters: roundNumber(wall.height),
      isExterior: wall.isExterior, openingCount: wall.openings.length,
      sourceType: wall.measurement.sourceType, verifiedByUser: wall.measurement.verifiedByUser,
    };
  });
  return {
    openingCount, totalLengthMeters: roundNumber(totalLengthMeters),
    bounds: {
      minX: roundNumber(minX), maxX: roundNumber(maxX), minZ: roundNumber(minZ),
      maxZ: roundNumber(maxZ), spanX: roundNumber(maxX - minX), spanZ: roundNumber(maxZ - minZ),
    },
    items,
  };
}

function summarizeProvenance(
  rooms: readonly RoomArea[], walls: readonly Wall[], objects: readonly SceneObject[],
): { provenanceCounts: ProvenanceCounts; unverifiedMeasurementCount: number } {
  const provenanceCounts: ProvenanceCounts = {
    measured: 0, documented: 0, inferred: 0, assumed: 0, unknown: 0,
  };
  let unverifiedMeasurementCount = 0;
  const record = (m: MeasurementMetadata): void => {
    provenanceCounts[m.sourceType] += 1;
    if (!m.verifiedByUser) unverifiedMeasurementCount += 1;
  };
  for (const room of rooms) record(room.measurement);
  for (const wall of walls) {
    record(wall.measurement);
    for (const opening of wall.openings) record(opening.measurement);
  }
  for (const obj of objects) record(obj.measurement);
  return { provenanceCounts, unverifiedMeasurementCount };
}

function summarizeObjectCategories(
  objects: readonly SceneObject[],
): Partial<Record<ObjectCategory, number>> {
  const tallies = new Map<ObjectCategory, number>();
  for (const obj of objects) tallies.set(obj.category, (tallies.get(obj.category) ?? 0) + 1);
  const result: Partial<Record<ObjectCategory, number>> = {};
  for (const [cat, count] of [...tallies.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    result[cat] = count;
  }
  return result;
}

function summarizeObjects(objects: readonly SceneObject[]): SerializedObjectSummary[] {
  return [...objects].sort((a, b) => compareStrings(a.id, b.id)).map((obj) => ({
    id: obj.id, floorId: obj.floorId, name: sanitizeText(obj.name),
    category: obj.category, geometryType: obj.geometryType,
    dimensions: {
      width: roundNumber(obj.dimensions.width),
      height: roundNumber(obj.dimensions.height),
      depth: roundNumber(obj.dimensions.depth),
    },
    position: {
      x: roundNumber(obj.position.x), y: roundNumber(obj.position.y), z: roundNumber(obj.position.z),
    },
    rotationDeg: roundNumber(obj.rotationDeg), status: obj.status,
    sourceType: obj.measurement.sourceType, verifiedByUser: obj.measurement.verifiedByUser,
  }));
}

function summarizeFloorPlans(plans: readonly FloorPlanReference[]): SerializedFloorPlanSummary[] {
  return [...plans].sort((a, b) => compareStrings(a.id, b.id)).map((plan) => {
    const parts = plan.fileName.split(/[/\\]/);
    return {
      id: plan.id, floorId: plan.floorId,
      fileName: sanitizeText(parts[parts.length - 1] ?? "floor-plan", MAX_FILE_NAME_LENGTH),
      mimeType: plan.mimeType, widthPx: plan.widthPx, heightPx: plan.heightPx,
      locked: plan.locked, calibrated: plan.calibration !== null,
      ...(plan.calibration !== null
        ? { metersPerPixel: roundNumber(plan.calibration.metersPerPixel, 6) }
        : {}),
    };
  });
}

function findMissingCriticalFields(
  project: Project, scenario: Scenario, floorPlans: readonly FloorPlanReference[],
): string[] {
  const missing: string[] = [];
  if (project.location === null) missing.push("location");
  if (floorPlans.some((plan) => plan.calibration === null)) missing.push("floor_plan_calibration");
  if (scenario.snapshot.floors.length === 0) missing.push("floors");
  if (scenario.snapshot.rooms.length === 0) missing.push("rooms");
  if (scenario.snapshot.walls.length === 0) missing.push("walls");
  return missing;
}

function buildContextPayload(data: PreparedContextData, limits: TrimLimits): SerializedProjectContext {
  const omitted: OmittedCounts = {
    floors: data.floors.length - limits.floors, rooms: data.rooms.length - limits.rooms,
    walls: data.walls.items.length - limits.walls, objects: data.objects.length - limits.objects,
    floorPlans: data.floorPlans.length - limits.floorPlans,
    assumptions: data.assumptions.length - limits.assumptions,
  };
  const truncated =
    Object.values(omitted).some((count) => count > 0) ||
    limits.projectName !== data.projectName || limits.scenarioName !== data.scenarioName;
  return {
    project: {
      id: data.project.id, name: limits.projectName, unitSystem: data.project.displayUnitSystem,
      northAngleDegrees: roundNumber(data.project.northAngleDegrees), location: data.location,
    },
    scenario: {
      id: data.scenario.id, name: limits.scenarioName, status: data.scenario.status,
      baseScenarioId: data.scenario.baseScenarioId, operationCount: data.scenario.operations.length,
      assumptions: data.assumptions.slice(0, limits.assumptions),
    },
    counts: {
      floors: data.floors.length, rooms: data.rooms.length, walls: data.walls.items.length,
      openings: data.walls.openingCount, objects: data.objects.length,
      floorPlans: data.floorPlans.length,
    },
    objectCountsByCategory: data.objectCountsByCategory,
    provenanceCounts: data.provenanceCounts,
    unverifiedMeasurementCount: data.unverifiedMeasurementCount,
    missingCriticalFields: data.missingCriticalFields,
    floors: data.floors.slice(0, limits.floors),
    rooms: data.rooms.slice(0, limits.rooms),
    walls: {
      count: data.walls.items.length, openingCount: data.walls.openingCount,
      totalLengthMeters: data.walls.totalLengthMeters, bounds: data.walls.bounds,
      items: data.walls.items.slice(0, limits.walls),
    },
    objects: data.objects.slice(0, limits.objects),
    floorPlans: data.floorPlans.slice(0, limits.floorPlans),
    truncated, omitted,
  };
}

function fitPrefixLength(
  currentLength: number, buildAt: (len: number) => SerializedProjectContext, maxBytes: number,
): number {
  let lo = 0, hi = currentLength;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (jsonByteLength(buildAt(mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  while (lo > 0 && jsonByteLength(buildAt(lo)) > maxBytes) lo -= 1;
  return lo;
}

function applyBudget(data: PreparedContextData, maxBytes: number): SerializedProjectContext {
  const limits: TrimLimits = {
    floors: data.floors.length, rooms: data.rooms.length, walls: data.walls.items.length,
    objects: data.objects.length, floorPlans: data.floorPlans.length,
    assumptions: data.assumptions.length, projectName: data.projectName,
    scenarioName: data.scenarioName,
  };
  if (jsonByteLength(buildContextPayload(data, limits)) <= maxBytes) {
    return buildContextPayload(data, limits);
  }
  const keys = ["objects", "walls", "assumptions", "rooms", "floorPlans", "floors"] as const;
  for (const key of keys) {
    if (jsonByteLength(buildContextPayload(data, limits)) <= maxBytes) {
      return buildContextPayload(data, limits);
    }
    limits[key] = fitPrefixLength(
      limits[key], (len) => buildContextPayload(data, { ...limits, [key]: len }), maxBytes,
    );
  }
  for (const nameKey of ["scenarioName", "projectName"] as const) {
    if (jsonByteLength(buildContextPayload(data, limits)) <= maxBytes) {
      return buildContextPayload(data, limits);
    }
    const full = limits[nameKey];
    const len = fitPrefixLength(
      full.length, (n) => buildContextPayload(data, { ...limits, [nameKey]: full.slice(0, n) }),
      maxBytes,
    );
    limits[nameKey] = full.slice(0, len);
  }
  const finalContext = buildContextPayload(data, limits);
  const finalSize = jsonByteLength(finalContext);
  if (finalSize > maxBytes) {
    throw new RangeError(
      `maxBytes (${maxBytes}) is too small for minimal serialized context (${finalSize} bytes)`,
    );
  }
  return finalContext;
}

/**
 * Serializes active project and scenario state into a deterministic, privacy-redacted,
 * byte-bounded JSON-safe summary suitable for AI assistant grounding.
 */
export function serializeProjectContext(
  input: SerializeProjectContextInput,
): SerializedProjectContext {
  const maxBytesRaw = input.maxBytes ?? DEFAULT_MAX_CONTEXT_BYTES;
  if (!Number.isFinite(maxBytesRaw) || maxBytesRaw <= 0) {
    throw new RangeError("maxBytes must be a positive finite number");
  }
  const { project, scenario } = input;
  const { snapshot } = scenario;
  const floorPlansSource = input.floorPlans ?? snapshot.floorPlans;
  const rooms: SerializedRoomSummary[] = [...snapshot.rooms]
    .sort((a, b) => compareStrings(a.id, b.id))
    .map((room) => ({
      id: room.id, floorId: room.floorId, name: sanitizeText(room.name),
      category: room.category, isOutdoor: room.isOutdoor,
      areaSqMeters: roundNumber(polygonArea(room.boundary)),
      perimeterMeters: roundNumber(polygonPerimeter(room.boundary)),
      sourceType: room.measurement.sourceType, verifiedByUser: room.measurement.verifiedByUser,
    }));
  const { provenanceCounts, unverifiedMeasurementCount } = summarizeProvenance(
    snapshot.rooms, snapshot.walls, snapshot.objects,
  );
  return applyBudget(
    {
      project, scenario,
      projectName: sanitizeText(project.name),
      scenarioName: sanitizeText(scenario.name),
      location: summarizeLocation(project.location, input.includeExactLocation === true),
      floors: summarizeFloors(snapshot.floors, snapshot.rooms, snapshot.walls, snapshot.objects),
      rooms,
      walls: summarizeWalls(snapshot.walls),
      objects: summarizeObjects(snapshot.objects),
      floorPlans: summarizeFloorPlans(floorPlansSource),
      assumptions: scenario.assumptions.map((entry) => sanitizeText(entry)),
      objectCountsByCategory: summarizeObjectCategories(snapshot.objects),
      provenanceCounts,
      unverifiedMeasurementCount,
      missingCriticalFields: findMissingCriticalFields(project, scenario, floorPlansSource),
    },
    Math.floor(maxBytesRaw),
  );
}
