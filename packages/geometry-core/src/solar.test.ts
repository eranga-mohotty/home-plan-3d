import { describe, expect, it } from "vitest";
import type { GeoLocation, MeasurementMetadata, SceneObject, Wall } from "@hometwin/shared-schemas";
import { GeometryError } from "./polygon.js";
import {
  azimuthElevationToSunVector,
  calculateSunPosition,
  checkObjectInShadow,
  localDateTimeToUtcDate,
} from "./solar.js";

const MEASURED: MeasurementMetadata = {
  sourceType: "measured",
  verifiedByUser: true,
  updatedAt: "2026-12-30T00:00:00.000Z",
};

const LONDON: GeoLocation = { latitude: 51.5074, longitude: -0.1278, ianaTimezone: "Europe/London", label: "London" };
const SYDNEY: GeoLocation = { latitude: -33.8688, longitude: 151.2093, ianaTimezone: "Australia/Sydney", label: "Sydney" };
const COLOMBO: GeoLocation = { latitude: 6.9271, longitude: 79.8612, ianaTimezone: "Asia/Colombo", label: "Colombo" };

function makeObject(
  id: string,
  position: { x: number; y: number; z: number },
  dimensions: { width: number; height: number; depth: number },
  options?: { rotationDeg?: number; castsShadow?: boolean },
): SceneObject {
  return {
    id,
    floorId: "floor-ground",
    parentAreaId: null,
    name: id,
    category: "furniture",
    geometryType: "box",
    position,
    rotationDeg: options?.rotationDeg ?? 0,
    dimensions,
    castsShadow: options?.castsShadow ?? true,
    status: "existing",
    measurement: MEASURED,
  };
}

function makeWall(
  id: string,
  startPoint: { x: number; z: number },
  endPoint: { x: number; z: number },
  thickness = 0.2,
  height = 2.7,
): Wall {
  return {
    id,
    floorId: "floor-ground",
    startPoint,
    endPoint,
    thickness,
    height,
    isExterior: true,
    openings: [],
    measurement: MEASURED,
  };
}

function expectGeometryError(fn: () => unknown, code: GeometryError["code"]): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GeometryError);
  expect((caught as GeometryError).code).toBe(code);
}

describe("Solar position vectors (TEST_FIXTURES_SPEC Section 5)", () => {
  it("1. Northern Summer Noon — London BST (UTC+1)", () => {
    const result = calculateSunPosition({ location: LONDON, localDateTime: "2026-06-21T13:00", northAngleDegrees: 0 });
    expect(result.utcIso).toBe("2026-06-21T12:00:00.000Z");
    expect(result.isDaylight).toBe(true);
    expect(Math.abs(result.azimuthDeg - 179)).toBeLessThanOrEqual(2);
    expect(Math.abs(result.elevationDeg - 61.9)).toBeLessThanOrEqual(0.5);
    expect(Math.hypot(result.sunVector3D.x, result.sunVector3D.y, result.sunVector3D.z)).toBeCloseTo(1, 6);
  });

  it("2. Southern Summer Noon — Sydney AEDT (UTC+11)", () => {
    const result = calculateSunPosition({ location: SYDNEY, localDateTime: "2026-12-21T13:00", northAngleDegrees: 0 });
    expect(result.utcIso).toBe("2026-12-21T02:00:00.000Z");
    expect(result.isDaylight).toBe(true);
    expect(Math.abs(result.azimuthDeg - 351.2)).toBeLessThanOrEqual(1);
    expect(Math.abs(result.elevationDeg - 79.5)).toBeLessThanOrEqual(0.5);

    const transit = calculateSunPosition({ location: SYDNEY, localDateTime: "2026-12-21T12:53", northAngleDegrees: 0 });
    const transitDistFromNorth = Math.min(transit.azimuthDeg, 360 - transit.azimuthDeg);
    expect(transitDistFromNorth).toBeLessThanOrEqual(1);
  });

  it("3. Equatorial Midday — Colombo (UTC+5:30)", () => {
    const result = calculateSunPosition({ location: COLOMBO, localDateTime: "2026-04-06T12:15", northAngleDegrees: 0 });
    expect(result.utcIso).toBe("2026-04-06T06:45:00.000Z");
    expect(result.isDaylight).toBe(true);
    expect(result.elevationDeg).toBeGreaterThan(85);
  });

  it("4. Midnight Check — London GMT (UTC+0)", () => {
    const result = calculateSunPosition({ location: LONDON, localDateTime: "2026-01-15T00:30", northAngleDegrees: 0 });
    expect(result.utcIso).toBe("2026-01-15T00:30:00.000Z");
    expect(result.isDaylight).toBe(false);
    expect(result.elevationDeg).toBeLessThan(-50);
  });

  it("5. North Rotation Check — Az 90°, El 0°, northAngleDegrees 90° -> (0, 0, +1)", () => {
    const vec = azimuthElevationToSunVector(90, 0, 90);
    expect(vec.x).toBeCloseTo(0, 6);
    expect(vec.y).toBeCloseTo(0, 6);
    expect(vec.z).toBeCloseTo(1, 6);

    const north = azimuthElevationToSunVector(0, 0, 0);
    expect(north.x).toBeCloseTo(0, 6);
    expect(north.y).toBeCloseTo(0, 6);
    expect(north.z).toBeCloseTo(-1, 6);

    const east = azimuthElevationToSunVector(90, 0, 0);
    expect(east.x).toBeCloseTo(1, 6);
    expect(east.y).toBeCloseTo(0, 6);
    expect(east.z).toBeCloseTo(0, 6);

    const zenith = azimuthElevationToSunVector(123, 90, 45);
    expect(zenith.x).toBeCloseTo(0, 6);
    expect(zenith.y).toBeCloseTo(1, 6);
    expect(zenith.z).toBeCloseTo(0, 6);
  });
});

describe("Timezone conversion & DST boundaries", () => {
  it("handles seconds precision and London / New York DST transitions", () => {
    expect(localDateTimeToUtcDate("2026-06-21T13:00:30", "Europe/London").toISOString()).toBe("2026-06-21T12:00:30.000Z");
    expect(localDateTimeToUtcDate("2026-03-29T00:59", "Europe/London").toISOString()).toBe("2026-03-29T00:59:00.000Z");
    expect(localDateTimeToUtcDate("2026-03-29T02:01", "Europe/London").toISOString()).toBe("2026-03-29T01:01:00.000Z");
    // Non-existent gap time 01:30 shifts forward +1h to 02:30 BST (01:30Z)
    expect(localDateTimeToUtcDate("2026-03-29T01:30", "Europe/London").toISOString()).toBe("2026-03-29T01:30:00.000Z");
    // Ambiguous fall-back resolves to earlier occurrence (BST 00:30Z, EDT 05:30Z)
    expect(localDateTimeToUtcDate("2026-10-25T01:30", "Europe/London").toISOString()).toBe("2026-10-25T00:30:00.000Z");
    expect(localDateTimeToUtcDate("2026-11-01T01:30", "America/New_York").toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("rejects invalid timezones, dates, latitudes, longitudes, and sun angles", () => {
    expectGeometryError(() => localDateTimeToUtcDate("2026-06-21T12:00", "Mars/Olympus_Mons"), "ERR_VALIDATION");
    expectGeometryError(() => localDateTimeToUtcDate("2026-06-21T12:00", "   "), "ERR_VALIDATION");
    expectGeometryError(() => localDateTimeToUtcDate("2026-06-21T12:00Z", "Europe/London"), "ERR_VALIDATION");
    expectGeometryError(() => localDateTimeToUtcDate("2026-02-30T12:00", "Europe/London"), "ERR_VALIDATION");
    expectGeometryError(() => localDateTimeToUtcDate("2026-13-01T12:00", "Europe/London"), "ERR_VALIDATION");
    expectGeometryError(() => localDateTimeToUtcDate("2026-06-21T24:00", "Europe/London"), "ERR_VALIDATION");
    expectGeometryError(
      () => calculateSunPosition({ location: { ...LONDON, latitude: 95 }, localDateTime: "2026-06-21T12:00" }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () => calculateSunPosition({ location: { ...LONDON, longitude: -181 }, localDateTime: "2026-06-21T12:00" }),
      "ERR_VALIDATION",
    );
    expectGeometryError(() => azimuthElevationToSunVector(Number.NaN, 30, 0), "ERR_VALIDATION");
  });
});

describe("checkObjectInShadow", () => {
  it("detects shading by pergola canopy, shadow-casting object, and wall", () => {
    const screen = makeObject("screen", { x: 0, y: 0.4, z: 0 }, { width: 2.4, height: 1.4, depth: 0.1 });
    const canopy = makeObject("pergola-roof", { x: 0, y: 2.5, z: 0 }, { width: 4, height: 0.2, depth: 4 });
    const ghostShade = makeObject("ghost", { x: 0, y: 2.2, z: 0 }, { width: 4, height: 0.2, depth: 4 }, { castsShadow: false });
    const southWall = makeWall("wall-south", { x: -2, z: 2 }, { x: 2, z: 2 }, 0.2, 3.0);

    const highSun = azimuthElevationToSunVector(180, 60, 0);
    expect(checkObjectInShadow(highSun, screen, [screen, canopy, ghostShade, southWall])).toEqual({
      isShaded: true,
      shadedByIds: ["pergola-roof"],
    });

    const lowSun = azimuthElevationToSunVector(180, 20, 0);
    expect(checkObjectInShadow(lowSun, screen, [southWall, ghostShade])).toEqual({
      isShaded: true,
      shadedByIds: ["wall-south"],
    });
  });

  it("handles unblocked sun, occluder behind target, rotated walls, and nighttime", () => {
    const screen = makeObject("screen", { x: 0, y: 0.4, z: 0 }, { width: 2.4, height: 1.4, depth: 0.1 });
    const northWall = makeWall("wall-north", { x: -2, z: -2 }, { x: 2, z: -2 }, 0.2, 3.0);
    const southSun = azimuthElevationToSunVector(180, 30, 0);
    expect(checkObjectInShadow(southSun, screen, [northWall])).toEqual({ isShaded: false, shadedByIds: [] });

    const elevatedWall = makeWall("wall-elevated", { x: -2, z: 2 }, { x: 2, z: 2 }, 0.2, 2.0);
    expect(checkObjectInShadow(southSun, screen, [elevatedWall], 0.5)).toEqual({
      isShaded: true,
      shadedByIds: ["wall-elevated"],
    });

    const diagWall = makeWall("wall-se", { x: 0.5, z: 2.5 }, { x: 2.5, z: 0.5 }, 0.2, 3.5);
    const seSun = azimuthElevationToSunVector(135, 30, 0);
    expect(checkObjectInShadow(seSun, screen, [diagWall])).toEqual({ isShaded: true, shadedByIds: ["wall-se"] });

    const nightSun = azimuthElevationToSunVector(0, -15, 0);
    expect(checkObjectInShadow(nightSun, screen, [northWall])).toEqual({ isShaded: false, shadedByIds: [] });

    expectGeometryError(() => checkObjectInShadow({ x: 0, y: 0, z: 0 }, screen, [northWall]), "ERR_VALIDATION");
  });
});
