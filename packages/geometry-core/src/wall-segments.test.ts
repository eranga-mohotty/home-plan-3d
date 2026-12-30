import { WallSchema, type Opening, type Wall } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import rectRoomSample from "../../../samples/rect-room.hometwin.json";
import {
  buildWallSegments,
  EPSILON,
  GeometryError,
  wallGrossArea,
  wallNetArea,
  type WallSegment,
} from "./index.js";

const TOLERANCE_DIGITS = 6; // matches 1e-6 tolerance in docs/TEST_FIXTURES_SPEC.md
const TIMESTAMP = "2026-12-30T00:00:00.000Z";

const BASE_MEASUREMENT = {
  sourceType: "measured" as const,
  verifiedByUser: true,
  updatedAt: TIMESTAMP,
};

function makeOpening(overrides: Partial<Opening> & Pick<Opening, "id">): Opening {
  return {
    wallId: "wall-test",
    type: "window",
    offsetAlongWall: 0.5,
    width: 1.0,
    height: 1.0,
    sillHeight: 0.9,
    measurement: BASE_MEASUREMENT,
    ...overrides,
  };
}

function makeWall(overrides: Partial<Wall> = {}): Wall {
  return {
    id: "wall-test",
    floorId: "floor-0",
    startPoint: { x: 0, z: 0 },
    endPoint: { x: 5.0, z: 0 },
    thickness: 0.15,
    height: 2.7,
    isExterior: false,
    openings: [],
    measurement: BASE_MEASUREMENT,
    ...overrides,
  };
}

function expectInvalidGeometry(fn: () => unknown): void {
  try {
    fn();
    expect.unreachable("Expected GeometryError(ERR_INVALID_GEOMETRY) to be thrown");
  } catch (error) {
    expect(error).toBeInstanceOf(GeometryError);
    expect((error as GeometryError).code).toBe("ERR_INVALID_GEOMETRY");
  }
}

function expectSegmentMatch(
  actual: WallSegment | undefined,
  expected: {
    kind: WallSegment["kind"];
    xStart: number;
    xEnd: number;
    yStart: number;
    yEnd: number;
    depth: number;
    openingId?: string;
  },
): void {
  expect(actual).toBeDefined();
  if (!actual) return;

  const expectedWidth = expected.xEnd - expected.xStart;
  const expectedHeight = expected.yEnd - expected.yStart;

  expect(actual.kind).toBe(expected.kind);
  expect(actual.xStart).toBeCloseTo(expected.xStart, TOLERANCE_DIGITS);
  expect(actual.xEnd).toBeCloseTo(expected.xEnd, TOLERANCE_DIGITS);
  expect(actual.yStart).toBeCloseTo(expected.yStart, TOLERANCE_DIGITS);
  expect(actual.yEnd).toBeCloseTo(expected.yEnd, TOLERANCE_DIGITS);
  expect(actual.centerX).toBeCloseTo((expected.xStart + expected.xEnd) / 2, TOLERANCE_DIGITS);
  expect(actual.centerY).toBeCloseTo((expected.yStart + expected.yEnd) / 2, TOLERANCE_DIGITS);
  expect(actual.width).toBeCloseTo(expectedWidth, TOLERANCE_DIGITS);
  expect(actual.height).toBeCloseTo(expectedHeight, TOLERANCE_DIGITS);
  expect(actual.depth).toBeCloseTo(expected.depth, TOLERANCE_DIGITS);
  expect(actual.areaSqM).toBeCloseTo(expectedWidth * expectedHeight, TOLERANCE_DIGITS);
  expect(actual.openingId).toBe(expected.openingId);
}

describe("buildWallSegments (TEST_FIXTURES_SPEC Section 3)", () => {
  it("produces the exact 6 solid segments and net/gross areas for the spec wall vector", () => {
    const door = makeOpening({
      id: "door-1",
      type: "door",
      offsetAlongWall: 0.5,
      width: 0.9,
      sillHeight: 0.0,
      height: 2.1,
    });
    const windowOpening = makeOpening({
      id: "win-1",
      type: "window",
      offsetAlongWall: 2.4,
      width: 1.5,
      sillHeight: 0.9,
      height: 1.2,
    });
    const wall = makeWall({ openings: [door, windowOpening] });

    const result = buildWallSegments(wall);

    expect(result.wallId).toBe("wall-test");
    expect(result.length).toBeCloseTo(5.0, TOLERANCE_DIGITS);
    expect(result.height).toBeCloseTo(2.7, TOLERANCE_DIGITS);
    expect(result.thickness).toBeCloseTo(0.15, TOLERANCE_DIGITS);
    expect(result.segments).toHaveLength(6);

    expectSegmentMatch(result.segments[0], {
      kind: "full",
      xStart: 0.0,
      xEnd: 0.5,
      yStart: 0.0,
      yEnd: 2.7,
      depth: 0.15,
    });
    expectSegmentMatch(result.segments[1], {
      kind: "header",
      xStart: 0.5,
      xEnd: 1.4,
      yStart: 2.1,
      yEnd: 2.7,
      depth: 0.15,
      openingId: "door-1",
    });
    expectSegmentMatch(result.segments[2], {
      kind: "full",
      xStart: 1.4,
      xEnd: 2.4,
      yStart: 0.0,
      yEnd: 2.7,
      depth: 0.15,
    });
    expectSegmentMatch(result.segments[3], {
      kind: "sill",
      xStart: 2.4,
      xEnd: 3.9,
      yStart: 0.0,
      yEnd: 0.9,
      depth: 0.15,
      openingId: "win-1",
    });
    expectSegmentMatch(result.segments[4], {
      kind: "header",
      xStart: 2.4,
      xEnd: 3.9,
      yStart: 2.1,
      yEnd: 2.7,
      depth: 0.15,
      openingId: "win-1",
    });
    expectSegmentMatch(result.segments[5], {
      kind: "full",
      xStart: 3.9,
      xEnd: 5.0,
      yStart: 0.0,
      yEnd: 2.7,
      depth: 0.15,
    });

    expect(result.openingFrames).toHaveLength(2);
    const doorFrame = result.openingFrames[0];
    expect(doorFrame?.openingId).toBe("door-1");
    expect(doorFrame?.type).toBe("door");
    expect(doorFrame?.xStart).toBeCloseTo(0.5, TOLERANCE_DIGITS);
    expect(doorFrame?.xEnd).toBeCloseTo(1.4, TOLERANCE_DIGITS);
    expect(doorFrame?.yStart).toBeCloseTo(0.0, TOLERANCE_DIGITS);
    expect(doorFrame?.yEnd).toBeCloseTo(2.1, TOLERANCE_DIGITS);
    expect(doorFrame?.centerX).toBeCloseTo(0.95, TOLERANCE_DIGITS);
    expect(doorFrame?.centerY).toBeCloseTo(1.05, TOLERANCE_DIGITS);
    expect(doorFrame?.width).toBeCloseTo(0.9, TOLERANCE_DIGITS);
    expect(doorFrame?.height).toBeCloseTo(2.1, TOLERANCE_DIGITS);
    expect(doorFrame?.depth).toBeCloseTo(0.15, TOLERANCE_DIGITS);
    expect(doorFrame?.areaSqM).toBeCloseTo(1.89, TOLERANCE_DIGITS);

    const winFrame = result.openingFrames[1];
    expect(winFrame?.openingId).toBe("win-1");
    expect(winFrame?.type).toBe("window");
    expect(winFrame?.xStart).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(winFrame?.xEnd).toBeCloseTo(3.9, TOLERANCE_DIGITS);
    expect(winFrame?.yStart).toBeCloseTo(0.9, TOLERANCE_DIGITS);
    expect(winFrame?.yEnd).toBeCloseTo(2.1, TOLERANCE_DIGITS);
    expect(winFrame?.centerX).toBeCloseTo(3.15, TOLERANCE_DIGITS);
    expect(winFrame?.centerY).toBeCloseTo(1.5, TOLERANCE_DIGITS);
    expect(winFrame?.width).toBeCloseTo(1.5, TOLERANCE_DIGITS);
    expect(winFrame?.height).toBeCloseTo(1.2, TOLERANCE_DIGITS);
    expect(winFrame?.depth).toBeCloseTo(0.15, TOLERANCE_DIGITS);
    expect(winFrame?.areaSqM).toBeCloseTo(1.8, TOLERANCE_DIGITS);

    expect(result.grossAreaSqM).toBeCloseTo(13.5, TOLERANCE_DIGITS);
    expect(result.openingAreaSqM).toBeCloseTo(3.69, TOLERANCE_DIGITS);
    expect(result.netAreaSqM).toBeCloseTo(9.81, TOLERANCE_DIGITS);
    expect(wallGrossArea(wall)).toBeCloseTo(13.5, TOLERANCE_DIGITS);
    expect(wallNetArea(wall)).toBeCloseTo(9.81, TOLERANCE_DIGITS);

    // Unsorted openings must produce the exact same deterministic output
    const reversedResult = buildWallSegments(makeWall({ openings: [windowOpening, door] }));
    expect(reversedResult).toEqual(result);
  });

  it("emits one full segment for a wall with zero openings", () => {
    const wall = makeWall();
    const result = buildWallSegments(wall);

    expect(result.segments).toHaveLength(1);
    expectSegmentMatch(result.segments[0], {
      kind: "full",
      xStart: 0.0,
      xEnd: 5.0,
      yStart: 0.0,
      yEnd: 2.7,
      depth: 0.15,
    });
    expect(result.openingFrames).toHaveLength(0);
    expect(result.grossAreaSqM).toBeCloseTo(13.5, TOLERANCE_DIGITS);
    expect(result.openingAreaSqM).toBeCloseTo(0.0, TOLERANCE_DIGITS);
    expect(result.netAreaSqM).toBeCloseTo(13.5, TOLERANCE_DIGITS);
  });

  it("handles flush adjacent openings and openings flush with wall start, end, bottom, and top", () => {
    const wall = makeWall({
      openings: [
        makeOpening({
          id: "arch-start",
          type: "archway",
          offsetAlongWall: 0.0,
          width: 1.5,
          sillHeight: 0.0,
          height: 2.7,
        }),
        makeOpening({
          id: "win-adj",
          type: "window",
          offsetAlongWall: 1.5,
          width: 2.0,
          sillHeight: 1.0,
          height: 1.7,
        }),
        makeOpening({
          id: "door-end",
          type: "sliding_door",
          offsetAlongWall: 3.5,
          width: 1.5,
          sillHeight: 0.0,
          height: 2.2,
        }),
      ],
    });

    const result = buildWallSegments(wall);
    // No leading/middle/trailing full segments, no headers on first two, no sills on outer two
    expect(result.segments).toHaveLength(2);
    expectSegmentMatch(result.segments[0], {
      kind: "sill",
      xStart: 1.5,
      xEnd: 3.5,
      yStart: 0.0,
      yEnd: 1.0,
      depth: 0.15,
      openingId: "win-adj",
    });
    expectSegmentMatch(result.segments[1], {
      kind: "header",
      xStart: 3.5,
      xEnd: 5.0,
      yStart: 2.2,
      yEnd: 2.7,
      depth: 0.15,
      openingId: "door-end",
    });
    expect(result.openingFrames).toHaveLength(3);
    expect(result.netAreaSqM + result.openingAreaSqM).toBeCloseTo(
      result.grossAreaSqM,
      TOLERANCE_DIGITS,
    );
  });

  it("handles a full-wall opening with zero solid segments and tolerates sub-EPSILON flush drift", () => {
    const fullOpeningWall = makeWall({
      openings: [
        makeOpening({
          id: "open-all",
          type: "archway",
          offsetAlongWall: 0.0,
          width: 5.0,
          sillHeight: 0.0,
          height: 2.7,
        }),
      ],
    });
    const fullResult = buildWallSegments(fullOpeningWall);
    expect(fullResult.segments).toHaveLength(0);
    expect(fullResult.openingFrames).toHaveLength(1);
    expect(fullResult.netAreaSqM).toBeCloseTo(0.0, TOLERANCE_DIGITS);
    expect(fullResult.openingAreaSqM).toBeCloseTo(13.5, TOLERANCE_DIGITS);

    const epsDriftWall = makeWall({
      openings: [
        makeOpening({
          id: "a",
          offsetAlongWall: -EPSILON / 2,
          width: 2.5 + EPSILON,
          sillHeight: 0.0,
          height: 2.7 + EPSILON / 2,
        }),
        makeOpening({
          id: "b",
          offsetAlongWall: 2.5,
          width: 2.5 + EPSILON / 2,
          sillHeight: 0.9,
          height: 1.8,
        }),
      ],
    });
    const epsResult = buildWallSegments(epsDriftWall);
    expect(epsResult.segments).toHaveLength(1);
    expect(epsResult.segments[0]?.kind).toBe("sill");
    expect(epsResult.netAreaSqM + epsResult.openingAreaSqM).toBeCloseTo(
      epsResult.grossAreaSqM,
      TOLERANCE_DIGITS,
    );
  });
});

describe("buildWallSegments invalid input rejections", () => {
  it("rejects all three invalid opening cases from TEST_FIXTURES_SPEC Section 3", () => {
    // 1. Extending past wall end
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [
            makeOpening({
              id: "past-end",
              offsetAlongWall: 4.5,
              width: 0.8,
              sillHeight: 0.9,
              height: 1.2,
            }),
          ],
        }),
      ),
    );

    // 2. Overlapping openings [0.5, 1.4] and [1.3, 2.3]
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [
            makeOpening({
              id: "overlap-a",
              offsetAlongWall: 0.5,
              width: 0.9,
              sillHeight: 0.0,
              height: 2.1,
            }),
            makeOpening({
              id: "overlap-b",
              offsetAlongWall: 1.3,
              width: 1.0,
              sillHeight: 0.9,
              height: 1.2,
            }),
          ],
        }),
      ),
    );

    // 3. Sill + height exceeding wall height (1.5 + 1.5 > 2.7)
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [
            makeOpening({
              id: "too-tall",
              offsetAlongWall: 1.0,
              width: 1.0,
              sillHeight: 1.5,
              height: 1.5,
            }),
          ],
        }),
      ),
    );
  });

  it("rejects mismatched wallId, negative bounds, non-positive sizes, and degenerate walls", () => {
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [makeOpening({ id: "wrong-wall", wallId: "other-wall" })],
        }),
      ),
    );
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [makeOpening({ id: "neg-offset", offsetAlongWall: -0.01 })],
        }),
      ),
    );
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [makeOpening({ id: "zero-width", width: 0 })],
        }),
      ),
    );
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [makeOpening({ id: "neg-sill", sillHeight: -0.01 })],
        }),
      ),
    );
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [makeOpening({ id: "zero-height", height: 0 })],
        }),
      ),
    );
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          openings: [makeOpening({ id: "nan-offset", offsetAlongWall: Number.NaN })],
        }),
      ),
    );
    expectInvalidGeometry(() =>
      buildWallSegments(
        makeWall({
          startPoint: { x: 2, z: 3 },
          endPoint: { x: 2, z: 3 },
        }),
      ),
    );
    expectInvalidGeometry(() => buildWallSegments(makeWall({ height: 0 })));
    expectInvalidGeometry(() => buildWallSegments(makeWall({ thickness: 0 })));
  });
});

describe("samples/rect-room.hometwin.json wall segmentation", () => {
  it("segments every wall cleanly and conserves gross = net + opening area", () => {
    const rawWalls = rectRoomSample.scenarios[0]?.snapshot.walls;
    expect(rawWalls).toBeDefined();
    if (!rawWalls) return;

    const walls = rawWalls.map((raw) => WallSchema.parse(raw));
    const results = new Map(walls.map((w) => [w.id, buildWallSegments(w)]));

    for (const result of results.values()) {
      expect(result.netAreaSqM + result.openingAreaSqM).toBeCloseTo(
        result.grossAreaSqM,
        TOLERANCE_DIGITS,
      );
    }

    const north = results.get("wall-north");
    expect(north?.segments).toHaveLength(4);
    expect(north?.grossAreaSqM).toBeCloseTo(10.8, TOLERANCE_DIGITS);
    expect(north?.openingAreaSqM).toBeCloseTo(1.8, TOLERANCE_DIGITS);
    expect(north?.netAreaSqM).toBeCloseTo(9.0, TOLERANCE_DIGITS);

    const east = results.get("wall-east");
    expect(east?.segments).toHaveLength(1);
    expect(east?.netAreaSqM).toBeCloseTo(8.1, TOLERANCE_DIGITS);

    const south = results.get("wall-south");
    expect(south?.segments).toHaveLength(3);
    expect(south?.grossAreaSqM).toBeCloseTo(10.8, TOLERANCE_DIGITS);
    expect(south?.openingAreaSqM).toBeCloseTo(1.89, TOLERANCE_DIGITS);
    expect(south?.netAreaSqM).toBeCloseTo(8.91, TOLERANCE_DIGITS);

    const west = results.get("wall-west");
    expect(west?.segments).toHaveLength(1);
    expect(west?.netAreaSqM).toBeCloseTo(8.1, TOLERANCE_DIGITS);
  });
});
