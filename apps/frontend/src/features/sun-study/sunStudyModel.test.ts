import type { GeoLocation } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  azimuthToCardinal,
  buildLocalDateTimeString,
  clampSunMinutes,
  computeCompassGeometry,
  computeSunRigPlacement,
  computeSunStudyState,
  DEFAULT_SUN_DISTANCE_METERS,
  formatAzimuthLabel,
  formatCoordinates,
  formatMinutesToTime,
  formatSunVector,
  parseLocationDraft,
  parseTimeToMinutes,
  SUN_SLIDER_MAX_MINUTES,
  SUN_SLIDER_MIN_MINUTES,
} from "./sunStudyModel";

const COLOMBO_POOL_PATIO: GeoLocation = {
  latitude: 6.848,
  longitude: 79.9265,
  ianaTimezone: "Asia/Colombo",
  label: "Sample Tropical Backyard",
};

const LONDON: GeoLocation = {
  latitude: 51.5074,
  longitude: -0.1278,
  ianaTimezone: "Europe/London",
  label: "London",
};

describe("sunStudyModel", () => {
  it("clamps slider minutes strictly to 05:00–20:00 and formats/parses times", () => {
    expect(clampSunMinutes(0)).toBe(SUN_SLIDER_MIN_MINUTES);
    expect(clampSunMinutes(1440)).toBe(SUN_SLIDER_MAX_MINUTES);
    expect(clampSunMinutes(752.4)).toBe(752);
    expect(formatMinutesToTime(300)).toBe("05:00");
    expect(formatMinutesToTime(930)).toBe("15:30");
    expect(formatMinutesToTime(1200)).toBe("20:00");
    expect(parseTimeToMinutes("08:45")).toBe(525);
    expect(parseTimeToMinutes("24:00")).toBeNull();
    expect(parseTimeToMinutes("bad")).toBeNull();
    expect(buildLocalDateTimeString("2026-06-21", 100)).toBe("2026-06-21T05:00");
    expect(buildLocalDateTimeString("2026-06-21", 1400)).toBe("2026-06-21T20:00");
  });

  it("formats azimuth, cardinal directions, coordinates, and sun vectors", () => {
    expect(azimuthToCardinal(0)).toBe("N");
    expect(azimuthToCardinal(90)).toBe("E");
    expect(azimuthToCardinal(180)).toBe("S");
    expect(azimuthToCardinal(270)).toBe("W");
    expect(azimuthToCardinal(355)).toBe("N");
    expect(formatAzimuthLabel(179.44)).toBe("179.4° S");
    expect(formatCoordinates(COLOMBO_POOL_PATIO)).toBe("6.8480° N, 79.9265° E");
    expect(formatCoordinates({ latitude: -33.8688, longitude: -0.1278, ianaTimezone: "UTC" })).toBe(
      "33.8688° S, 0.1278° W",
    );
    expect(formatSunVector({ x: -0.0001, y: 0.882, z: -0.471 })).toBe("(0.00, 0.88, -0.47)");
  });

  it("returns ERR_MISSING_LOCATION when project location is null", () => {
    const state = computeSunStudyState({
      location: null,
      date: "2026-06-21",
      minutes: 12 * 60,
      northAngleDegrees: 0,
    });
    expect(state.status).toBe("missing_location");
    expect(state.errorCode).toBe("ERR_MISSING_LOCATION");
    expect(state.result).toBeNull();
    expect(state.localTimeLabel).toBe("12:00");
  });

  it("computes deterministic solar coordinates matching golden ephemeris vectors", () => {
    const londonNoon = computeSunStudyState({
      location: LONDON,
      date: "2026-06-21",
      minutes: 13 * 60,
      northAngleDegrees: 0,
    });
    expect(londonNoon.status).toBe("ready");
    expect(londonNoon.result?.isDaylight).toBe(true);
    expect(londonNoon.result?.azimuthDeg).toBeGreaterThan(177);
    expect(londonNoon.result?.azimuthDeg).toBeLessThan(181);
    expect(londonNoon.result?.elevationDeg).toBeGreaterThan(61.4);
    expect(londonNoon.result?.elevationDeg).toBeLessThan(62.4);

    const morning = computeSunStudyState({
      location: COLOMBO_POOL_PATIO,
      date: "2026-06-21",
      minutes: 8 * 60,
      northAngleDegrees: 0,
    });
    const afternoon = computeSunStudyState({
      location: COLOMBO_POOL_PATIO,
      date: "2026-06-21",
      minutes: 16 * 60,
      northAngleDegrees: 0,
    });
    if (!morning.result || !afternoon.result) {
      throw new Error("Expected daylight solar results for Colombo");
    }
    expect(morning.result.isDaylight).toBe(true);
    expect(afternoon.result.isDaylight).toBe(true);
    // Morning sun is East (+X), afternoon sun is West (-X) when northAngleDegrees = 0
    expect(morning.result.sunVector3D.x).toBeGreaterThan(0.5);
    expect(afternoon.result.sunVector3D.x).toBeLessThan(-0.5);
  });

  it("computes error state for invalid dates without throwing", () => {
    const invalid = computeSunStudyState({
      location: COLOMBO_POOL_PATIO,
      date: "",
      minutes: 12 * 60,
      northAngleDegrees: 0,
    });
    expect(invalid.status).toBe("error");
    expect(invalid.result).toBeNull();
    expect(invalid.errorMessage).toBeTruthy();
  });

  it("scales SunRig light position by distance and dims cleanly below horizon", () => {
    const dayVec = { x: 0.6, y: 0.8, z: 0 };
    const day = computeSunRigPlacement(dayVec, true, {
      elevationDeg: 53.13,
      distance: DEFAULT_SUN_DISTANCE_METERS,
      targetXZ: { x: 5, z: 2 },
    });
    expect(day.lightPosition[0]).toBeCloseTo(5 + 15, 6);
    expect(day.lightPosition[1]).toBeCloseTo(20, 6);
    expect(day.lightPosition[2]).toBeCloseTo(2, 6);
    expect(day.lightIntensity).toBeGreaterThan(1.5);
    expect(day.ambientIntensity).toBeGreaterThan(0.16);

    const nightVec = { x: -0.5, y: -0.5, z: 0.7071 };
    const night = computeSunRigPlacement(nightVec, false, { distance: 25 });
    expect(night.lightIntensity).toBe(0);
    expect(night.ambientIntensity).toBeLessThan(day.ambientIntensity);
    expect(night.lightPosition[1]).toBeCloseTo(-12.5, 6);
  });

  it("rotates compass True North and sun bearing clockwise from Plan Up (-Z)", () => {
    const zero = computeCompassGeometry(0, 90, 120);
    // True North at 12 o'clock (x=60, y<60)
    expect(zero.northTip.x).toBeCloseTo(60, 2);
    expect(zero.northTip.y).toBeLessThan(60);
    // Sun at Az=90° (East) at 3 o'clock (x>60, y=60)
    if (!zero.sunPoint) {
      throw new Error("Expected sun point for zero-rotation compass");
    }
    expect(zero.sunPoint.x).toBeGreaterThan(60);
    expect(zero.sunPoint.y).toBeCloseTo(60, 2);

    const rotated = computeCompassGeometry(90, 90, 120);
    // True North rotated 90° CW -> 3 o'clock
    expect(rotated.northTip.x).toBeGreaterThan(60);
    expect(rotated.northTip.y).toBeCloseTo(60, 2);
    // Sun Az=90° + northAngle=90° = 180° -> 6 o'clock (Plan Down +Z)
    if (!rotated.sunPoint) {
      throw new Error("Expected sun point for rotated compass");
    }
    expect(rotated.sunPoint.x).toBeCloseTo(60, 2);
    expect(rotated.sunPoint.y).toBeGreaterThan(60);
  });

  it("validates location editor drafts with GeoLocationSchema", () => {
    expect(
      parseLocationDraft({ latitude: "6.848", longitude: "79.9265", ianaTimezone: "Asia/Colombo", label: "Patio" }),
    ).toEqual({
      location: { latitude: 6.848, longitude: 79.9265, ianaTimezone: "Asia/Colombo", label: "Patio" },
      error: null,
    });
    expect(
      parseLocationDraft({ latitude: "", longitude: "79.9", ianaTimezone: "UTC", label: "" }).location,
    ).toBeNull();
    expect(
      parseLocationDraft({ latitude: "95", longitude: "79.9", ianaTimezone: "UTC", label: "" }).error,
    ).toBeTruthy();
    expect(
      parseLocationDraft({ latitude: "6.8", longitude: "79.9", ianaTimezone: "Invalid/Zone", label: "" }).error,
    ).toBeTruthy();
  });
});
