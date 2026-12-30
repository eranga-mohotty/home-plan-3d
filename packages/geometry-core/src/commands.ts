import {
  AngleDegSchema,
  Point3DSchema,
  RoomAreaPatchSchema,
  RoomAreaSchema,
  SceneObjectPatchSchema,
  SceneObjectSchema,
  WallPatchSchema,
  WallSchema,
  type ModelSnapshot,
  type RoomArea,
  type ScenarioDiff,
  type ScenarioModifiedEntity,
  type ScenarioOperation,
  type Wall,
} from "@hometwin/shared-schemas";
import { GeometryError, type GeometryErrorCode } from "./polygon.js";
import { buildWallSegments } from "./wall-segments.js";

export type CommandErrorCode = GeometryErrorCode | "ERR_NOT_FOUND";

const WALL_GEOM_FIELDS = new Set(["endPoint", "startPoint", "thickness", "height"]);
const OPENING_GEOM_FIELDS = new Set(["wallId", "offsetAlongWall", "width", "height", "sillHeight"]);

type SafeParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: readonly { path: (string | number)[]; message: string }[] } };

interface SchemaLike<T> {
  safeParse(value: unknown): SafeParseResult<T>;
}

function cmdErr(code: CommandErrorCode, message: string, field?: string): GeometryError {
  // GeometryErrorCode in polygon.ts does not yet include "ERR_NOT_FOUND".
  return new GeometryError(code as GeometryErrorCode, message, field);
}

function assertNever(value: never): never {
  throw cmdErr("ERR_VALIDATION", `Unsupported scenario operation: ${JSON.stringify(value)}`, "type");
}

function issueField(path: readonly (string | number)[]): string | undefined {
  return path.length > 0 ? path.join(".") : undefined;
}

function parseOrThrow<T>(
  schema: SchemaLike<T>,
  value: unknown,
  fallback: string,
  mapCode?: (path: readonly (string | number)[]) => CommandErrorCode,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const code = issue && mapCode ? mapCode(issue.path) : "ERR_VALIDATION";
    throw cmdErr(code, issue?.message ?? fallback, issue ? issueField(issue.path) : undefined);
  }
  return parsed.data;
}

function wallIssueCode(path: readonly (string | number)[]): CommandErrorCode {
  const head = path[0];
  if (typeof head === "string" && WALL_GEOM_FIELDS.has(head)) return "ERR_INVALID_GEOMETRY";
  if (head === "openings" && typeof path[2] === "string" && OPENING_GEOM_FIELDS.has(path[2])) {
    return "ERR_INVALID_GEOMETRY";
  }
  return "ERR_VALIDATION";
}

function validateWall(wall: Wall): void {
  buildWallSegments(wall);
  parseOrThrow(WallSchema, wall, "Invalid wall", wallIssueCode);
}

function validateRoom(room: RoomArea): void {
  parseOrThrow(RoomAreaSchema, room, "Invalid room area", (path) =>
    path[0] === "boundary" ? "ERR_INVALID_GEOMETRY" : "ERR_VALIDATION",
  );
}

function findIndex<T extends { id: string }>(items: readonly T[], id: string, label: string, field: string): number {
  const index = items.findIndex((item) => item.id === id);
  if (index === -1) throw cmdErr("ERR_NOT_FOUND", `${label} "${id}" not found`, field);
  return index;
}

function findEntry<T extends { id: string }>(
  items: readonly T[],
  id: string,
  label: string,
  field: string,
): { index: number; item: T } {
  const index = findIndex(items, id, label, field);
  const item = items[index];
  if (!item) throw cmdErr("ERR_NOT_FOUND", `${label} "${id}" not found`, field);
  return { index, item };
}

function assertUniqueId<T extends { id: string }>(items: readonly T[], id: string, label: string, field: string): void {
  if (items.some((item) => item.id === id)) throw cmdErr("ERR_VALIDATION", `Duplicate ${label} id "${id}"`, field);
}

function assertUniqueOpenings(walls: readonly Wall[], candidate: Wall): void {
  const seen = new Set<string>();
  for (const wall of walls) {
    if (wall.id === candidate.id) continue;
    for (const opening of wall.openings) seen.add(opening.id);
  }
  for (const opening of candidate.openings) {
    if (seen.has(opening.id)) throw cmdErr("ERR_VALIDATION", `Duplicate opening id "${opening.id}"`, "openings");
    seen.add(opening.id);
  }
}

function applyPatch<T extends object>(entity: T, patch: Partial<T>): T {
  const next = structuredClone(entity) as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) Reflect.deleteProperty(next, key);
    else next[key] = structuredClone(value);
  }
  return next as T;
}

function invertPatch<T extends object>(before: T, patch: Partial<T>): Partial<T> {
  const record = before as Record<string, unknown>;
  const inverse: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    inverse[key] = Object.hasOwn(record, key) ? structuredClone(record[key]) : undefined;
  }
  return inverse as Partial<T>;
}

function replaceAt<T>(items: readonly T[], index: number, value: T): T[] {
  return [...items.slice(0, index), value, ...items.slice(index + 1)];
}

function removeAt<T>(items: readonly T[], index: number): T[] {
  return [...items.slice(0, index), ...items.slice(index + 1)];
}

function applyWallOp(
  next: ModelSnapshot,
  op: Extract<ScenarioOperation, { type: "ADD_WALL" | "UPDATE_WALL" | "DELETE_WALL" }>,
): ModelSnapshot {
  if (op.type === "ADD_WALL") {
    assertUniqueId(next.walls, op.wall.id, "wall", "wall.id");
    assertUniqueOpenings(next.walls, op.wall);
    validateWall(op.wall);
    return { ...next, walls: [...next.walls, structuredClone(op.wall)] };
  }
  if (op.type === "DELETE_WALL") {
    return { ...next, walls: removeAt(next.walls, findIndex(next.walls, op.wallId, "Wall", "wallId")) };
  }
  const patch = parseOrThrow(WallPatchSchema, op.patch, "Invalid wall patch");
  const { index, item } = findEntry(next.walls, op.wallId, "Wall", "wallId");
  const updated = applyPatch(item, patch);
  if (patch.openings !== undefined) assertUniqueOpenings(next.walls, updated);
  validateWall(updated);
  return { ...next, walls: replaceAt(next.walls, index, updated) };
}

function applyRoomOp(
  next: ModelSnapshot,
  op: Extract<ScenarioOperation, { type: "ADD_ROOM" | "UPDATE_ROOM" | "DELETE_ROOM" }>,
): ModelSnapshot {
  if (op.type === "ADD_ROOM") {
    assertUniqueId(next.rooms, op.room.id, "room", "room.id");
    validateRoom(op.room);
    return { ...next, rooms: [...next.rooms, structuredClone(op.room)] };
  }
  if (op.type === "DELETE_ROOM") {
    // Keep object.parentAreaId intact so ADD_ROOM remains an exact inverse.
    return { ...next, rooms: removeAt(next.rooms, findIndex(next.rooms, op.roomId, "Room", "roomId")) };
  }
  const patch = parseOrThrow(RoomAreaPatchSchema, op.patch, "Invalid room patch");
  const { index, item } = findEntry(next.rooms, op.roomId, "Room", "roomId");
  const updated = applyPatch(item, patch);
  validateRoom(updated);
  return { ...next, rooms: replaceAt(next.rooms, index, updated) };
}

function applyObjectOp(
  next: ModelSnapshot,
  op: Extract<
    ScenarioOperation,
    { type: "ADD_OBJECT" | "UPDATE_OBJECT" | "MOVE_OBJECT" | "ROTATE_OBJECT" | "DELETE_OBJECT" }
  >,
): ModelSnapshot {
  switch (op.type) {
    case "ADD_OBJECT":
      assertUniqueId(next.objects, op.object.id, "object", "object.id");
      parseOrThrow(SceneObjectSchema, op.object, "Invalid scene object");
      return { ...next, objects: [...next.objects, structuredClone(op.object)] };
    case "UPDATE_OBJECT": {
      const patch = parseOrThrow(SceneObjectPatchSchema, op.patch, "Invalid object patch");
      const { index, item } = findEntry(next.objects, op.objectId, "Object", "objectId");
      const updated = applyPatch(item, patch);
      parseOrThrow(SceneObjectSchema, updated, "Invalid scene object");
      return { ...next, objects: replaceAt(next.objects, index, updated) };
    }
    case "MOVE_OBJECT": {
      const position = parseOrThrow(Point3DSchema, op.position, "Invalid position");
      const { index, item } = findEntry(next.objects, op.objectId, "Object", "objectId");
      return { ...next, objects: replaceAt(next.objects, index, { ...item, position: structuredClone(position) }) };
    }
    case "ROTATE_OBJECT": {
      const rotationDeg = parseOrThrow(AngleDegSchema, op.rotationDeg, "Invalid rotationDeg");
      const { index, item } = findEntry(next.objects, op.objectId, "Object", "objectId");
      return { ...next, objects: replaceAt(next.objects, index, { ...item, rotationDeg }) };
    }
    case "DELETE_OBJECT":
      return { ...next, objects: removeAt(next.objects, findIndex(next.objects, op.objectId, "Object", "objectId")) };
  }
}

export function applyOperation(snapshot: ModelSnapshot, op: ScenarioOperation): ModelSnapshot {
  const next = structuredClone(snapshot);
  switch (op.type) {
    case "ADD_WALL":
    case "UPDATE_WALL":
    case "DELETE_WALL":
      return applyWallOp(next, op);
    case "ADD_ROOM":
    case "UPDATE_ROOM":
    case "DELETE_ROOM":
      return applyRoomOp(next, op);
    case "ADD_OBJECT":
    case "UPDATE_OBJECT":
    case "MOVE_OBJECT":
    case "ROTATE_OBJECT":
    case "DELETE_OBJECT":
      return applyObjectOp(next, op);
    default:
      return assertNever(op);
  }
}

export function invertOperation(snapshotBefore: ModelSnapshot, op: ScenarioOperation): ScenarioOperation {
  switch (op.type) {
    case "ADD_WALL":
      assertUniqueId(snapshotBefore.walls, op.wall.id, "wall", "wall.id");
      return { type: "DELETE_WALL", wallId: op.wall.id };
    case "UPDATE_WALL": {
      const patch = parseOrThrow(WallPatchSchema, op.patch, "Invalid wall patch");
      const { item } = findEntry(snapshotBefore.walls, op.wallId, "Wall", "wallId");
      return { type: "UPDATE_WALL", wallId: op.wallId, patch: invertPatch(item, patch) };
    }
    case "DELETE_WALL":
      return { type: "ADD_WALL", wall: structuredClone(findEntry(snapshotBefore.walls, op.wallId, "Wall", "wallId").item) };
    case "ADD_ROOM":
      assertUniqueId(snapshotBefore.rooms, op.room.id, "room", "room.id");
      return { type: "DELETE_ROOM", roomId: op.room.id };
    case "UPDATE_ROOM": {
      const patch = parseOrThrow(RoomAreaPatchSchema, op.patch, "Invalid room patch");
      const { item } = findEntry(snapshotBefore.rooms, op.roomId, "Room", "roomId");
      return { type: "UPDATE_ROOM", roomId: op.roomId, patch: invertPatch(item, patch) };
    }
    case "DELETE_ROOM":
      return { type: "ADD_ROOM", room: structuredClone(findEntry(snapshotBefore.rooms, op.roomId, "Room", "roomId").item) };
    case "ADD_OBJECT":
      assertUniqueId(snapshotBefore.objects, op.object.id, "object", "object.id");
      return { type: "DELETE_OBJECT", objectId: op.object.id };
    case "UPDATE_OBJECT": {
      const patch = parseOrThrow(SceneObjectPatchSchema, op.patch, "Invalid object patch");
      const { item } = findEntry(snapshotBefore.objects, op.objectId, "Object", "objectId");
      return { type: "UPDATE_OBJECT", objectId: op.objectId, patch: invertPatch(item, patch) };
    }
    case "MOVE_OBJECT":
      return { type: "MOVE_OBJECT", objectId: op.objectId, position: structuredClone(findEntry(snapshotBefore.objects, op.objectId, "Object", "objectId").item.position) };
    case "ROTATE_OBJECT":
      return { type: "ROTATE_OBJECT", objectId: op.objectId, rotationDeg: findEntry(snapshotBefore.objects, op.objectId, "Object", "objectId").item.rotationDeg };
    case "DELETE_OBJECT":
      return { type: "ADD_OBJECT", object: structuredClone(findEntry(snapshotBefore.objects, op.objectId, "Object", "objectId").item) };
    default:
      return assertNever(op);
  }
}

export function applyOperations(snapshot: ModelSnapshot, ops: readonly ScenarioOperation[]): ModelSnapshot {
  let current = structuredClone(snapshot);
  for (const op of ops) current = applyOperation(current, op);
  return current;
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

function collectModified<T extends { id: string }>(
  baseItems: readonly T[],
  proposedItems: readonly T[],
  getName: (item: T) => string,
): ScenarioModifiedEntity[] {
  const baseById = new Map(baseItems.map((item) => [item.id, item]));
  const modified: ScenarioModifiedEntity[] = [];
  for (const proposed of proposedItems) {
    const base = baseById.get(proposed.id);
    if (!base) continue;
    const recBase = base as Record<string, unknown>;
    const recProp = proposed as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(recBase), ...Object.keys(recProp)])].sort();
    const changedFields = keys.filter((key) => !deepEqual(recBase[key], recProp[key]));
    if (changedFields.length > 0) modified.push({ id: proposed.id, name: getName(proposed), changedFields });
  }
  return modified;
}

export function computeSnapshotDiff(base: ModelSnapshot, proposed: ModelSnapshot): ScenarioDiff {
  const baseObjectIds = new Set(base.objects.map((obj) => obj.id));
  const proposedObjectIds = new Set(proposed.objects.map((obj) => obj.id));
  return {
    added: proposed.objects.filter((obj) => !baseObjectIds.has(obj.id)).map((obj) => structuredClone(obj)),
    removed: base.objects.filter((obj) => !proposedObjectIds.has(obj.id)).map((obj) => structuredClone(obj)),
    modified: [
      ...collectModified(base.objects, proposed.objects, (obj) => obj.name),
      ...collectModified(base.rooms, proposed.rooms, (room) => room.name),
      ...collectModified(base.walls, proposed.walls, (wall) => wall.id),
    ],
  };
}
