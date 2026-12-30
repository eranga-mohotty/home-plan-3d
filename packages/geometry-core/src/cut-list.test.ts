import { describe, expect, it } from "vitest";
import { optimizeBoardCutList } from "./cut-list.js";
import { GeometryError, type GeometryErrorCode } from "./polygon.js";

const TOLERANCE_DIGITS = 6; // matches 1e-6 tolerance in docs/TEST_FIXTURES_SPEC.md

function expectGeometryError(
  fn: () => unknown,
  expectedCode: GeometryErrorCode,
): void {
  try {
    fn();
    expect.unreachable(`Expected GeometryError(${expectedCode}) to be thrown`);
  } catch (error) {
    expect(error).toBeInstanceOf(GeometryError);
    expect((error as GeometryError).code).toBe(expectedCode);
  }
}

describe("optimizeBoardCutList (TEST_FIXTURES_SPEC Section 6)", () => {
  it("Case 1: fits 2 x 1.1985 m exactly onto one 2.4 m board with 0.003 m kerf", () => {
    const result = optimizeBoardCutList({
      stockLengthsMeters: [2.4],
      kerfMeters: 0.003,
      endTrimMeters: 0.0,
      cuts: [{ label: "Joist", lengthMeters: 1.1985, quantity: 2 }],
    });

    expect(result.algorithm).toBe("BFD_heuristic");
    expect(result.totalBoards).toBe(1);
    expect(result.boards).toHaveLength(1);

    const board = result.boards[0];
    expect(board).toBeDefined();
    if (!board) return;

    expect(board.boardIndex).toBe(0);
    expect(board.stockLengthMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(board.usableLengthMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(board.endTrimMeters).toBeCloseTo(0.0, TOLERANCE_DIGITS);
    expect(board.usedLengthMeters).toBeCloseTo(2.397, TOLERANCE_DIGITS);
    expect(board.kerfLossMeters).toBeCloseTo(0.003, TOLERANCE_DIGITS);
    expect(board.offcutMeters).toBe(0);
    expect(board.cuts).toHaveLength(2);
    expect(board.cuts[0]).toEqual({
      label: "Joist",
      lengthMeters: 1.1985,
      startOffsetMeters: 0,
    });
    expect(board.cuts[1]?.label).toBe("Joist");
    expect(board.cuts[1]?.lengthMeters).toBeCloseTo(1.1985, TOLERANCE_DIGITS);
    expect(board.cuts[1]?.startOffsetMeters).toBeCloseTo(1.2015, TOLERANCE_DIGITS);

    expect(result.totalStockMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(result.totalUsedMeters).toBeCloseTo(2.397, TOLERANCE_DIGITS);
    expect(result.totalKerfMeters).toBeCloseTo(0.003, TOLERANCE_DIGITS);
    expect(result.totalEndTrimMeters).toBe(0);
    expect(result.totalOffcutMeters).toBe(0);
    expect(result.wastePercent).toBeCloseTo((0.003 / 2.4) * 100, TOLERANCE_DIGITS);
  });

  it("Case 2: forces a second board when kerf pushes 2 x 1.20 m past 2.4 m", () => {
    const result = optimizeBoardCutList({
      stockLengthsMeters: [2.4],
      kerfMeters: 0.003,
      endTrimMeters: 0.0,
      cuts: [{ label: "Rail", lengthMeters: 1.2, quantity: 2 }],
    });

    expect(result.totalBoards).toBe(2);
    expect(result.boards).toHaveLength(2);

    for (const [index, board] of result.boards.entries()) {
      expect(board.boardIndex).toBe(index);
      expect(board.stockLengthMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
      expect(board.cuts).toHaveLength(1);
      expect(board.cuts[0]).toEqual({
        label: "Rail",
        lengthMeters: 1.2,
        startOffsetMeters: 0,
      });
      expect(board.usedLengthMeters).toBeCloseTo(1.2, TOLERANCE_DIGITS);
      expect(board.kerfLossMeters).toBe(0);
      expect(board.endTrimMeters).toBe(0);
      expect(board.offcutMeters).toBeCloseTo(1.2, TOLERANCE_DIGITS);
    }

    expect(result.totalStockMeters).toBeCloseTo(4.8, TOLERANCE_DIGITS);
    expect(result.totalUsedMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(result.totalKerfMeters).toBe(0);
    expect(result.totalEndTrimMeters).toBe(0);
    expect(result.totalOffcutMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(result.wastePercent).toBeCloseTo(50.0, TOLERANCE_DIGITS);
  });

  it("Case 3: enforces end-trim allowance on both board ends", () => {
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [3.0],
          kerfMeters: 0.003,
          endTrimMeters: 0.02,
          cuts: [{ label: "Beam", lengthMeters: 2.97, quantity: 1 }],
        }),
      "ERR_CUT_EXCEEDS_STOCK",
    );

    const exact = optimizeBoardCutList({
      stockLengthsMeters: [3.0],
      kerfMeters: 0.003,
      endTrimMeters: 0.02,
      cuts: [{ label: "Beam", lengthMeters: 2.96, quantity: 1 }],
    });

    expect(exact.totalBoards).toBe(1);
    const board = exact.boards[0];
    expect(board).toBeDefined();
    if (!board) return;

    expect(board.stockLengthMeters).toBeCloseTo(3.0, TOLERANCE_DIGITS);
    expect(board.usableLengthMeters).toBeCloseTo(2.96, TOLERANCE_DIGITS);
    expect(board.endTrimMeters).toBeCloseTo(0.04, TOLERANCE_DIGITS);
    expect(board.usedLengthMeters).toBeCloseTo(2.96, TOLERANCE_DIGITS);
    expect(board.kerfLossMeters).toBe(0);
    expect(board.offcutMeters).toBe(0);
    expect(board.cuts[0]?.startOffsetMeters).toBeCloseTo(0.02, TOLERANCE_DIGITS);

    expect(exact.totalEndTrimMeters).toBeCloseTo(0.04, TOLERANCE_DIGITS);
    expect(exact.totalOffcutMeters).toBe(0);
    expect(exact.wastePercent).toBeCloseTo((0.04 / 3.0) * 100, TOLERANCE_DIGITS);
  });

  it("Case 4: selects smallest fitting stock lengths (3.6 m and 2.4 m, not 4.8 m)", () => {
    const result = optimizeBoardCutList({
      stockLengthsMeters: [4.8, 2.4, 3.6, 2.4],
      kerfMeters: 0.003,
      endTrimMeters: 0.01,
      cuts: [
        { label: "Short", lengthMeters: 1.1, quantity: 2 },
        { label: "Long", lengthMeters: 3.2, quantity: 1 },
      ],
    });

    expect(result.totalBoards).toBe(2);

    const longBoard = result.boards[0];
    const shortBoard = result.boards[1];
    expect(longBoard).toBeDefined();
    expect(shortBoard).toBeDefined();
    if (!longBoard || !shortBoard) return;

    expect(longBoard.stockLengthMeters).toBeCloseTo(3.6, TOLERANCE_DIGITS);
    expect(longBoard.usableLengthMeters).toBeCloseTo(3.58, TOLERANCE_DIGITS);
    expect(longBoard.endTrimMeters).toBeCloseTo(0.02, TOLERANCE_DIGITS);
    expect(longBoard.usedLengthMeters).toBeCloseTo(3.2, TOLERANCE_DIGITS);
    expect(longBoard.kerfLossMeters).toBe(0);
    expect(longBoard.offcutMeters).toBeCloseTo(0.38, TOLERANCE_DIGITS);
    expect(longBoard.cuts).toEqual([
      { label: "Long", lengthMeters: 3.2, startOffsetMeters: 0.01 },
    ]);

    expect(shortBoard.stockLengthMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(shortBoard.usableLengthMeters).toBeCloseTo(2.38, TOLERANCE_DIGITS);
    expect(shortBoard.endTrimMeters).toBeCloseTo(0.02, TOLERANCE_DIGITS);
    expect(shortBoard.usedLengthMeters).toBeCloseTo(2.2, TOLERANCE_DIGITS);
    expect(shortBoard.kerfLossMeters).toBeCloseTo(0.003, TOLERANCE_DIGITS);
    expect(shortBoard.offcutMeters).toBeCloseTo(0.177, TOLERANCE_DIGITS);
    expect(shortBoard.cuts).toHaveLength(2);
    expect(shortBoard.cuts[0]?.startOffsetMeters).toBeCloseTo(0.01, TOLERANCE_DIGITS);
    expect(shortBoard.cuts[1]?.startOffsetMeters).toBeCloseTo(1.113, TOLERANCE_DIGITS);

    expect(result.totalStockMeters).toBeCloseTo(6.0, TOLERANCE_DIGITS);
    expect(result.totalUsedMeters).toBeCloseTo(5.4, TOLERANCE_DIGITS);
    expect(result.totalKerfMeters).toBeCloseTo(0.003, TOLERANCE_DIGITS);
    expect(result.totalEndTrimMeters).toBeCloseTo(0.04, TOLERANCE_DIGITS);
    expect(result.totalOffcutMeters).toBeCloseTo(0.557, TOLERANCE_DIGITS);
    expect(
      result.totalUsedMeters +
        result.totalKerfMeters +
        result.totalEndTrimMeters +
        result.totalOffcutMeters,
    ).toBeCloseTo(result.totalStockMeters, TOLERANCE_DIGITS);
  });
});

describe("optimizeBoardCutList Best-Fit behavior, determinism, and edge cases", () => {
  it("picks the open board with the smallest leftover rather than the first board", () => {
    const result = optimizeBoardCutList({
      stockLengthsMeters: [3.0],
      kerfMeters: 0,
      endTrimMeters: 0,
      cuts: [
        { label: "A", lengthMeters: 2.0 },
        { label: "B", lengthMeters: 1.8 },
        { label: "C", lengthMeters: 1.0 },
      ],
    });

    expect(result.totalBoards).toBe(2);
    // Board 0 has remaining 1.0 (leftover 0.0) vs Board 1 remaining 1.2 (leftover 0.2)
    expect(result.boards[0]?.cuts.map((c) => c.label)).toEqual(["A", "C"]);
    expect(result.boards[0]?.offcutMeters).toBe(0);
    expect(result.boards[1]?.cuts.map((c) => c.label)).toEqual(["B"]);
    expect(result.boards[1]?.offcutMeters).toBeCloseTo(1.2, TOLERANCE_DIGITS);
  });

  it("expands multi-quantity cuts, defaults labels/allowances, and stays deterministic across input order", () => {
    const inputA = {
      stockLengthsMeters: [2.4, 3.0],
      cuts: [
        { lengthMeters: 0.8, quantity: 3 },
        { label: "Cross", lengthMeters: 1.0, quantity: 2 },
        { label: "Post", lengthMeters: 1.0 },
      ],
    };
    const inputB = {
      stockLengthsMeters: [3.0, 2.4],
      cuts: [
        { label: "Post", lengthMeters: 1.0 },
        { label: "Cross", lengthMeters: 1.0, quantity: 2 },
        { lengthMeters: 0.8, quantity: 3 },
      ],
    };

    const resultA = optimizeBoardCutList(inputA);
    const resultB = optimizeBoardCutList(inputB);

    expect(resultA.boards.flatMap((b) => b.cuts)).toHaveLength(6);
    expect(resultA.boards).toHaveLength(3);
    expect(resultA.boards[0]?.stockLengthMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(resultA.boards[0]?.cuts.map((c) => c.label)).toEqual(["Cross", "Cross"]);
    expect(resultA.boards[0]?.offcutMeters).toBeCloseTo(0.4, TOLERANCE_DIGITS);
    expect(resultA.boards[1]?.stockLengthMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(resultA.boards[1]?.cuts.map((c) => c.label)).toEqual(["Post", "cut-1"]);
    expect(resultA.boards[1]?.offcutMeters).toBeCloseTo(0.6, TOLERANCE_DIGITS);
    expect(resultA.boards[2]?.stockLengthMeters).toBeCloseTo(2.4, TOLERANCE_DIGITS);
    expect(resultA.boards[2]?.cuts.map((c) => c.label)).toEqual(["cut-1", "cut-1"]);
    expect(resultA.boards[2]?.offcutMeters).toBeCloseTo(0.8, TOLERANCE_DIGITS);
    expect(resultA.wastePercent).toBeCloseTo(25, TOLERANCE_DIGITS);
    // Same stock selection and cut lengths regardless of input ordering
    expect(
      resultA.boards.map((b) => ({
        stockLengthMeters: b.stockLengthMeters,
        cutLengths: b.cuts.map((c) => c.lengthMeters),
        offcutMeters: b.offcutMeters,
      })),
    ).toEqual(
      resultB.boards.map((b) => ({
        stockLengthMeters: b.stockLengthMeters,
        cutLengths: b.cuts.map((c) => c.lengthMeters),
        offcutMeters: b.offcutMeters,
      })),
    );
  });

  it("handles an empty cut list with zero boards and zero waste", () => {
    const result = optimizeBoardCutList({
      stockLengthsMeters: [2.4],
      kerfMeters: 0.003,
      endTrimMeters: 0.01,
      cuts: [],
    });

    expect(result).toEqual({
      algorithm: "BFD_heuristic",
      boards: [],
      totalBoards: 0,
      totalStockMeters: 0,
      totalUsedMeters: 0,
      totalKerfMeters: 0,
      totalEndTrimMeters: 0,
      totalOffcutMeters: 0,
      wastePercent: 0,
    });
  });

  it("skips stock lengths rendered unusable by endTrim when a longer stock fits", () => {
    const result = optimizeBoardCutList({
      stockLengthsMeters: [0.02, 2.4],
      kerfMeters: 0,
      endTrimMeters: 0.02,
      cuts: [{ label: "Trimmed", lengthMeters: 1.0 }],
    });

    expect(result.totalBoards).toBe(1);
    expect(result.boards[0]?.stockLengthMeters).toBe(2.4);
  });

  it("rejects invalid inputs with ERR_VALIDATION and oversized cuts with ERR_CUT_EXCEEDS_STOCK", () => {
    expectGeometryError(
      () => optimizeBoardCutList({ stockLengthsMeters: [], cuts: [] }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () => optimizeBoardCutList({ stockLengthsMeters: [0], cuts: [] }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () => optimizeBoardCutList({ stockLengthsMeters: [-2.4], cuts: [] }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [2.4],
          kerfMeters: -0.001,
          cuts: [],
        }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [2.4],
          endTrimMeters: -0.01,
          cuts: [],
        }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [2.4],
          cuts: [{ label: "Zero", lengthMeters: 0 }],
        }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [2.4],
          cuts: [{ label: "Negative", lengthMeters: -1.0 }],
        }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [2.4],
          cuts: [{ label: "BadQty", lengthMeters: 1.0, quantity: 0 }],
        }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [2.4],
          cuts: [{ label: "FracQty", lengthMeters: 1.0, quantity: 1.5 }],
        }),
      "ERR_VALIDATION",
    );
    expectGeometryError(
      () =>
        optimizeBoardCutList({
          stockLengthsMeters: [2.4],
          endTrimMeters: 1.2,
          cuts: [{ label: "NoUsable", lengthMeters: 0.1 }],
        }),
      "ERR_CUT_EXCEEDS_STOCK",
    );
  });
});
