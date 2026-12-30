import { RoomAreaSchema, WallSchema, type Opening, type RoomArea, type Wall } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import poolPatioSample from "../../../samples/pool-patio.hometwin.json";
import rectRoomSample from "../../../samples/rect-room.hometwin.json";
import {
  calculateFloorAreaQuantity,
  calculatePerimeterQuantity,
  calculateWallPaintQuantity,
  DEFAULT_PAINT_COATS,
  DEFAULT_PAINT_COVERAGE_SQ_M_PER_LITER,
  estimateMaterialQuantity,
  type MaterialEstimateInput,
} from "./materials.js";
import { GeometryError } from "./polygon.js";

const TOL = 6;
const TS = "2026-12-30T00:00:00.000Z";
const MEASURED = { sourceType: "measured" as const, verifiedByUser: true, updatedAt: TS };

function makeOpening(overrides: Partial<Opening> & Pick<Opening, "id">): Opening {
  return {
    wallId: "wall-test",
    type: "window",
    offsetAlongWall: 0.5,
    width: 1.0,
    height: 1.0,
    sillHeight: 0.9,
    measurement: MEASURED,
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
    measurement: MEASURED,
    ...overrides,
  };
}

function makeRoom(overrides: Partial<RoomArea> = {}): RoomArea {
  return {
    id: "room-test",
    floorId: "floor-0",
    name: "Test Room",
    category: "other",
    isOutdoor: false,
    boundary: [
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 3 },
      { x: 0, z: 3 },
    ],
    measurement: MEASURED,
    ...overrides,
  };
}

function expectValidationError(fn: () => unknown, expectedField?: string): void {
  try {
    fn();
    expect.unreachable("Expected GeometryError(ERR_VALIDATION) to be thrown");
  } catch (error) {
    expect(error).toBeInstanceOf(GeometryError);
    const geoErr = error as GeometryError;
    expect(geoErr.code).toBe("ERR_VALIDATION");
    if (expectedField !== undefined) {
      expect(geoErr.field).toBe(expectedField);
    }
  }
}

describe("calculateWallPaintQuantity", () => {
  it("computes net wall area (gross minus door and window) with default options and explicit assumptions", () => {
    const wall = makeWall({
      openings: [
        makeOpening({ id: "door-1", type: "door", offsetAlongWall: 0.5, width: 0.9, sillHeight: 0, height: 2.1 }),
        makeOpening({ id: "win-1", type: "window", offsetAlongWall: 2.4, width: 1.5, sillHeight: 0.9, height: 1.2 }),
      ],
    });

    const result = calculateWallPaintQuantity([wall]);

    expect(result.grossAreaSqM).toBeCloseTo(13.5, TOL);
    expect(result.openingAreaSqM).toBeCloseTo(3.69, TOL);
    expect(result.netAreaSqM).toBeCloseTo(9.81, TOL);
    expect(result.coats).toBe(DEFAULT_PAINT_COATS);
    expect(result.coverageSqMPerLiter).toBe(DEFAULT_PAINT_COVERAGE_SQ_M_PER_LITER);
    expect(result.wastePercent).toBe(0);
    expect(result.totalPaintAreaSqM).toBeCloseTo(19.62, TOL);
    expect(result.baseLiters).toBeCloseTo(1.962, TOL);
    expect(result.wasteLiters).toBeCloseTo(0, TOL);
    expect(result.adjustedLiters).toBeCloseTo(1.962, TOL);
    expect(result.packsRequired).toBeUndefined();
    expect(result.totalPackLiters).toBeUndefined();
    expect(result.unit).toBe("L");
    expect(result.perWall).toHaveLength(1);
    expect(result.formulaBreakdown).toContain("13.50 - 3.69 = 9.81 m2");
    expect(result.formulaBreakdown).toContain("2 coats = 19.62 m2");
    expect(result.formulaBreakdown).toContain("1.962 L");
    expect(result.assumptions.some((a) => a.includes("one face"))).toBe(true);
    expect(result.assumptions.some((a) => a.includes("Defaulted to 2 coats"))).toBe(true);
    expect(result.assumptions.some((a) => a.includes("Defaulted paint coverage"))).toBe(true);
    expect(result.assumptions.some((a) => a.includes("Defaulted wastePercent"))).toBe(true);
  });

  it("applies coats, coverage, waste %, and ceiling pack rounding", () => {
    const wall = makeWall({
      openings: [
        makeOpening({ id: "door-1", type: "door", offsetAlongWall: 0.5, width: 0.9, sillHeight: 0, height: 2.1 }),
        makeOpening({ id: "win-1", type: "window", offsetAlongWall: 2.4, width: 1.5, sillHeight: 0.9, height: 1.2 }),
      ],
    });

    const result = calculateWallPaintQuantity([wall], {
      coats: 3,
      coverageSqMPerLiter: 12,
      wastePercent: 10,
      roundUpToPackSize: 1,
    });

    // 9.81 * 3 = 29.43 m2; / 12 = 2.4525 L; +10% = 2.69775 L -> ceil(2.69775 / 1) = 3 packs
    expect(result.totalPaintAreaSqM).toBeCloseTo(29.43, TOL);
    expect(result.baseLiters).toBeCloseTo(2.4525, TOL);
    expect(result.wasteLiters).toBeCloseTo(0.24525, TOL);
    expect(result.adjustedLiters).toBeCloseTo(2.69775, TOL);
    expect(result.packSizeLiters).toBe(1);
    expect(result.packsRequired).toBe(3);
    expect(result.totalPackLiters).toBeCloseTo(3.0, TOL);
    expect(result.formulaBreakdown).toContain("ceil(2.6978 L / 1.00 L/pack) = 3 packs (3.00 L total)");
    expect(result.assumptions).toHaveLength(1);
  });

  it("handles float drift at exact pack boundary, zero net area, empty walls, and provenance warnings", () => {
    // 9.0 m2 * 1 coat / 9.9 m2/L * 1.1 = (9 * 1.1) / 9.9 = 1.0000000000000002 in IEEE-754
    const boundaryWall = makeWall({
      id: "wall-boundary",
      endPoint: { x: 3.0, z: 0 },
      height: 3.0,
    });
    const exactPack = calculateWallPaintQuantity([boundaryWall], {
      coats: 1,
      coverageSqMPerLiter: 9.9,
      wastePercent: 10,
      roundUpToPackSize: 1,
    });
    expect(exactPack.packsRequired).toBe(1);

    const fullOpening = makeWall({
      id: "wall-arch",
      openings: [
        makeOpening({ id: "arch", wallId: "wall-arch", type: "archway", offsetAlongWall: 0, width: 5, sillHeight: 0, height: 2.7 }),
      ],
      measurement: { sourceType: "assumed", verifiedByUser: false, updatedAt: TS },
    });
    const zeroResult = calculateWallPaintQuantity([fullOpening], { roundUpToPackSize: 5 });
    expect(zeroResult.netAreaSqM).toBeCloseTo(0, TOL);
    expect(zeroResult.adjustedLiters).toBe(0);
    expect(zeroResult.packsRequired).toBe(0);
    expect(zeroResult.totalPackLiters).toBe(0);
    expect(zeroResult.assumptions.some((a) => a.includes("wall-arch (assumed)"))).toBe(true);

    const empty = calculateWallPaintQuantity([]);
    expect(empty.grossAreaSqM).toBe(0);
    expect(empty.netAreaSqM).toBe(0);
    expect(empty.adjustedLiters).toBe(0);
    expect(empty.perWall).toEqual([]);
  });

  it("flags unverified measured provenance and rejects invalid options or geometry", () => {
    const unverifiedWall = makeWall({
      id: "wall-unverified",
      measurement: { sourceType: "measured", verifiedByUser: false, updatedAt: TS },
    });
    const res = calculateWallPaintQuantity([unverifiedWall]);
    expect(res.assumptions.some((a) => a.includes("wall-unverified (unverified measured)"))).toBe(true);

    expectValidationError(() => calculateWallPaintQuantity([], { coats: 0 }), "coats");
    expectValidationError(() => calculateWallPaintQuantity([], { coats: -1 }), "coats");
    expectValidationError(() => calculateWallPaintQuantity([], { coats: 1.5 }), "coats");
    expectValidationError(() => calculateWallPaintQuantity([], { coats: Number.NaN }), "coats");
    expectValidationError(() => calculateWallPaintQuantity([], { coverageSqMPerLiter: 0 }), "coverageSqMPerLiter");
    expectValidationError(() => calculateWallPaintQuantity([], { coverageSqMPerLiter: -5 }), "coverageSqMPerLiter");
    expectValidationError(() => calculateWallPaintQuantity([], { coverageSqMPerLiter: Number.POSITIVE_INFINITY }), "coverageSqMPerLiter");
    expectValidationError(() => calculateWallPaintQuantity([], { wastePercent: -0.1 }), "wastePercent");
    expectValidationError(() => calculateWallPaintQuantity([], { wastePercent: Number.NaN }), "wastePercent");
    expectValidationError(() => calculateWallPaintQuantity([], { roundUpToPackSize: 0 }), "roundUpToPackSize");
    expectValidationError(() => calculateWallPaintQuantity([], { roundUpToPackSize: -2 }), "roundUpToPackSize");

    expect(() =>
      calculateWallPaintQuantity([makeWall({ startPoint: { x: 1, z: 1 }, endPoint: { x: 1, z: 1 } })]),
    ).toThrow(GeometryError);
  });
});

describe("calculateFloorAreaQuantity", () => {
  it("computes rectangle and concave L-shape areas with waste % and ceiling pack count", () => {
    const rect = makeRoom();
    const res = calculateFloorAreaQuantity([rect], { wastePercent: 10, packAreaSqM: 2.5 });
    expect(res.baseAreaSqM).toBeCloseTo(12.0, TOL);
    expect(res.wasteAreaSqM).toBeCloseTo(1.2, TOL);
    expect(res.adjustedAreaSqM).toBeCloseTo(13.2, TOL);
    expect(res.packsRequired).toBe(6);
    expect(res.totalPackAreaSqM).toBeCloseTo(15.0, TOL);
    expect(res.unit).toBe("m2");
    expect(res.formulaBreakdown).toContain("12.00 m2 + 10.00% waste (1.20 m2) = 13.20 m2");
    expect(res.formulaBreakdown).toContain("ceil(13.20 m2 / 2.50 m2/pack) = 6 packs (15.00 m2 total)");

    const lShape = makeRoom({
      id: "room-l",
      name: "L-Shaped Hall",
      boundary: [
        { x: 0, z: 0 },
        { x: 0, z: 5 },
        { x: 2, z: 5 },
        { x: 2, z: 2 },
        { x: 6, z: 2 },
        { x: 6, z: 0 },
      ],
      measurement: { sourceType: "inferred", verifiedByUser: false, updatedAt: TS },
    });
    const combined = calculateFloorAreaQuantity([rect, lShape]);
    expect(combined.baseAreaSqM).toBeCloseTo(30.0, TOL);
    expect(combined.adjustedAreaSqM).toBeCloseTo(30.0, TOL);
    expect(combined.perRoom).toHaveLength(2);
    expect(combined.packsRequired).toBeUndefined();
    expect(combined.assumptions.some((a) => a.includes("room-l (inferred)"))).toBe(true);
    expect(calculateFloorAreaQuantity([]).baseAreaSqM).toBe(0);
  });

  it("rejects negative waste and non-positive packAreaSqM", () => {
    expectValidationError(() => calculateFloorAreaQuantity([], { wastePercent: -5 }), "wastePercent");
    expectValidationError(() => calculateFloorAreaQuantity([], { wastePercent: Number.POSITIVE_INFINITY }), "wastePercent");
    expectValidationError(() => calculateFloorAreaQuantity([], { packAreaSqM: 0 }), "packAreaSqM");
    expectValidationError(() => calculateFloorAreaQuantity([], { packAreaSqM: -1.5 }), "packAreaSqM");
  });
});

describe("calculatePerimeterQuantity", () => {
  it("computes closed room perimeters, waste %, stock length rounding, and doorway assumption", () => {
    const rect = makeRoom();
    const res = calculatePerimeterQuantity([rect], { wastePercent: 15, stockLengthMeters: 2.4 });
    expect(res.baseLengthMeters).toBeCloseTo(14.0, TOL);
    expect(res.wasteLengthMeters).toBeCloseTo(2.1, TOL);
    expect(res.adjustedLengthMeters).toBeCloseTo(16.1, TOL);
    expect(res.unitsRequired).toBe(7);
    expect(res.totalStockLengthMeters).toBeCloseTo(16.8, TOL);
    expect(res.unit).toBe("m");
    expect(res.formulaBreakdown).toContain("14.00 m + 15.00% waste (2.10 m) = 16.10 m");
    expect(res.formulaBreakdown).toContain("ceil(16.10 m / 2.40 m/unit) = 7 units (16.80 m total)");
    expect(res.assumptions.some((a) => a.includes("without subtracting door"))).toBe(true);

    const lShape = makeRoom({
      id: "room-l",
      boundary: [
        { x: 0, z: 0 },
        { x: 6, z: 0 },
        { x: 6, z: 2 },
        { x: 2, z: 2 },
        { x: 2, z: 5 },
        { x: 0, z: 5 },
      ],
    });
    expect(calculatePerimeterQuantity([lShape]).baseLengthMeters).toBeCloseTo(22.0, TOL);
    expect(calculatePerimeterQuantity([]).baseLengthMeters).toBe(0);
  });

  it("rejects negative waste and non-positive stockLengthMeters", () => {
    expectValidationError(() => calculatePerimeterQuantity([], { wastePercent: -1 }), "wastePercent");
    expectValidationError(() => calculatePerimeterQuantity([], { stockLengthMeters: 0 }), "stockLengthMeters");
    expectValidationError(() => calculatePerimeterQuantity([], { stockLengthMeters: Number.NaN }), "stockLengthMeters");
  });
});

describe("estimateMaterialQuantity", () => {
  it("supports wall_area, floor_area, and perimeter_linear with coverage, packSize, and rounding rules", () => {
    const wall = makeWall({
      openings: [
        makeOpening({ id: "door-1", type: "door", offsetAlongWall: 0.5, width: 0.9, sillHeight: 0, height: 2.1 }),
        makeOpening({ id: "win-1", type: "window", offsetAlongWall: 2.4, width: 1.5, sillHeight: 0.9, height: 1.2 }),
      ],
    });

    const wallOnlyArea = estimateMaterialQuantity({
      targetType: "wall_area",
      walls: [wall],
      wastePercent: 10,
    });
    expect(wallOnlyArea.baseQuantity).toBeCloseTo(9.81, TOL);
    expect(wallOnlyArea.unit).toBe("m2");
    expect(wallOnlyArea.wasteQuantity).toBeCloseTo(0.981, TOL);
    expect(wallOnlyArea.adjustedQuantity).toBeCloseTo(10.791, TOL);
    expect(wallOnlyArea.unitsRequired).toBeUndefined();
    expect(wallOnlyArea.formulaBreakdown).toContain("13.50 - 3.69 openings");
    expect(wallOnlyArea.formulaBreakdown.toLowerCase()).not.toContain("price");
    expect(wallOnlyArea.formulaBreakdown).not.toContain("$");

    const wallWithCoverageAndPack = estimateMaterialQuantity({
      targetType: "wall_area",
      walls: [wall, makeWall({ id: "wall-2", endPoint: { x: 4, z: 0 } })], // 9.81 + 10.8 = 20.61 m2
      wastePercent: 10, // 22.671 m2
      coveragePerUnit: 10, // 2.2671 units
      packSize: 1, // ceil -> 3 packs
    });
    expect(wallWithCoverageAndPack.baseQuantity).toBeCloseTo(20.61, TOL);
    expect(wallWithCoverageAndPack.adjustedQuantity).toBeCloseTo(22.671, TOL);
    expect(wallWithCoverageAndPack.unitsRequired).toBe(3);
    expect(wallWithCoverageAndPack.formulaBreakdown).toContain("2.2671 units");
    expect(wallWithCoverageAndPack.formulaBreakdown).toContain("ceil(2.2671 / 1.00 units/pack) = 3 packs");

    const wallCoverageOnly = estimateMaterialQuantity({
      targetType: "wall_area",
      walls: [wall],
      wastePercent: 0,
      coveragePerUnit: 5,
    });
    expect(wallCoverageOnly.unitsRequired).toBe(2); // ceil(9.81 / 5)

    const floorWithPack = estimateMaterialQuantity({
      targetType: "floor_area",
      rooms: [makeRoom()],
      wastePercent: 10,
      packSize: 2.5,
    });
    expect(floorWithPack.baseQuantity).toBeCloseTo(12.0, TOL);
    expect(floorWithPack.adjustedQuantity).toBeCloseTo(13.2, TOL);
    expect(floorWithPack.unit).toBe("m2");
    expect(floorWithPack.unitsRequired).toBe(6);

    const perimNearest = estimateMaterialQuantity({
      targetType: "perimeter_linear",
      rooms: [makeRoom()],
      wastePercent: 0,
      coveragePerUnit: 3.0, // 14 / 3 = 4.6667 -> round = 5
      roundingRule: "nearest",
    });
    expect(perimNearest.unit).toBe("m");
    expect(perimNearest.unitsRequired).toBe(5);
    expect(perimNearest.assumptions.some((a) => a.includes("shortfall"))).toBe(true);

    const perimNone = estimateMaterialQuantity({
      targetType: "perimeter_linear",
      rooms: [makeRoom()],
      wastePercent: 0,
      coveragePerUnit: 4.0, // 14 / 4 = 3.5 exact
      roundingRule: "none",
    });
    expect(perimNone.unitsRequired).toBeCloseTo(3.5, TOL);
    expect(perimNone.formulaBreakdown).toContain("3.50 units");
  });

  it("rejects invalid parameters and missing target arrays with ERR_VALIDATION", () => {
    expectValidationError(
      () => estimateMaterialQuantity({ targetType: "floor_area", rooms: [], wastePercent: -1 }),
      "wastePercent",
    );
    expectValidationError(
      () => estimateMaterialQuantity({ targetType: "floor_area", rooms: [], wastePercent: 0, coveragePerUnit: 0 }),
      "coveragePerUnit",
    );
    expectValidationError(
      () => estimateMaterialQuantity({ targetType: "floor_area", rooms: [], wastePercent: 0, packSize: -4 }),
      "packSize",
    );
    expectValidationError(
      () =>
        estimateMaterialQuantity({
          targetType: "floor_area",
          rooms: [],
          wastePercent: 0,
          roundingRule: "floor" as unknown as "ceil",
        }),
      "roundingRule",
    );
    expectValidationError(
      () =>
        estimateMaterialQuantity({
          targetType: "ceiling_area",
          rooms: [],
          wastePercent: 0,
        } as unknown as MaterialEstimateInput),
      "targetType",
    );
    expectValidationError(
      () =>
        estimateMaterialQuantity({
          targetType: "wall_area",
          wastePercent: 0,
        } as unknown as MaterialEstimateInput),
      "walls",
    );
    expectValidationError(
      () =>
        estimateMaterialQuantity({
          targetType: "floor_area",
          wastePercent: 0,
        } as unknown as MaterialEstimateInput),
      "rooms",
    );
  });
});

describe("sample fixture material takeoffs", () => {
  it("computes exact takeoffs for samples/rect-room.hometwin.json", () => {
    const snap = rectRoomSample.scenarios[0]?.snapshot;
    expect(snap).toBeDefined();
    if (!snap) return;

    const walls = snap.walls.map((w) => WallSchema.parse(w));
    const rooms = snap.rooms.map((r) => RoomAreaSchema.parse(r));

    const paint = calculateWallPaintQuantity(walls, {
      coats: 2,
      coverageSqMPerLiter: 10,
      wastePercent: 10,
      roundUpToPackSize: 4,
    });
    expect(paint.grossAreaSqM).toBeCloseTo(37.8, TOL);
    expect(paint.openingAreaSqM).toBeCloseTo(3.69, TOL);
    expect(paint.netAreaSqM).toBeCloseTo(34.11, TOL);
    expect(paint.baseLiters).toBeCloseTo(6.822, TOL);
    expect(paint.wasteLiters).toBeCloseTo(0.6822, TOL);
    expect(paint.adjustedLiters).toBeCloseTo(7.5042, TOL);
    expect(paint.packsRequired).toBe(2);
    expect(paint.totalPackLiters).toBeCloseTo(8.0, TOL);

    const floor = calculateFloorAreaQuantity(rooms, { wastePercent: 10, packAreaSqM: 2.2 });
    expect(floor.baseAreaSqM).toBeCloseTo(12.0, TOL);
    expect(floor.adjustedAreaSqM).toBeCloseTo(13.2, TOL);
    expect(floor.packsRequired).toBe(6); // exact 13.2 / 2.2 = 6.0

    const perim = calculatePerimeterQuantity(rooms, { wastePercent: 5, stockLengthMeters: 2.4 });
    expect(perim.baseLengthMeters).toBeCloseTo(14.0, TOL);
    expect(perim.adjustedLengthMeters).toBeCloseTo(14.7, TOL);
    expect(perim.unitsRequired).toBe(7);

    const genericWall = estimateMaterialQuantity({
      targetType: "wall_area",
      walls,
      wastePercent: 10,
      coveragePerUnit: 5,
      packSize: 2,
    });
    expect(genericWall.baseQuantity).toBeCloseTo(34.11, TOL);
    expect(genericWall.adjustedQuantity).toBeCloseTo(37.521, TOL);
    expect(genericWall.unitsRequired).toBe(4); // 37.521 / 5 = 7.5042; / 2 = 3.7521 -> ceil 4
  });

  it("computes exact takeoffs for samples/pool-patio.hometwin.json", () => {
    const snap = poolPatioSample.scenarios[0]?.snapshot;
    expect(snap).toBeDefined();
    if (!snap) return;

    const walls = snap.walls.map((w) => WallSchema.parse(w));
    const rooms = snap.rooms.map((r) => RoomAreaSchema.parse(r));

    const paint = calculateWallPaintQuantity(walls, {
      coats: 2,
      coverageSqMPerLiter: 8,
      wastePercent: 10,
      roundUpToPackSize: 4,
    });
    // wall-house-rear: 10 * 3 = 30.0 gross; sliding door 2.4 * 2.2 = 5.28; net = 24.72 m2
    expect(paint.grossAreaSqM).toBeCloseTo(30.0, TOL);
    expect(paint.openingAreaSqM).toBeCloseTo(5.28, TOL);
    expect(paint.netAreaSqM).toBeCloseTo(24.72, TOL);
    expect(paint.baseLiters).toBeCloseTo(6.18, TOL); // 49.44 / 8
    expect(paint.adjustedLiters).toBeCloseTo(6.798, TOL);
    expect(paint.packsRequired).toBe(2);

    const floor = calculateFloorAreaQuantity(rooms, { wastePercent: 10, packAreaSqM: 5 });
    // patio 6x4=24 + pool deck 7x5=35 = 59 m2; +10% = 64.9 m2; ceil(64.9 / 5) = 13
    expect(floor.baseAreaSqM).toBeCloseTo(59.0, TOL);
    expect(floor.adjustedAreaSqM).toBeCloseTo(64.9, TOL);
    expect(floor.packsRequired).toBe(13);

    const perim = calculatePerimeterQuantity(rooms, { wastePercent: 5 });
    // patio 20 + pool deck 24 = 44 m; +5% = 46.2 m
    expect(perim.baseLengthMeters).toBeCloseTo(44.0, TOL);
    expect(perim.adjustedLengthMeters).toBeCloseTo(46.2, TOL);

    const genericFloor = estimateMaterialQuantity({
      targetType: "floor_area",
      rooms,
      wastePercent: 10,
      packSize: 10,
    });
    expect(genericFloor.baseQuantity).toBeCloseTo(59.0, TOL);
    expect(genericFloor.adjustedQuantity).toBeCloseTo(64.9, TOL);
    expect(genericFloor.unitsRequired).toBe(7);
  });
});
