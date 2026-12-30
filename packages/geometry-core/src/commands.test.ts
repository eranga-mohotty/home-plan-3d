import {
  ModelSnapshotSchema,
  ScenarioDiffSchema,
  ScenarioOperationSchema,
  type ModelSnapshot,
  type RoomArea,
  type ScenarioOperation,
  type SceneObject,
  type Wall,
} from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import poolPatioSample from "../../../samples/pool-patio.hometwin.json";
import rectRoomSample from "../../../samples/rect-room.hometwin.json";
import {
  applyOperation,
  applyOperations,
  computeSnapshotDiff,
  invertOperation,
  type CommandErrorCode,
} from "./commands.js";
import { GeometryError } from "./polygon.js";

const TIMESTAMP = "2026-12-30T00:00:00.000Z";
const BASE_MEASUREMENT = {
  sourceType: "assumed" as const,
  verifiedByUser: false,
  updatedAt: TIMESTAMP,
};

function loadRectSnapshot(): ModelSnapshot {
  const raw = rectRoomSample.scenarios[0]?.snapshot;
  if (!raw) throw new Error("Missing rect-room sample snapshot");
  return ModelSnapshotSchema.parse(raw);
}

function loadPoolSnapshot(): ModelSnapshot {
  const raw = poolPatioSample.scenarios[0]?.snapshot;
  if (!raw) throw new Error("Missing pool-patio sample snapshot");
  return ModelSnapshotSchema.parse(raw);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

function expectCmdError(fn: () => unknown, expectedCode: CommandErrorCode): void {
  try {
    fn();
    expect.unreachable(`Expected GeometryError(${expectedCode}) to be thrown`);
  } catch (error) {
    expect(error).toBeInstanceOf(GeometryError);
    expect((error as GeometryError).code as string).toBe(expectedCode);
  }
}

function makeWall(id: string, floorId: string, overrides: Partial<Wall> = {}): Wall {
  return {
    id,
    floorId,
    startPoint: { x: 0, z: 4 },
    endPoint: { x: 4, z: 4 },
    thickness: 0.15,
    height: 2.7,
    isExterior: false,
    openings: [],
    measurement: BASE_MEASUREMENT,
    ...overrides,
  };
}

function makeRoom(id: string, floorId: string, overrides: Partial<RoomArea> = {}): RoomArea {
  return {
    id,
    floorId,
    name: "Utility Alcove",
    category: "other",
    isOutdoor: false,
    boundary: [
      { x: 0, z: 4 },
      { x: 2, z: 4 },
      { x: 2, z: 6 },
      { x: 0, z: 6 },
    ],
    measurement: BASE_MEASUREMENT,
    ...overrides,
  };
}

function makeObject(
  id: string,
  floorId: string,
  parentAreaId: string | null,
  overrides: Partial<SceneObject> = {},
): SceneObject {
  return {
    id,
    floorId,
    parentAreaId,
    name: "Side Table",
    category: "furniture",
    geometryType: "box",
    position: { x: 3.0, y: 0.0, z: 2.0 },
    rotationDeg: 0,
    dimensions: { width: 0.5, height: 0.55, depth: 0.5 },
    castsShadow: true,
    status: "proposed",
    measurement: BASE_MEASUREMENT,
    ...overrides,
  };
}

function buildAllElevenOps(
  snapshot: ModelSnapshot,
  floorId: string,
  wallId: string,
  roomId: string,
  objectId: string,
  existingRoomId: string,
): Array<{ label: string; op: ScenarioOperation }> {
  const targetWall = snapshot.walls.find((w) => w.id === wallId);
  if (!targetWall) throw new Error(`Missing wall ${wallId}`);
  const firstOpening = targetWall.openings[0];

  return [
    { label: "ADD_WALL", op: { type: "ADD_WALL", wall: makeWall("wall-added", floorId) } },
    {
      label: "UPDATE_WALL",
      op: {
        type: "UPDATE_WALL",
        wallId,
        patch: {
          thickness: 0.3,
          material: "brick",
          ...(firstOpening
            ? { openings: [{ ...firstOpening, offsetAlongWall: firstOpening.offsetAlongWall + 0.1 }] }
            : {}),
        },
      },
    },
    { label: "DELETE_WALL", op: { type: "DELETE_WALL", wallId } },
    { label: "ADD_ROOM", op: { type: "ADD_ROOM", room: makeRoom("room-added", floorId) } },
    {
      label: "UPDATE_ROOM",
      op: {
        type: "UPDATE_ROOM",
        roomId,
        patch: { name: "Renamed Zone", isOutdoor: true },
      },
    },
    { label: "DELETE_ROOM", op: { type: "DELETE_ROOM", roomId } },
    { label: "ADD_OBJECT", op: { type: "ADD_OBJECT", object: makeObject("obj-added", floorId, existingRoomId) } },
    {
      label: "UPDATE_OBJECT",
      op: {
        type: "UPDATE_OBJECT",
        objectId,
        patch: {
          name: "Updated Entity",
          colorHex: "#224466",
          clearance: {
            frontMeters: 0.6,
            backMeters: 0.2,
            leftMeters: 0.1,
            rightMeters: 0.1,
            topMeters: 0.0,
            reason: "Access clearance",
          },
        },
      },
    },
    {
      label: "MOVE_OBJECT",
      op: { type: "MOVE_OBJECT", objectId, position: { x: 1.5, y: 0.2, z: 2.5 } },
    },
    {
      label: "ROTATE_OBJECT",
      op: { type: "ROTATE_OBJECT", objectId, rotationDeg: 135 },
    },
    { label: "DELETE_OBJECT", op: { type: "DELETE_OBJECT", objectId } },
  ];
}

describe("commands apply -> undo -> redo across all 11 ScenarioOperation variants", () => {
  it("round-trips all 11 ops with deep equality and immutability on rect-room", () => {
    const base = loadRectSnapshot();
    const cases = buildAllElevenOps(base, "floor-0", "wall-west", "room-study", "obj-bookshelf-1", "room-study");
    expect(cases).toHaveLength(11);

    for (const { label, op } of cases) {
      const frozenBefore = deepFreeze(structuredClone(base));
      const beforeCopy = structuredClone(base);
      const inverseOp = invertOperation(frozenBefore, op);
      const after = applyOperation(frozenBefore, op);

      expect(frozenBefore, `${label} mutated input`).toEqual(beforeCopy);
      expect(after, `${label} did not change snapshot`).not.toEqual(beforeCopy);

      const undone = applyOperation(deepFreeze(after), inverseOp);
      expect(undone, `${label} undo mismatch`).toStrictEqual(beforeCopy);

      const redone = applyOperation(deepFreeze(undone), op);
      expect(redone, `${label} redo mismatch`).toStrictEqual(after);
    }
  });

  it("round-trips all 11 ops with deep equality and immutability on pool-patio", () => {
    const base = loadPoolSnapshot();
    const cases = buildAllElevenOps(
      base,
      "floor-ground",
      "wall-house-rear",
      "area-pool-deck",
      "obj-house-eave",
      "area-patio",
    );
    expect(cases).toHaveLength(11);

    for (const { label, op } of cases) {
      const frozenBefore = deepFreeze(structuredClone(base));
      const beforeCopy = structuredClone(base);
      const inverseOp = invertOperation(frozenBefore, op);
      const after = applyOperation(frozenBefore, op);

      expect(frozenBefore, `${label} mutated input`).toEqual(beforeCopy);
      const undone = applyOperation(deepFreeze(after), inverseOp);
      expect(undone, `${label} undo mismatch`).toStrictEqual(beforeCopy);

      const redone = applyOperation(deepFreeze(undone), op);
      expect(redone, `${label} redo mismatch`).toStrictEqual(after);
    }
  });

  it("restores null parentAreaId and removes previously absent optional fields on undo", () => {
    const base = loadPoolSnapshot();
    const op: ScenarioOperation = {
      type: "UPDATE_OBJECT",
      objectId: "obj-house-eave",
      patch: { parentAreaId: "area-patio", clearance: undefined },
    };
    const inverse = invertOperation(base, op);
    expect(ScenarioOperationSchema.safeParse(inverse).success).toBe(true);
    const after = applyOperation(base, op);
    expect(after.objects.find((o) => o.id === "obj-house-eave")?.parentAreaId).toBe("area-patio");
    expect(applyOperation(after, inverse)).toStrictEqual(base);
  });

  it("restores exact entity set when undoing deletion of a non-last element", () => {
    const base = loadPoolSnapshot();
    const op: ScenarioOperation = { type: "DELETE_OBJECT", objectId: "obj-pool-main" };
    const inverse = invertOperation(base, op);
    const after = applyOperation(base, op);
    expect(after.objects).toHaveLength(base.objects.length - 1);

    const undone = applyOperation(after, inverse);
    const byId = (s: ModelSnapshot) => new Map(s.objects.map((o) => [o.id, o]));
    expect(byId(undone)).toEqual(byId(base));
  });

  it("supports batch execution via applyOperations including empty op list", () => {
    const base = deepFreeze(loadRectSnapshot());
    const cloned = applyOperations(base, []);
    expect(cloned).toEqual(base);
    expect(cloned).not.toBe(base);

    const ops: ScenarioOperation[] = [
      { type: "ADD_OBJECT", object: makeObject("obj-batch-1", "floor-0", "room-study") },
      { type: "MOVE_OBJECT", objectId: "obj-batch-1", position: { x: 2.5, y: 0, z: 2.0 } },
      { type: "ROTATE_OBJECT", objectId: "obj-batch-1", rotationDeg: 90 },
    ];
    const result = applyOperations(base, ops);
    const placed = result.objects.find((o) => o.id === "obj-batch-1");
    expect(placed?.position).toEqual({ x: 2.5, y: 0, z: 2.0 });
    expect(placed?.rotationDeg).toBe(90);
    expect(base.objects.some((o) => o.id === "obj-batch-1")).toBe(false);
  });
});

describe("computeSnapshotDiff", () => {
  it("returns empty diff for identical snapshots", () => {
    const base = loadRectSnapshot();
    const diff = computeSnapshotDiff(base, structuredClone(base));
    expect(ScenarioDiffSchema.parse(diff)).toEqual({ added: [], removed: [], modified: [] });
  });

  it("detects added, removed, and modified objects, rooms, and walls accurately", () => {
    const base = loadRectSnapshot();
    const addedObj = makeObject("obj-chair-1", "floor-0", "room-study", { name: "Task Chair" });
    const proposed = applyOperations(base, [
      { type: "ADD_OBJECT", object: addedObj },
      { type: "DELETE_OBJECT", objectId: "obj-bookshelf-1" },
      { type: "MOVE_OBJECT", objectId: "obj-desk-1", position: { x: 2.2, y: 0, z: 0.5 } },
      { type: "ROTATE_OBJECT", objectId: "obj-desk-1", rotationDeg: 15 },
      { type: "UPDATE_ROOM", roomId: "room-study", patch: { name: "Studio Office" } },
      { type: "UPDATE_WALL", wallId: "wall-north", patch: { thickness: 0.25 } },
    ]);

    const diff = computeSnapshotDiff(base, proposed);
    expect(() => ScenarioDiffSchema.parse(diff)).not.toThrow();
    expect(diff.added).toEqual([addedObj]);
    expect(diff.removed.map((o) => o.id)).toEqual(["obj-bookshelf-1"]);
    expect(diff.modified).toEqual([
      { id: "obj-desk-1", name: "Work Desk", changedFields: ["position", "rotationDeg"] },
      { id: "room-study", name: "Studio Office", changedFields: ["name"] },
      { id: "wall-north", name: "wall-north", changedFields: ["thickness"] },
    ]);

    // Returned diff entries must be detached clones.
    if (diff.added[0]) diff.added[0].name = "Mutated";
    expect(proposed.objects.find((o) => o.id === "obj-chair-1")?.name).toBe("Task Chair");
  });
});

describe("command error handling", () => {
  it("throws ERR_NOT_FOUND for missing target IDs in applyOperation and invertOperation", () => {
    const base = loadRectSnapshot();
    const missingOps: ScenarioOperation[] = [
      { type: "UPDATE_WALL", wallId: "missing", patch: { thickness: 0.2 } },
      { type: "DELETE_WALL", wallId: "missing" },
      { type: "UPDATE_ROOM", roomId: "missing", patch: { name: "Nope" } },
      { type: "DELETE_ROOM", roomId: "missing" },
      { type: "UPDATE_OBJECT", objectId: "missing", patch: { name: "Nope" } },
      { type: "MOVE_OBJECT", objectId: "missing", position: { x: 0, y: 0, z: 0 } },
      { type: "ROTATE_OBJECT", objectId: "missing", rotationDeg: 45 },
      { type: "DELETE_OBJECT", objectId: "missing" },
    ];
    for (const op of missingOps) {
      expectCmdError(() => applyOperation(base, op), "ERR_NOT_FOUND");
      expectCmdError(() => invertOperation(base, op), "ERR_NOT_FOUND");
    }
  });

  it("throws ERR_VALIDATION for duplicate IDs, duplicate opening IDs, invalid angles, and strict patch keys", () => {
    const base = loadRectSnapshot();
    const existingWall = base.walls[0];
    const existingRoom = base.rooms[0];
    const existingObj = base.objects[0];
    if (!existingWall || !existingRoom || !existingObj) throw new Error("Incomplete rect fixture");

    expectCmdError(() => applyOperation(base, { type: "ADD_WALL", wall: existingWall }), "ERR_VALIDATION");
    expectCmdError(() => applyOperation(base, { type: "ADD_ROOM", room: existingRoom }), "ERR_VALIDATION");
    expectCmdError(() => applyOperation(base, { type: "ADD_OBJECT", object: existingObj }), "ERR_VALIDATION");
    expectCmdError(() => invertOperation(base, { type: "ADD_OBJECT", object: existingObj }), "ERR_VALIDATION");

    const dupOpeningWall = makeWall("wall-dup-opening", "floor-0", {
      openings: [
        {
          id: "win-north-1",
          wallId: "wall-dup-opening",
          type: "window",
          offsetAlongWall: 0.5,
          width: 1.0,
          height: 1.0,
          sillHeight: 0.9,
          measurement: BASE_MEASUREMENT,
        },
      ],
    });
    expectCmdError(() => applyOperation(base, { type: "ADD_WALL", wall: dupOpeningWall }), "ERR_VALIDATION");

    expectCmdError(
      () => applyOperation(base, { type: "ROTATE_OBJECT", objectId: "obj-desk-1", rotationDeg: 360 }),
      "ERR_VALIDATION",
    );
    expectCmdError(
      () =>
        applyOperation(base, {
          type: "UPDATE_OBJECT",
          objectId: "obj-desk-1",
          patch: { id: "hacked" } as never,
        }),
      "ERR_VALIDATION",
    );
    expectCmdError(() => applyOperation(base, { type: "UNKNOWN_OP" } as never), "ERR_VALIDATION");
  });

  it("throws ERR_INVALID_GEOMETRY for invalid resulting wall, opening, or room geometry", () => {
    const base = loadRectSnapshot();
    const northWall = base.walls.find((w) => w.id === "wall-north");
    const northWin = northWall?.openings[0];
    if (!northWall || !northWin) throw new Error("Missing wall-north window fixture");

    // Shortening wall past existing opening [1.25, 2.75]
    expectCmdError(
      () => applyOperation(base, { type: "UPDATE_WALL", wallId: "wall-north", patch: { endPoint: { x: 2.0, z: 0 } } }),
      "ERR_INVALID_GEOMETRY",
    );
    // Lowering wall below existing opening top (0.9 + 1.2 = 2.1)
    expectCmdError(
      () => applyOperation(base, { type: "UPDATE_WALL", wallId: "wall-north", patch: { height: 1.8 } }),
      "ERR_INVALID_GEOMETRY",
    );
    // Overlapping openings on UPDATE_WALL
    expectCmdError(
      () =>
        applyOperation(base, {
          type: "UPDATE_WALL",
          wallId: "wall-north",
          patch: {
            openings: [
              northWin,
              { ...northWin, id: "win-overlap", offsetAlongWall: 2.0 },
            ],
          },
        }),
      "ERR_INVALID_GEOMETRY",
    );
    // Zero-length and sub-minimum wall on ADD_WALL
    expectCmdError(
      () =>
        applyOperation(base, {
          type: "ADD_WALL",
          wall: makeWall("wall-zero", "floor-0", { startPoint: { x: 1, z: 1 }, endPoint: { x: 1, z: 1 } }),
        }),
      "ERR_INVALID_GEOMETRY",
    );
    expectCmdError(
      () =>
        applyOperation(base, {
          type: "ADD_WALL",
          wall: makeWall("wall-tiny", "floor-0", { startPoint: { x: 0, z: 5 }, endPoint: { x: 0.02, z: 5 } }),
        }),
      "ERR_INVALID_GEOMETRY",
    );
    // Degenerate collinear room boundary on UPDATE_ROOM
    expectCmdError(
      () =>
        applyOperation(base, {
          type: "UPDATE_ROOM",
          roomId: "room-study",
          patch: { boundary: [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 4, z: 0 }] },
        }),
      "ERR_INVALID_GEOMETRY",
    );
  });
});
