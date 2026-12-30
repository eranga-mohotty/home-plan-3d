import { Body, Equator, Horizon, Observer } from "astronomy-engine";
import type { GeoLocation, Point3D, SceneObject, Wall } from "@hometwin/shared-schemas";
import { objectToOBB, wallToOBB, type OBB3D } from "./collision.js";
import { GeometryError } from "./polygon.js";
import { EPSILON, degToRad } from "./units.js";

const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const HOUR_MS = 3_600_000;

export interface SunPositionInput {
  readonly location: GeoLocation;
  readonly localDateTime: string;
  readonly northAngleDegrees?: number;
  readonly observerElevationMeters?: number;
}

export interface SunPositionResult {
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
  readonly isDaylight: boolean;
  readonly sunVector3D: Point3D;
  readonly utcIso: string;
}

export interface ShadowCheckResult {
  readonly isShaded: boolean;
  readonly shadedByIds: string[];
}

interface LocalDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

function normalizeAzimuthDeg(azimuthDeg: number): number {
  const mod = ((azimuthDeg % 360) + 360) % 360;
  return mod >= 360 ? 0 : normalizeZero(mod);
}

function assertFinite(value: number, label: string, field: string): void {
  if (!Number.isFinite(value)) {
    throw new GeometryError("ERR_VALIDATION", `${label} must be a finite number`, field);
  }
}

function assertFiniteInRange(value: number, min: number, max: number, label: string, field: string): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new GeometryError("ERR_VALIDATION", `${label} must be between ${min} and ${max}`, field);
  }
}

function makeUtcMs(parts: LocalDateParts): number {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second, 0);
  return date.getTime();
}

function parseLocalDateTime(localDateTime: string): LocalDateParts {
  const match = LOCAL_DATETIME_RE.exec(localDateTime);
  if (match === null) {
    throw new GeometryError(
      "ERR_VALIDATION",
      'localDateTime must match "YYYY-MM-DDTHH:mm" or "YYYY-MM-DDTHH:mm:ss"',
      "localDateTime",
    );
  }
  const parts: LocalDateParts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: match[6] !== undefined ? Number(match[6]) : 0,
  };
  if (
    parts.year < 1 || parts.month < 1 || parts.month > 12 ||
    parts.day < 1 || parts.day > 31 || parts.hour > 23 ||
    parts.minute > 59 || parts.second > 59
  ) {
    throw new GeometryError("ERR_VALIDATION", `Invalid local date/time "${localDateTime}"`, "localDateTime");
  }
  const probe = new Date(makeUtcMs(parts));
  if (
    probe.getUTCFullYear() !== parts.year ||
    probe.getUTCMonth() !== parts.month - 1 ||
    probe.getUTCDate() !== parts.day
  ) {
    throw new GeometryError("ERR_VALIDATION", `Calendar date "${localDateTime}" does not exist`, "localDateTime");
  }
  return parts;
}

function createZoneFormatter(ianaTimezone: string): Intl.DateTimeFormat {
  if (typeof ianaTimezone !== "string" || ianaTimezone.trim().length === 0) {
    throw new GeometryError("ERR_VALIDATION", "IANA timezone must be a non-empty string", "ianaTimezone");
  }
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: ianaTimezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new GeometryError("ERR_VALIDATION", `Invalid IANA timezone "${ianaTimezone}"`, "ianaTimezone");
  }
}

function getTimeZoneOffsetMs(utcMs: number, formatter: Intl.DateTimeFormat): number {
  const wholeSecondsMs = Math.floor(utcMs / 1000) * 1000;
  const parts = formatter.formatToParts(new Date(wholeSecondsMs));
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((part) => part.type === type)?.value;
    if (raw === undefined) {
      throw new GeometryError("ERR_VALIDATION", `Timezone formatter omitted "${type}"`, "ianaTimezone");
    }
    return Number(raw);
  };
  const rawHour = lookup("hour");
  return makeUtcMs({
    year: lookup("year"),
    month: lookup("month"),
    day: lookup("day"),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: lookup("minute"),
    second: lookup("second"),
  }) - wholeSecondsMs;
}

/**
 * Converts a local wall-clock timestamp ("YYYY-MM-DDTHH:mm[:ss]") in `ianaTimezone` to UTC.
 * Ambiguous fall-back times resolve to the earlier occurrence; spring-forward gaps shift
 * forward deterministically by the pre-transition offset (matching Temporal "compatible").
 */
export function localDateTimeToUtcDate(localDateTime: string, ianaTimezone: string): Date {
  const formatter = createZoneFormatter(ianaTimezone);
  const targetLocalAsUtcMs = makeUtcMs(parseLocalDateTime(localDateTime));
  const guessOffsetMs = getTimeZoneOffsetMs(targetLocalAsUtcMs, formatter);
  const approxUtcMs = targetLocalAsUtcMs - guessOffsetMs;
  const offsetBeforeMs = getTimeZoneOffsetMs(approxUtcMs - 3 * HOUR_MS, formatter);
  const offsetMidMs = getTimeZoneOffsetMs(approxUtcMs, formatter);
  const offsetAfterMs = getTimeZoneOffsetMs(approxUtcMs + 3 * HOUR_MS, formatter);

  const exactMatches: number[] = [];
  for (const offsetMs of new Set([offsetBeforeMs, offsetMidMs, offsetAfterMs])) {
    const candidateMs = targetLocalAsUtcMs - offsetMs;
    if (getTimeZoneOffsetMs(candidateMs, formatter) === offsetMs) {
      exactMatches.push(candidateMs);
    }
  }
  if (exactMatches.length > 0) {
    exactMatches.sort((a, b) => a - b);
    const earliest = exactMatches[0];
    if (earliest !== undefined) return new Date(earliest);
  }
  return new Date(targetLocalAsUtcMs - offsetBeforeMs);
}

/**
 * Converts horizontal solar coordinates into a unit vector pointing FROM the scene origin
 * TOWARD the sun in HomeTwin's Y-up space (+X Right, +Y Up, +Z Down).
 * `northAngleDegrees` is clockwise from Plan Up (-Z) to True North.
 */
export function azimuthElevationToSunVector(
  azimuthDeg: number,
  elevationDeg: number,
  northAngleDegrees = 0,
): Point3D {
  assertFinite(azimuthDeg, "azimuthDeg", "azimuthDeg");
  assertFinite(elevationDeg, "elevationDeg", "elevationDeg");
  assertFinite(northAngleDegrees, "northAngleDegrees", "northAngleDegrees");

  const elevationRad = degToRad(elevationDeg);
  const planBearingRad = degToRad(azimuthDeg + northAngleDegrees);
  const cosEl = Math.cos(elevationRad);
  return {
    x: normalizeZero(cosEl * Math.sin(planBearingRad)),
    y: normalizeZero(Math.sin(elevationRad)),
    z: normalizeZero(-cosEl * Math.cos(planBearingRad)),
  };
}

/**
 * Computes solar azimuth (clockwise from True North), refracted elevation above the horizon,
 * daylight flag, plan-aligned unit vector toward the sun, and UTC ISO timestamp.
 */
export function calculateSunPosition(input: SunPositionInput): SunPositionResult {
  const { location, localDateTime } = input;
  const northAngleDegrees = input.northAngleDegrees ?? 0;
  const observerElevationMeters = input.observerElevationMeters ?? 0;

  assertFiniteInRange(location.latitude, -90, 90, "latitude", "location.latitude");
  assertFiniteInRange(location.longitude, -180, 180, "longitude", "location.longitude");
  assertFinite(northAngleDegrees, "northAngleDegrees", "northAngleDegrees");
  assertFinite(observerElevationMeters, "observerElevationMeters", "observerElevationMeters");

  const utcDate = localDateTimeToUtcDate(localDateTime, location.ianaTimezone);
  const observer = new Observer(location.latitude, location.longitude, observerElevationMeters);
  const equator = Equator(Body.Sun, utcDate, observer, true, true);
  const horizon = Horizon(utcDate, observer, equator.ra, equator.dec, "normal");
  const azimuthDeg = normalizeAzimuthDeg(horizon.azimuth);
  const elevationDeg = normalizeZero(horizon.altitude);

  return {
    azimuthDeg,
    elevationDeg,
    isDaylight: elevationDeg > 0,
    sunVector3D: azimuthElevationToSunVector(azimuthDeg, elevationDeg, northAngleDegrees),
    utcIso: utcDate.toISOString(),
  };
}

function updateSlabInterval(
  origin: number,
  direction: number,
  minBound: number,
  maxBound: number,
  interval: { tMin: number; tMax: number },
): boolean {
  if (Math.abs(direction) <= EPSILON) {
    return origin > minBound + EPSILON && origin < maxBound - EPSILON;
  }
  const invDir = 1 / direction;
  const t1 = (minBound - origin) * invDir;
  const t2 = (maxBound - origin) * invDir;
  const enter = Math.min(t1, t2);
  const exit = Math.max(t1, t2);
  if (enter > interval.tMin) interval.tMin = enter;
  if (exit < interval.tMax) interval.tMax = exit;
  return interval.tMax - interval.tMin > EPSILON;
}

function rayIntersectsOBB(origin: Point3D, unitDir: Point3D, obb: OBB3D): boolean {
  const relX = origin.x - obb.centerX;
  const relZ = origin.z - obb.centerZ;
  const interval = { tMin: EPSILON, tMax: Infinity };

  const localOriginX = relX * obb.axisX.x + relZ * obb.axisX.z;
  const localDirX = unitDir.x * obb.axisX.x + unitDir.z * obb.axisX.z;
  if (!updateSlabInterval(localOriginX, localDirX, -obb.halfWidth, obb.halfWidth, interval)) return false;
  if (!updateSlabInterval(origin.y, unitDir.y, obb.yMin, obb.yMax, interval)) return false;
  const localOriginZ = relX * obb.axisZ.x + relZ * obb.axisZ.z;
  const localDirZ = unitDir.x * obb.axisZ.x + unitDir.z * obb.axisZ.z;
  return updateSlabInterval(localOriginZ, localDirZ, -obb.halfDepth, obb.halfDepth, interval);
}

const isWall = (item: SceneObject | Wall): item is Wall => "startPoint" in item;

/**
 * Casts a geometric ray from `targetObj`'s 3D bounding-box center along `sunVector3D`
 * against shadow-casting `SceneObject` and `Wall` OBB volumes (openings not subtracted).
 */
export function checkObjectInShadow(
  sunVector3D: Point3D,
  targetObj: SceneObject,
  occluders: readonly (SceneObject | Wall)[],
  floorElevation = 0,
): ShadowCheckResult {
  assertFinite(sunVector3D.x, "sunVector3D.x", "sunVector3D");
  assertFinite(sunVector3D.y, "sunVector3D.y", "sunVector3D");
  assertFinite(sunVector3D.z, "sunVector3D.z", "sunVector3D");
  assertFinite(floorElevation, "floorElevation", "floorElevation");

  const vecLen = Math.hypot(sunVector3D.x, sunVector3D.y, sunVector3D.z);
  if (vecLen <= EPSILON) {
    throw new GeometryError("ERR_VALIDATION", "sunVector3D must have non-zero length", "sunVector3D");
  }
  const unitDir: Point3D = { x: sunVector3D.x / vecLen, y: sunVector3D.y / vecLen, z: sunVector3D.z / vecLen };
  if (unitDir.y <= EPSILON) return { isShaded: false, shadedByIds: [] };

  const targetObb = objectToOBB(targetObj, false);
  const origin: Point3D = {
    x: targetObb.centerX,
    y: targetObj.position.y + targetObj.dimensions.height / 2,
    z: targetObb.centerZ,
  };

  const shadedByIds: string[] = [];
  for (const occluder of occluders) {
    if (occluder.id === targetObj.id) continue;
    if (!isWall(occluder) && !occluder.castsShadow) continue;
    const obb = isWall(occluder) ? wallToOBB(occluder, floorElevation) : objectToOBB(occluder, false);
    if (rayIntersectsOBB(origin, unitDir, obb)) shadedByIds.push(occluder.id);
  }
  return { isShaded: shadedByIds.length > 0, shadedByIds };
}
