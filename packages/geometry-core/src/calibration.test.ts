import type { CalibrationLine } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  computeCalibration,
  distanceMeters,
  EPSILON,
  GeometryError,
  pixelToWorld,
  worldToPixel,
} from "./index.js";

const TOLERANCE_DIGITS = 6; // matches 1e-6 tolerance in docs/TEST_FIXTURES_SPEC.md

function expectGeometryErrorCode(
  fn: () => unknown,
  expectedCode: GeometryError["code"],
): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(GeometryError);
    expect((error as GeometryError).code).toBe(expectedCode);
    return;
  }
  expect.unreachable(`Expected GeometryError with code ${expectedCode}`);
}

describe("computeCalibration (TEST_FIXTURES_SPEC Section 1)", () => {
  it("computes horizontal 100px = 2.5m => 0.025 m/px", () => {
    const result = computeCalibration({ u: 100, v: 200 }, { u: 200, v: 200 }, 2.5, "cal-1");

    expect(result.id).toBe("cal-1");
    expect(result.pixelA).toEqual({ u: 100, v: 200 });
    expect(result.pixelB).toEqual({ u: 200, v: 200 });
    expect(result.knownDistanceMeters).toBe(2.5);
    expect(result.pixelDistance).toBeCloseTo(100, TOLERANCE_DIGITS);
    expect(result.metersPerPixel).toBeCloseTo(0.025, TOLERANCE_DIGITS);
  });

  it("computes diagonal 3-4-5 triangle (0,0)->(300,400), 10.0m => 0.02 m/px", () => {
    const result = computeCalibration({ u: 0, v: 0 }, { u: 300, v: 400 }, 10.0);

    expect(result.id).toBeUndefined();
    expect(result.pixelDistance).toBeCloseTo(500, TOLERANCE_DIGITS);
    expect(result.metersPerPixel).toBeCloseTo(0.02, TOLERANCE_DIGITS);
  });

  it("clones input pixels so caller mutations do not alter the result", () => {
    const a = { u: 10, v: 20 };
    const b = { u: 110, v: 20 };
    const result = computeCalibration(a, b, 2.0);
    a.u = 999;
    b.v = 999;

    expect(result.pixelA).toEqual({ u: 10, v: 20 });
    expect(result.pixelB).toEqual({ u: 110, v: 20 });
  });

  it("throws ERR_INVALID_GEOMETRY for zero-length or coincident pixels", () => {
    expectGeometryErrorCode(
      () => computeCalibration({ u: 50, v: 50 }, { u: 50, v: 50 }, 2.0),
      "ERR_INVALID_GEOMETRY",
    );
    expectGeometryErrorCode(
      () => computeCalibration({ u: 50, v: 50 }, { u: 50 + EPSILON / 2, v: 50 }, 2.0),
      "ERR_INVALID_GEOMETRY",
    );
  });

  it("throws ERR_INVALID_GEOMETRY for non-finite pixel coordinates", () => {
    expectGeometryErrorCode(
      () => computeCalibration({ u: Number.NaN, v: 0 }, { u: 100, v: 0 }, 2.0),
      "ERR_INVALID_GEOMETRY",
    );
    expectGeometryErrorCode(
      () => computeCalibration({ u: 0, v: 0 }, { u: 100, v: Number.POSITIVE_INFINITY }, 2.0),
      "ERR_INVALID_GEOMETRY",
    );
    expectGeometryErrorCode(
      () => computeCalibration({ u: -1e308, v: 0 }, { u: 1e308, v: 0 }, 2.0),
      "ERR_INVALID_GEOMETRY",
    );
  });

  it("throws ERR_VALIDATION for zero, negative, or non-finite knownDistanceMeters", () => {
    expectGeometryErrorCode(
      () => computeCalibration({ u: 0, v: 0 }, { u: 100, v: 0 }, 0),
      "ERR_VALIDATION",
    );
    expectGeometryErrorCode(
      () => computeCalibration({ u: 0, v: 0 }, { u: 100, v: 0 }, -1),
      "ERR_VALIDATION",
    );
    expectGeometryErrorCode(
      () => computeCalibration({ u: 0, v: 0 }, { u: 100, v: 0 }, Number.NaN),
      "ERR_VALIDATION",
    );
    expectGeometryErrorCode(
      () => computeCalibration({ u: 0, v: 0 }, { u: 100, v: 0 }, Number.POSITIVE_INFINITY),
      "ERR_VALIDATION",
    );
  });
});

describe("pixelToWorld and worldToPixel", () => {
  it("maps +u right -> +X and +v down -> +Z relative to default and offset origins", () => {
    const cal = computeCalibration({ u: 100, v: 200 }, { u: 200, v: 200 }, 2.5);

    expect(pixelToWorld({ u: 100, v: 200 }, cal)).toEqual({ x: 2.5, z: 5.0 });
    expect(pixelToWorld({ u: 200, v: 240 }, cal, { u: 100, v: 200 })).toEqual({
      x: 2.5,
      z: 1.0,
    });
    expect(pixelToWorld({ u: 60, v: 120 }, cal, { u: 100, v: 200 })).toEqual({
      x: -1.0,
      z: -2.0,
    });
    expect(
      distanceMeters(
        pixelToWorld(cal.pixelA, cal),
        pixelToWorld(cal.pixelB, cal),
      ),
    ).toBeCloseTo(2.5, TOLERANCE_DIGITS);
  });

  it("preserves round-trip invariant within 1e-6 across default and offset origins", () => {
    const cal = computeCalibration({ u: 0, v: 0 }, { u: 300, v: 400 }, 10.0);
    const origins = [undefined, { u: 0, v: 0 }, { u: 128.5, v: 256.25 }, { u: -40, v: 900 }];
    const pixels = [
      { u: 0, v: 0 },
      { u: 100, v: 200 },
      { u: 1234.567, v: 890.123 },
      { u: -50.25, v: 375.8 },
    ];

    for (const origin of origins) {
      for (const pixel of pixels) {
        const world = pixelToWorld(pixel, cal, origin);
        const back = worldToPixel(world, cal, origin);
        expect(Math.abs(back.u - pixel.u)).toBeLessThan(EPSILON);
        expect(Math.abs(back.v - pixel.v)).toBeLessThan(EPSILON);
      }
    }
  });

  it("accepts a CalibrationLine DTO directly", () => {
    const line: CalibrationLine = {
      pixelA: { u: 0, v: 0 },
      pixelB: { u: 300, v: 400 },
      knownDistanceMeters: 10.0,
      metersPerPixel: 0.02,
      originPixel: { u: 50, v: 100 },
      calibratedAt: "2026-12-30T00:00:00.000Z",
    };

    const world = pixelToWorld({ u: 150, v: 250 }, line, line.originPixel);
    expect(world).toEqual({ x: 2.0, z: 3.0 });
    expect(worldToPixel(world, line, line.originPixel)).toEqual({ u: 150, v: 250 });
  });

  it("throws ERR_VALIDATION when metersPerPixel is non-positive or non-finite", () => {
    const invalidScales = [0, -0.02, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const metersPerPixel of invalidScales) {
      expectGeometryErrorCode(
        () => pixelToWorld({ u: 10, v: 20 }, { metersPerPixel }),
        "ERR_VALIDATION",
      );
      expectGeometryErrorCode(
        () => worldToPixel({ x: 1, z: 2 }, { metersPerPixel }),
        "ERR_VALIDATION",
      );
    }
  });

  it("throws ERR_INVALID_GEOMETRY for non-finite coordinates", () => {
    const cal = { metersPerPixel: 0.02 };
    expectGeometryErrorCode(
      () => pixelToWorld({ u: Number.NaN, v: 10 }, cal),
      "ERR_INVALID_GEOMETRY",
    );
    expectGeometryErrorCode(
      () => pixelToWorld({ u: 10, v: 10 }, cal, { u: 0, v: Number.POSITIVE_INFINITY }),
      "ERR_INVALID_GEOMETRY",
    );
    expectGeometryErrorCode(
      () => worldToPixel({ x: Number.NEGATIVE_INFINITY, z: 0 }, cal),
      "ERR_INVALID_GEOMETRY",
    );
    expectGeometryErrorCode(
      () => worldToPixel({ x: 1, z: 2 }, cal, { u: Number.NaN, v: 0 }),
      "ERR_INVALID_GEOMETRY",
    );
  });
});
