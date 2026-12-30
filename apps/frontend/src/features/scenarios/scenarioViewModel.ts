import {
  applyOperation,
  applyOperations,
  checkObjectCollisions,
  computeSnapshotDiff,
  invertOperation,
  type ClearanceIssue,
  type CollisionIssue,
} from "@hometwin/geometry-core";
import type {
  ModelSnapshot,
  RoomArea,
  RoomAreaPatch,
  Scenario,
  ScenarioDiff,
  ScenarioOperation,
  ScenarioStatus,
  SceneObject,
  SceneObjectPatch,
  Wall,
  WallPatch,
} from "@hometwin/shared-schemas";
import type { PlanFloorModel } from "../editor-2d/planEditorModel";

export const HISTORY_LIMIT = 50;

export interface HistoryBatch {
  readonly forward: readonly ScenarioOperation[];
  /** Inverse operations ordered for sequential execution during undo. */
  readonly inverse: readonly ScenarioOperation[];
  readonly label: string;
}

export interface ScenarioHistoryState {
  readonly past: readonly HistoryBatch[];
  readonly future: readonly HistoryBatch[];
}

export interface HistoryStepResult {
  readonly snapshot: ModelSnapshot;
  readonly history: ScenarioHistoryState;
  readonly entry: HistoryBatch;
}

export interface GhostObjectsPair {
  existing: SceneObject[];
  proposed: SceneObject[];
}

export interface CollisionSummary {
  readonly solidCollisions: readonly CollisionIssue[];
  readonly clearanceViolations: readonly ClearanceIssue[];
  readonly totalIssues: number;
  readonly hasError: boolean;
  readonly checkError: string | null;
}

export interface GroupedScenarios {
  readonly baselines: Scenario[];
  readonly drafts: Scenario[];
  readonly archived: Scenario[];
}

export function createEmptyHistory(): ScenarioHistoryState {
  return { past: [], future: [] };
}

export function canUndoHistory(history: ScenarioHistoryState): boolean {
  return history.past.length > 0;
}

export function canRedoHistory(history: ScenarioHistoryState): boolean {
  return history.future.length > 0;
}

export function peekUndoLabel(history: ScenarioHistoryState): string | null {
  return history.past[history.past.length - 1]?.label ?? null;
}

export function peekRedoLabel(history: ScenarioHistoryState): string | null {
  return history.future[history.future.length - 1]?.label ?? null;
}

export function describeOperation(op: ScenarioOperation): string {
  switch (op.type) {
    case "ADD_WALL":
      return "Add wall";
    case "UPDATE_WALL":
      return "Update wall";
    case "DELETE_WALL":
      return "Delete wall";
    case "ADD_ROOM":
      return `Add room "${op.room.name}"`;
    case "UPDATE_ROOM":
      return "Update room";
    case "DELETE_ROOM":
      return "Delete room";
    case "ADD_OBJECT":
      return `Add object "${op.object.name}"`;
    case "UPDATE_OBJECT":
      return "Update object";
    case "MOVE_OBJECT":
      return "Move object";
    case "ROTATE_OBJECT":
      return "Rotate object";
    case "DELETE_OBJECT":
      return "Delete object";
  }
}

export function executeOperationBatch(
  snapshot: ModelSnapshot,
  history: ScenarioHistoryState,
  ops: readonly ScenarioOperation[],
  label?: string,
): HistoryStepResult {
  let cursor = snapshot;
  const inversesReversed: ScenarioOperation[] = [];
  for (const op of ops) {
    inversesReversed.push(invertOperation(cursor, op));
    cursor = applyOperation(cursor, op);
  }
  const entry: HistoryBatch = {
    forward: ops.map((op) => structuredClone(op)),
    inverse: inversesReversed.reverse(),
    label: label ?? (ops[0] ? describeOperation(ops[0]) : "Edit"),
  };
  const nextPast = [...history.past, entry];
  const trimmedPast = nextPast.length > HISTORY_LIMIT ? nextPast.slice(nextPast.length - HISTORY_LIMIT) : nextPast;
  return {
    snapshot: cursor,
    history: { past: trimmedPast, future: [] },
    entry,
  };
}

export function executeOperation(
  snapshot: ModelSnapshot,
  history: ScenarioHistoryState,
  op: ScenarioOperation,
  label?: string,
): HistoryStepResult {
  return executeOperationBatch(snapshot, history, [op], label ?? describeOperation(op));
}

export function undoHistory(
  snapshot: ModelSnapshot,
  history: ScenarioHistoryState,
): HistoryStepResult | null {
  const entry = history.past[history.past.length - 1];
  if (!entry) return null;
  const nextSnapshot = applyOperations(snapshot, entry.inverse);
  return {
    snapshot: nextSnapshot,
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, entry],
    },
    entry,
  };
}

export function redoHistory(
  snapshot: ModelSnapshot,
  history: ScenarioHistoryState,
): HistoryStepResult | null {
  const entry = history.future[history.future.length - 1];
  if (!entry) return null;
  const nextSnapshot = applyOperations(snapshot, entry.forward);
  return {
    snapshot: nextSnapshot,
    history: {
      past: [...history.past, entry],
      future: history.future.slice(0, -1),
    },
    entry,
  };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(recA), ...Object.keys(recB)])) {
    if (!deepEqual(recA[key], recB[key])) return false;
  }
  return true;
}

function buildPatch<T extends { id: string }>(before: T, after: T): Record<string, unknown> {
  const recA = before as Record<string, unknown>;
  const recB = after as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(recA), ...Object.keys(recB)])) {
    if (key === "id") continue;
    if (!deepEqual(recA[key], recB[key])) {
      patch[key] = structuredClone(recB[key]);
    }
  }
  return patch;
}

function deriveObjectUpdateOp(before: SceneObject, after: SceneObject): ScenarioOperation | null {
  const patch = buildPatch(before, after);
  const keys = Object.keys(patch);
  if (keys.length === 0) return null;
  if (keys.length === 1 && keys[0] === "position") {
    return { type: "MOVE_OBJECT", objectId: after.id, position: structuredClone(after.position) };
  }
  if (keys.length === 1 && keys[0] === "rotationDeg") {
    return { type: "ROTATE_OBJECT", objectId: after.id, rotationDeg: after.rotationDeg };
  }
  return { type: "UPDATE_OBJECT", objectId: after.id, patch: patch as SceneObjectPatch };
}

function diffCollectionOps<T extends { id: string }>(
  beforeItems: readonly T[],
  afterItems: readonly T[],
  onDelete: (id: string) => ScenarioOperation,
  onAdd: (item: T) => ScenarioOperation,
  onUpdate: (before: T, after: T) => ScenarioOperation | null,
): ScenarioOperation[] {
  const ops: ScenarioOperation[] = [];
  const beforeById = new Map(beforeItems.map((item) => [item.id, item]));
  const afterById = new Map(afterItems.map((item) => [item.id, item]));

  for (const item of beforeItems) {
    if (!afterById.has(item.id)) ops.push(onDelete(item.id));
  }
  for (const item of afterItems) {
    const prev = beforeById.get(item.id);
    if (!prev) {
      ops.push(onAdd(structuredClone(item)));
    } else {
      const updateOp = onUpdate(prev, item);
      if (updateOp) ops.push(updateOp);
    }
  }
  return ops;
}

/**
 * Computes ordered ScenarioOperations transforming `prev` floor entities into `next`.
 * Object updates run before room deletions so parentAreaId references stay cleanly reversible.
 */
export function deriveFloorOperations(
  prev: PlanFloorModel,
  next: PlanFloorModel,
): ScenarioOperation[] {
  const wallOps = diffCollectionOps<Wall>(
    prev.walls,
    next.walls,
    (wallId) => ({ type: "DELETE_WALL", wallId }),
    (wall) => ({ type: "ADD_WALL", wall }),
    (before, after) => {
      const patch = buildPatch(before, after);
      return Object.keys(patch).length > 0 ? { type: "UPDATE_WALL", wallId: after.id, patch: patch as WallPatch } : null;
    },
  );
  const objectOps = diffCollectionOps<SceneObject>(
    prev.objects,
    next.objects,
    (objectId) => ({ type: "DELETE_OBJECT", objectId }),
    (object) => ({ type: "ADD_OBJECT", object }),
    deriveObjectUpdateOp,
  );
  const roomOps = diffCollectionOps<RoomArea>(
    prev.rooms,
    next.rooms,
    (roomId) => ({ type: "DELETE_ROOM", roomId }),
    (room) => ({ type: "ADD_ROOM", room }),
    (before, after) => {
      const patch = buildPatch(before, after);
      return Object.keys(patch).length > 0 ? { type: "UPDATE_ROOM", roomId: after.id, patch: patch as RoomAreaPatch } : null;
    },
  );
  return [...objectOps, ...roomOps, ...wallOps];
}

/**
 * Returns muted existing footprints (removed or pre-edit) vs emerald proposed footprints
 * (added or post-edit) so unchanged objects are not duplicated over the live scene.
 */
export function computeGhostObjects(
  baseSnapshot: ModelSnapshot,
  proposedSnapshot: ModelSnapshot,
  floorId?: string,
): GhostObjectsPair {
  const baseObjects = floorId === undefined ? baseSnapshot.objects : baseSnapshot.objects.filter((o) => o.floorId === floorId);
  const proposedObjects = floorId === undefined ? proposedSnapshot.objects : proposedSnapshot.objects.filter((o) => o.floorId === floorId);
  const baseById = new Map(baseObjects.map((o) => [o.id, o]));
  const proposedById = new Map(proposedObjects.map((o) => [o.id, o]));

  const existing: SceneObject[] = [];
  const proposed: SceneObject[] = [];

  for (const baseObj of baseObjects) {
    const nextObj = proposedById.get(baseObj.id);
    if (!nextObj || !deepEqual(baseObj, nextObj)) {
      existing.push(baseObj);
    }
  }
  for (const nextObj of proposedObjects) {
    const prevObj = baseById.get(nextObj.id);
    if (!prevObj || !deepEqual(prevObj, nextObj)) {
      proposed.push(nextObj);
    }
  }
  return { existing, proposed };
}

export function computeLocalScenarioDiff(
  baseSnapshot: ModelSnapshot,
  proposedSnapshot: ModelSnapshot,
): ScenarioDiff {
  return computeSnapshotDiff(baseSnapshot, proposedSnapshot);
}

export function computeScenarioCollisions(
  snapshot: ModelSnapshot,
  floorId?: string,
): CollisionSummary {
  const floors = floorId === undefined ? snapshot.floors : snapshot.floors.filter((f) => f.id === floorId);
  const solidCollisions: CollisionIssue[] = [];
  const clearanceViolations: ClearanceIssue[] = [];
  let checkError: string | null = null;

  for (const floor of floors) {
    const objects = snapshot.objects.filter((o) => o.floorId === floor.id);
    const walls = snapshot.walls.filter((w) => w.floorId === floor.id);
    try {
      const result = checkObjectCollisions(objects, walls, floor.elevation);
      solidCollisions.push(...result.solidCollisions);
      clearanceViolations.push(...result.clearanceViolations);
    } catch (error) {
      checkError = error instanceof Error ? error.message : "Failed to run collision check.";
    }
  }

  return {
    solidCollisions,
    clearanceViolations,
    totalIssues: solidCollisions.length + clearanceViolations.length,
    hasError: solidCollisions.length > 0,
    checkError,
  };
}

export function groupScenarios(scenarios: readonly Scenario[]): GroupedScenarios {
  const baselines: Scenario[] = [];
  const drafts: Scenario[] = [];
  const archived: Scenario[] = [];
  for (const scenario of scenarios) {
    if (scenario.status === "draft") drafts.push(scenario);
    else if (scenario.status === "archived") archived.push(scenario);
    else baselines.push(scenario);
  }
  return { baselines, drafts, archived };
}

export function getComparisonBaseScenario(
  scenarios: readonly Scenario[],
  activeScenario: Scenario,
): Scenario | null {
  if (activeScenario.status !== "draft") return null;
  if (activeScenario.baseScenarioId !== null) {
    const direct = scenarios.find((s) => s.id === activeScenario.baseScenarioId);
    if (direct && direct.id !== activeScenario.id) return direct;
  }
  return scenarios.find((s) => (s.status === "base" || s.status === "approved") && s.id !== activeScenario.id) ?? null;
}

export function isScenarioReadOnly(status: ScenarioStatus): boolean {
  return status === "archived";
}

export function formatScenarioStatusLabel(status: ScenarioStatus): string {
  switch (status) {
    case "base":
      return "Base";
    case "approved":
      return "Approved";
    case "draft":
      return "Draft";
    case "archived":
      return "Archived (Read-only)";
  }
}
