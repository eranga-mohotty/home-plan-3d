import { GeometryError } from "./polygon.js";
import { EPSILON } from "./units.js";

export interface CutRequirement {
  readonly label?: string;
  readonly lengthMeters: number;
  readonly quantity?: number;
}

export interface CutListInput {
  readonly stockLengthsMeters: readonly number[];
  readonly cuts: readonly CutRequirement[];
  readonly kerfMeters?: number;
  readonly endTrimMeters?: number;
}

export interface PlacedCut {
  readonly label: string;
  readonly lengthMeters: number;
  readonly startOffsetMeters: number;
}

export interface OptimizedBoard {
  readonly boardIndex: number;
  readonly stockLengthMeters: number;
  readonly usableLengthMeters: number;
  readonly endTrimMeters: number;
  readonly cuts: PlacedCut[];
  readonly kerfLossMeters: number;
  readonly usedLengthMeters: number;
  readonly offcutMeters: number;
}

export interface CutListResult {
  readonly algorithm: "BFD_heuristic";
  readonly boards: OptimizedBoard[];
  readonly totalBoards: number;
  readonly totalStockMeters: number;
  readonly totalUsedMeters: number;
  readonly totalKerfMeters: number;
  readonly totalEndTrimMeters: number;
  readonly totalOffcutMeters: number;
  readonly wastePercent: number;
}

interface ExpandedCut {
  readonly label: string;
  readonly lengthMeters: number;
  readonly order: number;
}

interface MutableBoard {
  readonly stockLengthMeters: number;
  readonly usableLengthMeters: number;
  readonly perEndTrimMeters: number;
  readonly cuts: PlacedCut[];
  usedLengthMeters: number;
  kerfLossMeters: number;
}

function normalizeZero(value: number): number {
  return Math.abs(value) <= EPSILON ? 0 : value;
}

function validateAllowance(value: number | undefined, field: "kerfMeters" | "endTrimMeters"): number {
  const resolved = value ?? 0;
  if (!Number.isFinite(resolved) || resolved < 0) {
    throw new GeometryError("ERR_VALIDATION", `${field} must be a finite non-negative number`, field);
  }
  return resolved;
}

function validateAndSortStockLengths(stockLengthsMeters: readonly number[]): number[] {
  if (stockLengthsMeters.length === 0) {
    throw new GeometryError("ERR_VALIDATION", "stockLengthsMeters must contain at least one stock length", "stockLengthsMeters");
  }
  const unique = new Set<number>();
  for (const length of stockLengthsMeters) {
    if (!Number.isFinite(length) || length <= 0) {
      throw new GeometryError("ERR_VALIDATION", "Every stock length must be a finite positive number", "stockLengthsMeters");
    }
    unique.add(length);
  }
  return [...unique].sort((a, b) => a - b);
}

function expandAndSortCuts(cuts: readonly CutRequirement[]): ExpandedCut[] {
  const expanded: ExpandedCut[] = [];
  let order = 0;

  for (let i = 0; i < cuts.length; i++) {
    const cut = cuts[i];
    if (!cut) continue;
    if (!Number.isFinite(cut.lengthMeters) || cut.lengthMeters <= 0) {
      throw new GeometryError("ERR_VALIDATION", `Cut at index ${i} must have a finite positive lengthMeters`, "cuts");
    }
    const quantity = cut.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new GeometryError("ERR_VALIDATION", `Cut at index ${i} must have an integer quantity >= 1`, "cuts");
    }
    const label = cut.label !== undefined && cut.label.length > 0 ? cut.label : `cut-${i + 1}`;
    for (let q = 0; q < quantity; q++) {
      expanded.push({ label, lengthMeters: cut.lengthMeters, order });
      order++;
    }
  }

  return expanded.sort((a, b) => {
    if (b.lengthMeters !== a.lengthMeters) return b.lengthMeters - a.lengthMeters;
    const labelDiff = a.label.localeCompare(b.label);
    return labelDiff !== 0 ? labelDiff : a.order - b.order;
  });
}

function findBestOpenBoard(boards: readonly MutableBoard[], cutLength: number, kerfMeters: number): number {
  let bestIndex = -1;
  let bestLeftover = Number.POSITIVE_INFINITY;
  const required = cutLength + kerfMeters;

  for (let i = 0; i < boards.length; i++) {
    const board = boards[i];
    if (!board) continue;
    const remaining = board.usableLengthMeters - (board.usedLengthMeters + board.kerfLossMeters);
    const leftover = remaining - required;
    if (leftover >= -EPSILON && leftover < bestLeftover - EPSILON) {
      bestLeftover = leftover;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function selectSmallestStock(sortedStock: readonly number[], cutLength: number, perEndTrimMeters: number): number {
  const totalTrim = 2 * perEndTrimMeters;
  for (const stockLength of sortedStock) {
    if (stockLength - totalTrim >= cutLength - EPSILON) return stockLength;
  }
  const maxUsable = Math.max(0, (sortedStock[sortedStock.length - 1] ?? 0) - totalTrim);
  throw new GeometryError(
    "ERR_CUT_EXCEEDS_STOCK",
    `Cut length ${cutLength} m exceeds maximum usable stock length ${normalizeZero(maxUsable)} m`,
    "cuts",
  );
}

function placeCutOnBoard(board: MutableBoard, cut: ExpandedCut, kerfMeters: number): void {
  const kerfToAdd = board.cuts.length > 0 ? kerfMeters : 0;
  const startOffset = board.perEndTrimMeters + board.usedLengthMeters + board.kerfLossMeters + kerfToAdd;
  board.cuts.push({
    label: cut.label,
    lengthMeters: cut.lengthMeters,
    startOffsetMeters: normalizeZero(startOffset),
  });
  board.usedLengthMeters += cut.lengthMeters;
  board.kerfLossMeters += kerfToAdd;
}

function finalizeBoard(board: MutableBoard, boardIndex: number): OptimizedBoard {
  const usableLengthMeters = Math.max(0, normalizeZero(board.usableLengthMeters));
  const usedLengthMeters = normalizeZero(board.usedLengthMeters);
  const kerfLossMeters = normalizeZero(board.kerfLossMeters);
  const endTrimMeters = normalizeZero(2 * board.perEndTrimMeters);
  const offcutMeters = Math.max(0, normalizeZero(usableLengthMeters - (usedLengthMeters + kerfLossMeters)));

  return {
    boardIndex,
    stockLengthMeters: board.stockLengthMeters,
    usableLengthMeters,
    endTrimMeters,
    cuts: board.cuts,
    kerfLossMeters,
    usedLengthMeters,
    offcutMeters,
  };
}

function computeResult(boards: readonly OptimizedBoard[]): CutListResult {
  const sum = (pick: (board: OptimizedBoard) => number): number =>
    normalizeZero(boards.reduce((acc, board) => acc + pick(board), 0));

  const totalStockMeters = sum((b) => b.stockLengthMeters);
  const totalUsedMeters = sum((b) => b.usedLengthMeters);
  const totalKerfMeters = sum((b) => b.kerfLossMeters);
  const totalEndTrimMeters = sum((b) => b.endTrimMeters);
  const totalOffcutMeters = sum((b) => b.offcutMeters);
  const totalWasteMeters = totalKerfMeters + totalEndTrimMeters + totalOffcutMeters;
  const wastePercent = totalStockMeters > 0 ? Math.max(0, normalizeZero((totalWasteMeters / totalStockMeters) * 100)) : 0;

  return {
    algorithm: "BFD_heuristic",
    boards: [...boards],
    totalBoards: boards.length,
    totalStockMeters,
    totalUsedMeters,
    totalKerfMeters,
    totalEndTrimMeters,
    totalOffcutMeters,
    wastePercent,
  };
}

/**
 * Deterministic 1D cutting-stock optimizer using Best-Fit Decreasing (BFD).
 * Accounts for saw kerf between consecutive cuts and trim allowance on both board ends.
 */
export function optimizeBoardCutList(input: CutListInput): CutListResult {
  const sortedStock = validateAndSortStockLengths(input.stockLengthsMeters);
  const kerfMeters = validateAllowance(input.kerfMeters, "kerfMeters");
  const perEndTrimMeters = validateAllowance(input.endTrimMeters, "endTrimMeters");
  const sortedCuts = expandAndSortCuts(input.cuts);

  const openBoards: MutableBoard[] = [];

  for (const cut of sortedCuts) {
    const existingIndex = findBestOpenBoard(openBoards, cut.lengthMeters, kerfMeters);
    if (existingIndex !== -1) {
      const targetBoard = openBoards[existingIndex];
      if (targetBoard) placeCutOnBoard(targetBoard, cut, kerfMeters);
      continue;
    }

    const stockLengthMeters = selectSmallestStock(sortedStock, cut.lengthMeters, perEndTrimMeters);
    const newBoard: MutableBoard = {
      stockLengthMeters,
      usableLengthMeters: stockLengthMeters - 2 * perEndTrimMeters,
      perEndTrimMeters,
      cuts: [],
      usedLengthMeters: 0,
      kerfLossMeters: 0,
    };
    placeCutOnBoard(newBoard, cut, kerfMeters);
    openBoards.push(newBoard);
  }

  return computeResult(openBoards.map((board, index) => finalizeBoard(board, index)));
}
