import { describe, expect, it } from "vitest";
import {
  EPSILON,
  METERS_PER_FOOT,
  degToRad,
  feetToMeters,
  metersToFeet,
  radToDeg,
} from "./index.js";

describe("units", () => {
  it("defines EPSILON as 1e-6 and exact international foot", () => {
    expect(EPSILON).toBe(1e-6);
    expect(METERS_PER_FOOT).toBe(0.3048);
  });

  it("converts degrees and radians accurately", () => {
    expect(degToRad(0)).toBeCloseTo(0, 12);
    expect(degToRad(90)).toBeCloseTo(Math.PI / 2, 12);
    expect(degToRad(180)).toBeCloseTo(Math.PI, 12);
    expect(degToRad(-90)).toBeCloseTo(-Math.PI / 2, 12);

    expect(radToDeg(0)).toBeCloseTo(0, 12);
    expect(radToDeg(Math.PI / 2)).toBeCloseTo(90, 12);
    expect(radToDeg(Math.PI)).toBeCloseTo(180, 12);
    expect(radToDeg(degToRad(137.5))).toBeCloseTo(137.5, 12);
  });

  it("converts meters and feet accurately with round-trip invariance", () => {
    expect(feetToMeters(1)).toBeCloseTo(0.3048, 12);
    expect(feetToMeters(10)).toBeCloseTo(3.048, 12);
    expect(metersToFeet(0.3048)).toBeCloseTo(1, 12);
    expect(metersToFeet(3.048)).toBeCloseTo(10, 12);
    expect(feetToMeters(metersToFeet(4.25))).toBeCloseTo(4.25, 12);
  });
});
