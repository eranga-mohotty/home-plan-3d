import {
  ProjectExportEnvelopeSchema,
  type ModelSnapshot,
  type Scenario,
  type SceneObject,
} from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import rawRectRoom from "../../../../../samples/rect-room.hometwin.json";
import {
  canRedoHistory,
  canUndoHistory,
  computeGhostObjects,
  computeLocalScenarioDiff,
  computeScenarioCollisions,
  createEmptyHistory,
  deriveFloorOperations,
  executeOperation,
  executeOperationBatch,
  formatScenarioStatusLabel,
  getComparisonBaseScenario,
  groupScenarios,
  HISTORY_LIMIT,
  isScenarioReadOnly,
  peekRedoLabel,
  peekUndoLabel,
  redoHistory,
  undoHistory,
} from "./scenarioViewModel";

const sampleEnvelope = ProjectExportEnvelopeSchema.parse(rawRectRoom);
const baseScenarioFixture = sampleEnvelope.scenarios[0] as Scenario;

function cloneSnapshot(snapshot: ModelSnapshot = baseScenarioFixture.snapshot): ModelSnapshot {
  return structuredClone(snapshot);
}

function makeObject(overrides: Partial<SceneObject> = {}): SceneObject {
  const floorId = baseScenarioFixture.snapshot.floors[0]?.id ?? "floor-ground";
  return {
    id: overrides.id ?? "obj-test-1",
    floorId: overrides.floorId ?? floorId,
    parentAreaId: overrides.parentAreaId ?? baseScenarioFixture.snapshot.rooms[0]?.id ?? null,
    name: overrides.name ?? "Patio Table",
    category: overrides.category ?? "furniture",
    geometryType: overrides.geometryType ?? "box",
    position: overrides.position ?? { x: 2, y: 0, z: 1.5 },
    rotationDeg: overrides.rotationDeg ?? 0,
    dimensions: overrides.dimensions ?? { width: 1.2, height: 0.75, depth: 0.8 },
    castsShadow: overrides.castsShadow ?? true,
    colorHex: overrides.colorHex ?? "#64748b",
    status: overrides.status ?? "proposed",
    measurement: overrides.measurement ?? {
      sourceType: "assumed",
      verifiedByUser: false,
      updatedAt: "2026-12-30T00:00:00.000Z",
    },
    ...(overrides.clearance ? { clearance: overrides.clearance } : {}),
  };
}

describe("scenarioViewModel", () => {
  it("supports execute -> undo -> redo across object and room operations identically", () => {
    const start = cloneSnapshot();
    const table = makeObject({ id: "obj-table-1", name: "Oak Table" });

    let history = createEmptyHistory();
    expect(canUndoHistory(history)).toBe(false);
    expect(canRedoHistory(history)).toBe(false);

    const added = executeOperation(start, history, { type: "ADD_OBJECT", object: table });
    history = added.history;
    expect(added.snapshot.objects).toHaveLength(start.objects.length + 1);
    expect(canUndoHistory(history)).toBe(true);
    expect(peekUndoLabel(history)).toBe('Add object "Oak Table"');

    const moved = executeOperation(added.snapshot, history, {
      type: "MOVE_OBJECT",
      objectId: table.id,
      position: { x: 2.6, y: 0, z: 1.8 },
    });
    history = moved.history;
    expect(moved.snapshot.objects.find((o) => o.id === table.id)?.position).toEqual({ x: 2.6, y: 0, z: 1.8 });

    const undoneMove = undoHistory(moved.snapshot, history);
    expect(undoneMove).not.toBeNull();
    if (!undoneMove) return;
    expect(undoneMove.snapshot).toEqual(added.snapshot);
    expect(canRedoHistory(undoneMove.history)).toBe(true);
    expect(peekRedoLabel(undoneMove.history)).toBe("Move object");

    const redoneMove = redoHistory(undoneMove.snapshot, undoneMove.history);
    expect(redoneMove).not.toBeNull();
    if (!redoneMove) return;
    expect(redoneMove.snapshot).toEqual(moved.snapshot);

    const undoneAll1 = undoHistory(redoneMove.snapshot, redoneMove.history);
    if (!undoneAll1) return;
    const undoneAll2 = undoHistory(undoneAll1.snapshot, undoneAll1.history);
    if (!undoneAll2) return;
    expect(undoneAll2.snapshot).toEqual(start);
    expect(undoHistory(undoneAll2.snapshot, undoneAll2.history)).toBeNull();
  });

  it("caps undo history at HISTORY_LIMIT and clears redo stack on new edit", () => {
    const start = cloneSnapshot();
    const table = makeObject({ id: "obj-limit-1" });
    let cursor = executeOperation(start, createEmptyHistory(), { type: "ADD_OBJECT", object: table });

    for (let i = 1; i <= HISTORY_LIMIT + 5; i += 1) {
      cursor = executeOperation(cursor.snapshot, cursor.history, {
        type: "ROTATE_OBJECT",
        objectId: table.id,
        rotationDeg: i % 360,
      });
    }
    expect(cursor.history.past).toHaveLength(HISTORY_LIMIT);

    const undone = undoHistory(cursor.snapshot, cursor.history);
    expect(undone).not.toBeNull();
    if (!undone) return;
    expect(undone.history.future).toHaveLength(1);

    const branched = executeOperation(undone.snapshot, undone.history, {
      type: "ROTATE_OBJECT",
      objectId: table.id,
      rotationDeg: 90,
    });
    expect(branched.history.future).toHaveLength(0);
  });

  it("derives reversible floor operations with object updates before room deletions", () => {
    const snapshot = cloneSnapshot();
    const floor = snapshot.floors[0];
    if (!floor) throw new Error("Missing floor");
    const room = snapshot.rooms[0];
    if (!room) throw new Error("Missing room");
    const linked = makeObject({ id: "obj-linked-1", parentAreaId: room.id });

    const prevSnapshot: ModelSnapshot = {
      ...snapshot,
      objects: [...snapshot.objects, linked],
    };
    const prevFloor = {
      floor,
      rooms: prevSnapshot.rooms,
      walls: prevSnapshot.walls,
      objects: prevSnapshot.objects,
    };
    const nextFloor = {
      floor,
      rooms: [],
      walls: prevSnapshot.walls,
      objects: prevSnapshot.objects.map((o) =>
        o.id === linked.id ? { ...o, parentAreaId: null } : o,
      ),
    };

    const ops = deriveFloorOperations(prevFloor, nextFloor);
    expect(ops.map((o) => o.type)).toEqual(["UPDATE_OBJECT", "DELETE_ROOM"]);

    const applied = executeOperationBatch(prevSnapshot, createEmptyHistory(), ops, "Delete room");
    expect(applied.snapshot.rooms).toHaveLength(0);
    expect(applied.snapshot.objects.find((o) => o.id === linked.id)?.parentAreaId).toBeNull();

    const undone = undoHistory(applied.snapshot, applied.history);
    expect(undone).not.toBeNull();
    if (!undone) return;
    expect(undone.snapshot).toEqual(prevSnapshot);
  });

  it("computes ghost objects and local diff for added, modified, and removed objects only", () => {
    const baseSnap = cloneSnapshot();
    const unchanged = makeObject({ id: "obj-same", name: "Unchanged Chair", position: { x: 0.8, y: 0, z: 0.8 } });
    const removed = makeObject({ id: "obj-removed", name: "Old Lamp", position: { x: 3.1, y: 0, z: 0.8 } });
    const movedBefore = makeObject({ id: "obj-moved", name: "Sofa", position: { x: 1.5, y: 0, z: 2.0 } });
    const movedAfter: SceneObject = { ...movedBefore, position: { x: 2.2, y: 0, z: 2.0 } };
    const added = makeObject({ id: "obj-added", name: "New Pergola", position: { x: 2.0, y: 0, z: 1.5 } });

    const withBase: ModelSnapshot = { ...baseSnap, objects: [unchanged, removed, movedBefore] };
    const withProposed: ModelSnapshot = { ...baseSnap, objects: [unchanged, movedAfter, added] };

    const ghosts = computeGhostObjects(withBase, withProposed, baseSnap.floors[0]?.id);
    expect(ghosts.existing.map((o) => o.id)).toEqual(["obj-removed", "obj-moved"]);
    expect(ghosts.proposed.map((o) => o.id)).toEqual(["obj-moved", "obj-added"]);

    const diff = computeLocalScenarioDiff(withBase, withProposed);
    expect(diff.added.map((o) => o.id)).toEqual(["obj-added"]);
    expect(diff.removed.map((o) => o.id)).toEqual(["obj-removed"]);
    expect(diff.modified).toEqual([{ id: "obj-moved", name: "Sofa", changedFields: ["position"] }]);
  });

  it("summarizes solid collisions and clearance violations for a scenario floor", () => {
    const baseSnap = cloneSnapshot();
    const objA = makeObject({
      id: "obj-col-a",
      name: "Bench A",
      position: { x: 2, y: 0, z: 1.5 },
      dimensions: { width: 1.0, height: 0.8, depth: 1.0 },
    });
    const objB = makeObject({
      id: "obj-col-b",
      name: "Bench B",
      position: { x: 2.4, y: 0, z: 1.5 },
      dimensions: { width: 1.0, height: 0.8, depth: 1.0 },
    });
    const collidingSnap: ModelSnapshot = { ...baseSnap, objects: [objA, objB] };
    const summary = computeScenarioCollisions(collidingSnap, baseSnap.floors[0]?.id);
    expect(summary.hasError).toBe(true);
    expect(summary.solidCollisions.length).toBeGreaterThanOrEqual(1);
    expect(summary.checkError).toBeNull();

    const cleanSummary = computeScenarioCollisions(baseSnap, baseSnap.floors[0]?.id);
    expect(cleanSummary.hasError).toBe(false);
    expect(cleanSummary.totalIssues).toBe(0);
  });

  it("groups scenarios, resolves comparison baseline, and exposes status helpers", () => {
    const approved: Scenario = { ...baseScenarioFixture, id: "s-app", status: "approved", name: "Approved" };
    const draft: Scenario = {
      ...baseScenarioFixture,
      id: "s-draft",
      status: "draft",
      name: "Pergola Option",
      baseScenarioId: approved.id,
    };
    const archived: Scenario = { ...baseScenarioFixture, id: "s-arch", status: "archived", name: "Old Base" };
    const list = [archived, draft, approved];

    const grouped = groupScenarios(list);
    expect(grouped.baselines.map((s) => s.id)).toEqual(["s-app"]);
    expect(grouped.drafts.map((s) => s.id)).toEqual(["s-draft"]);
    expect(grouped.archived.map((s) => s.id)).toEqual(["s-arch"]);

    expect(getComparisonBaseScenario(list, draft)?.id).toBe("s-app");
    expect(getComparisonBaseScenario(list, approved)).toBeNull();

    expect(isScenarioReadOnly("archived")).toBe(true);
    expect(isScenarioReadOnly("draft")).toBe(false);
    expect(isScenarioReadOnly("base")).toBe(false);

    expect(formatScenarioStatusLabel("base")).toBe("Base");
    expect(formatScenarioStatusLabel("approved")).toBe("Approved");
    expect(formatScenarioStatusLabel("draft")).toBe("Draft");
    expect(formatScenarioStatusLabel("archived")).toBe("Archived (Read-only)");
  });
});
