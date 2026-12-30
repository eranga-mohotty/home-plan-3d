import {
  calculateSunPosition,
  degToRad,
  GeometryError,
  radToDeg,
  type SunPositionResult,
} from "@hometwin/geometry-core";
import {
  GeoLocationSchema,
  type GeoLocation,
  type Point2D,
  type Point3D,
} from "@hometwin/shared-schemas";

export const SUN_SLIDER_MIN_MINUTES = 5 * 60;
export const SUN_SLIDER_MAX_MINUTES = 20 * 60;
export const SUN_SLIDER_STEP_MINUTES = 5;
export const DEFAULT_SUN_STUDY_DATE = "2026-06-21";
export const DEFAULT_SUN_STUDY_MINUTES = 15 * 60;
export const DEFAULT_SUN_DISTANCE_METERS = 25;

export const SUN_TIME_PRESETS: readonly { readonly label: string; readonly minutes: number }[] = [
  { label: "07:00", minutes: 7 * 60 },
  { label: "12:00", minutes: 12 * 60 },
  { label: "15:30", minutes: 15 * 60 + 30 },
  { label: "18:00", minutes: 18 * 60 },
];

export const COMMON_IANA_TIMEZONES: readonly string[] = [
  "UTC",
  "Asia/Colombo",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Australia/Sydney",
  "Asia/Tokyo",
];

export const GEOMETRIC_SHADOW_DISCLAIMER =
  "Geometric shadow preview only — excludes terrain, adjacent buildings, trees, clouds, glare scattering, and weather/atmospheric irradiance. Verify site conditions physically before construction.";

export type SunStudyStatus = "ready" | "missing_location" | "error";

export interface SunStudyInput {
  readonly location: GeoLocation | null;
  readonly date: string;
  readonly minutes: number;
  readonly northAngleDegrees: number;
}

export interface SunStudyState {
  readonly status: SunStudyStatus;
  readonly date: string;
  readonly minutes: number;
  readonly localTimeLabel: string;
  readonly localDateTime: string;
  readonly northAngleDegrees: number;
  readonly result: SunPositionResult | null;
  readonly cardinal: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

export interface LocationDraft {
  readonly latitude: string;
  readonly longitude: string;
  readonly ianaTimezone: string;
  readonly label: string;
}

export interface SunRigPlacementOptions {
  readonly elevationDeg?: number;
  readonly distance?: number;
  readonly targetXZ?: Point2D;
  readonly targetY?: number;
  readonly shadowHalfExtent?: number;
}

export interface SunRigPlacement {
  readonly lightPosition: readonly [number, number, number];
  readonly targetPosition: readonly [number, number, number];
  readonly markerPosition: readonly [number, number, number];
  readonly isDaylight: boolean;
  readonly lightIntensity: number;
  readonly lightColor: string;
  readonly ambientIntensity: number;
  readonly ambientColor: string;
  readonly shadowCameraFar: number;
  readonly shadowHalfExtent: number;
}

export interface CompassPoint {
  readonly x: number;
  readonly y: number;
}

export interface CompassCardinalMarker {
  readonly key: "N" | "E" | "S" | "W";
  readonly point: CompassPoint;
  readonly tickInner: CompassPoint;
  readonly tickOuter: CompassPoint;
}

export interface CompassGeometry {
  readonly center: number;
  readonly outerRadius: number;
  readonly markers: readonly CompassCardinalMarker[];
  readonly northTip: CompassPoint;
  readonly sunPoint: CompassPoint | null;
  readonly sunVectorAngleDeg: number | null;
}

const CARDINAL_LABELS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
const TIME_RE = /^(\d{2}):(\d{2})$/;

const normalizeZero = (value: number): number => (Object.is(value, -0) ? 0 : value);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeAzimuthDegrees(azimuthDeg: number): number {
  if (!Number.isFinite(azimuthDeg)) {
    return 0;
  }
  const mod = ((azimuthDeg % 360) + 360) % 360;
  return mod >= 360 ? 0 : normalizeZero(mod);
}

export function clampSunMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) {
    return DEFAULT_SUN_STUDY_MINUTES;
  }
  return clamp(Math.round(minutes), SUN_SLIDER_MIN_MINUTES, SUN_SLIDER_MAX_MINUTES);
}

export function formatMinutesToTime(minutes: number): string {
  const safe = Number.isFinite(minutes) ? clamp(Math.round(minutes), 0, 1439) : 0;
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function parseTimeToMinutes(value: string): number | null {
  const match = TIME_RE.exec(value.trim());
  if (!match) {
    return null;
  }
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours > 23 || mins > 59) {
    return null;
  }
  return hours * 60 + mins;
}

export function buildLocalDateTimeString(date: string, minutes: number): string {
  return `${date.trim()}T${formatMinutesToTime(clampSunMinutes(minutes))}`;
}

export function azimuthToCardinal(azimuthDeg: number): string {
  const normalized = normalizeAzimuthDegrees(azimuthDeg);
  const index = Math.round(normalized / 45) % CARDINAL_LABELS.length;
  return CARDINAL_LABELS[index] ?? "N";
}

export function formatDegrees(value: number, fractionDigits = 1): string {
  return `${normalizeZero(value).toFixed(fractionDigits)}°`;
}

export function formatAzimuthLabel(azimuthDeg: number): string {
  const normalized = normalizeAzimuthDegrees(azimuthDeg);
  return `${formatDegrees(normalized)} ${azimuthToCardinal(normalized)}`;
}

export function formatCoordinates(location: GeoLocation): string {
  const latHem = location.latitude >= 0 ? "N" : "S";
  const lngHem = location.longitude >= 0 ? "E" : "W";
  return `${Math.abs(location.latitude).toFixed(4)}° ${latHem}, ${Math.abs(location.longitude).toFixed(4)}° ${lngHem}`;
}

export function formatSunVector(vector: Point3D): string {
  const fmt = (n: number): string => {
    const fixed = normalizeZero(n).toFixed(2);
    return fixed === "-0.00" ? "0.00" : fixed;
  };
  return `(${fmt(vector.x)}, ${fmt(vector.y)}, ${fmt(vector.z)})`;
}

export function locationToDraft(location: GeoLocation | null): LocationDraft {
  if (!location) {
    return { latitude: "", longitude: "", ianaTimezone: "UTC", label: "" };
  }
  return {
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    ianaTimezone: location.ianaTimezone,
    label: location.label ?? "",
  };
}

export function parseLocationDraft(draft: LocationDraft): {
  readonly location: GeoLocation | null;
  readonly error: string | null;
} {
  const latStr = draft.latitude.trim();
  const lngStr = draft.longitude.trim();
  if (latStr.length === 0 || lngStr.length === 0) {
    return { location: null, error: "Enter both latitude and longitude." };
  }
  const latitude = Number(latStr);
  const longitude = Number(lngStr);
  const candidate = {
    latitude,
    longitude,
    ianaTimezone: draft.ianaTimezone.trim(),
    ...(draft.label.trim().length > 0 ? { label: draft.label.trim() } : {}),
  };
  const parsed = GeoLocationSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { location: null, error: issue?.message ?? "Invalid location values." };
  }
  return { location: parsed.data, error: null };
}

/**
 * Pure wrapper around `@hometwin/geometry-core`'s `calculateSunPosition`.
 * Handles missing project location and invalid date/timezone errors explicitly.
 */
export function computeSunStudyState(input: SunStudyInput): SunStudyState {
  const clampedMinutes = clampSunMinutes(input.minutes);
  const localTimeLabel = formatMinutesToTime(clampedMinutes);
  const localDateTime = buildLocalDateTimeString(input.date, clampedMinutes);
  const northAngleDegrees = normalizeAzimuthDegrees(input.northAngleDegrees);

  if (!input.location) {
    return {
      status: "missing_location",
      date: input.date,
      minutes: clampedMinutes,
      localTimeLabel,
      localDateTime,
      northAngleDegrees,
      result: null,
      cardinal: null,
      errorCode: "ERR_MISSING_LOCATION",
      errorMessage: "Project location is not set. Add coordinates and an IANA timezone to preview sun angles.",
    };
  }

  try {
    const result = calculateSunPosition({
      location: input.location,
      localDateTime,
      northAngleDegrees,
    });
    return {
      status: "ready",
      date: input.date,
      minutes: clampedMinutes,
      localTimeLabel,
      localDateTime,
      northAngleDegrees,
      result,
      cardinal: azimuthToCardinal(result.azimuthDeg),
      errorCode: null,
      errorMessage: null,
    };
  } catch (err) {
    const code = err instanceof GeometryError ? err.code : "ERR_SOLAR_CALC";
    const message = err instanceof Error ? err.message : "Failed to calculate solar position.";
    return {
      status: "error",
      date: input.date,
      minutes: clampedMinutes,
      localTimeLabel,
      localDateTime,
      northAngleDegrees,
      result: null,
      cardinal: null,
      errorCode: code,
      errorMessage: message,
    };
  }
}

/**
 * Computes deterministic directional-light position, intensity, color, ambient dimming,
 * and shadow frustum bounds from a plan-aligned solar unit vector.
 */
export function computeSunRigPlacement(
  sunVector3D: Point3D,
  isDaylight: boolean,
  options: SunRigPlacementOptions = {},
): SunRigPlacement {
  const distance = options.distance ?? DEFAULT_SUN_DISTANCE_METERS;
  const targetXZ = options.targetXZ ?? { x: 0, z: 0 };
  const targetY = options.targetY ?? 0;
  const shadowHalfExtent = options.shadowHalfExtent ?? 18;

  const targetPosition: readonly [number, number, number] = [
    normalizeZero(targetXZ.x),
    normalizeZero(targetY),
    normalizeZero(targetXZ.z),
  ];
  const lightPosition: readonly [number, number, number] = [
    normalizeZero(targetPosition[0] + sunVector3D.x * distance),
    normalizeZero(targetPosition[1] + sunVector3D.y * distance),
    normalizeZero(targetPosition[2] + sunVector3D.z * distance),
  ];
  const shadowCameraFar = Math.max(80, distance * 2 + shadowHalfExtent * 2);

  if (!isDaylight) {
    return {
      lightPosition,
      targetPosition,
      markerPosition: lightPosition,
      isDaylight: false,
      lightIntensity: 0,
      lightColor: "#64748b",
      ambientIntensity: 0.05,
      ambientColor: "#94a3b8",
      shadowCameraFar,
      shadowHalfExtent,
    };
  }

  const elevationDeg =
    options.elevationDeg !== undefined
      ? clamp(options.elevationDeg, 0, 90)
      : radToDeg(Math.asin(clamp(sunVector3D.y, 0, 1)));
  const ramp = clamp(elevationDeg / 60, 0, 1);
  const lightColor =
    elevationDeg < 12 ? "#fdba74" : elevationDeg < 25 ? "#ffedd5" : "#fffaf0";

  return {
    lightPosition,
    targetPosition,
    markerPosition: lightPosition,
    isDaylight: true,
    lightIntensity: Number((0.45 + 1.75 * ramp).toFixed(4)),
    lightColor,
    ambientIntensity: Number((0.16 + 0.08 * ramp).toFixed(4)),
    ambientColor: "#fffdf8",
    shadowCameraFar,
    shadowHalfExtent,
  };
}

function bearingToSvgPoint(bearingDeg: number, radius: number, center: number): CompassPoint {
  const rad = degToRad(bearingDeg);
  return {
    x: Number((center + radius * Math.sin(rad)).toFixed(2)),
    y: Number((center - radius * Math.cos(rad)).toFixed(2)),
  };
}

/**
 * Computes SVG positions for a 120×120 plan-aligned compass rose where
 * Plan Up (-Z) is 12 o'clock and True North is rotated clockwise by `northAngleDegrees`.
 */
export function computeCompassGeometry(
  northAngleDegrees: number,
  azimuthDeg: number | null,
  size = 120,
): CompassGeometry {
  const center = size / 2;
  const outerRadius = size * 0.36;
  const tickInnerR = outerRadius - 4;
  const labelR = outerRadius + 10;
  const cardinals: readonly { readonly key: "N" | "E" | "S" | "W"; readonly offset: number }[] = [
    { key: "N", offset: 0 },
    { key: "E", offset: 90 },
    { key: "S", offset: 180 },
    { key: "W", offset: 270 },
  ];

  const markers: CompassCardinalMarker[] = cardinals.map(({ key, offset }) => {
    const bearing = normalizeAzimuthDegrees(northAngleDegrees + offset);
    return {
      key,
      point: bearingToSvgPoint(bearing, labelR, center),
      tickInner: bearingToSvgPoint(bearing, tickInnerR, center),
      tickOuter: bearingToSvgPoint(bearing, outerRadius, center),
    };
  });

  const northTip = bearingToSvgPoint(normalizeAzimuthDegrees(northAngleDegrees), outerRadius - 5, center);
  const sunVectorAngleDeg =
    azimuthDeg === null ? null : normalizeAzimuthDegrees(azimuthDeg + northAngleDegrees);
  const sunPoint =
    sunVectorAngleDeg === null ? null : bearingToSvgPoint(sunVectorAngleDeg, outerRadius - 8, center);

  return {
    center,
    outerRadius,
    markers,
    northTip,
    sunPoint,
    sunVectorAngleDeg,
  };
}
