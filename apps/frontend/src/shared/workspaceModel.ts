import { buildWallSegments } from "@hometwin/geometry-core";
import {
  MeasurementSourceTypeSchema,
  ModelSnapshotSchema,
  ProjectExportEnvelopeSchema,
  SCHEMA_VERSION,
  SceneObjectSchema,
  WallSchema,
  type MeasurementMetadata,
  type MeasurementSourceType,
  type ModelSnapshot,
  type Opening,
  type Project,
  type ProjectExportEnvelope,
  type Scenario,
  type SceneObject,
  type UnitSystem,
  type Wall,
} from "@hometwin/shared-schemas";
import type { PlanFloorModel } from "../features/editor-2d/planEditorModel";

export const DEFAULT_CEILING_HEIGHT_METERS = 2.7;
export const DEFAULT_EXTERIOR_WALL_THICKNESS_METERS = 0.2;

/**
 * Full loaded workspace combining `Project` metadata with its `Scenario[]`
 * (matching `ProjectExportEnvelope` and `/api/projects/import`).
 * `Project` alone does not contain `ModelSnapshot` in the canonical schema.
 */
export interface ProjectWorkspace {
  project: Project;
  scenarios: Scenario[];
}

export type WorkspaceEntityKind = "wall" | "room" | "object" | "opening";

export interface EntityRef {
  kind: WorkspaceEntityKind;
  id: string;
}

export interface ProvenanceUpdateOptions {
  verifiedByUser?: boolean;
  sourceReference?: string;
  notes?: string;
  nowIso?: string;
}

export interface SampleWallOptions {
  thickness?: number;
  isExterior?: boolean;
  nowIso?: string;
}

const getTimestamp = (nowIso?: string): string => nowIso ?? new Date().toISOString();

function getActiveScenarioIndex(workspace: ProjectWorkspace): number {
  const index = workspace.scenarios.findIndex((s) => s.id === workspace.project.activeScenarioId);
  if (index === -1) {
    throw new Error(`Active scenario "${workspace.project.activeScenarioId}" not found in workspace`);
  }
  return index;
}

export function getActiveScenario(workspace: ProjectWorkspace): Scenario {
  const scenario = workspace.scenarios[getActiveScenarioIndex(workspace)];
  if (!scenario) {
    throw new Error(`Active scenario "${workspace.project.activeScenarioId}" not found in workspace`);
  }
  return scenario;
}

function withUpdatedSnapshot(
  workspace: ProjectWorkspace,
  nextSnapshot: ModelSnapshot,
  nowIso?: string,
): ProjectWorkspace {
  const validatedSnapshot = ModelSnapshotSchema.parse(nextSnapshot);
  const scenarioIndex = getActiveScenarioIndex(workspace);
  const updatedAt = getTimestamp(nowIso);
  const nextScenarios = workspace.scenarios.map((s, i) =>
    i === scenarioIndex ? { ...s, snapshot: validatedSnapshot, updatedAt } : s,
  );
  return { project: { ...workspace.project, updatedAt }, scenarios: nextScenarios };
}

export function toProjectExportEnvelope(
  workspace: ProjectWorkspace,
  exportedAt?: string,
): ProjectExportEnvelope {
  return ProjectExportEnvelopeSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    exportedAt: getTimestamp(exportedAt),
    project: workspace.project,
    scenarios: workspace.scenarios,
  });
}

export function extractPlanFloor(workspace: ProjectWorkspace, floorId?: string): PlanFloorModel {
  const { snapshot } = getActiveScenario(workspace);
  const floor =
    floorId === undefined
      ? snapshot.floors[0]
      : snapshot.floors.find((candidate) => candidate.id === floorId);

  if (!floor) {
    throw new Error(
      floorId === undefined
        ? "Active scenario has no floors"
        : `Floor "${floorId}" not found in active scenario`,
    );
  }
  return {
    floor,
    rooms: snapshot.rooms.filter((room) => room.floorId === floor.id),
    walls: snapshot.walls.filter((wall) => wall.floorId === floor.id),
    objects: snapshot.objects.filter((obj) => obj.floorId === floor.id),
  };
}

function assertEntitiesOnFloor<T extends { id: string; floorId: string }>(
  entities: readonly T[],
  floorId: string,
  label: string,
): void {
  for (const entity of entities) {
    if (entity.floorId !== floorId) {
      throw new Error(`${label} "${entity.id}" belongs to floor "${entity.floorId}", expected "${floorId}"`);
    }
  }
}

export function replacePlanFloor(
  workspace: ProjectWorkspace,
  nextFloorModel: PlanFloorModel,
  nowIso?: string,
): ProjectWorkspace {
  const { snapshot } = getActiveScenario(workspace);
  const targetFloorId = nextFloorModel.floor.id;
  if (!snapshot.floors.some((floor) => floor.id === targetFloorId)) {
    throw new Error(`Floor "${targetFloorId}" not found in active scenario`);
  }
  assertEntitiesOnFloor(nextFloorModel.rooms, targetFloorId, "Room");
  assertEntitiesOnFloor(nextFloorModel.walls, targetFloorId, "Wall");
  assertEntitiesOnFloor(nextFloorModel.objects, targetFloorId, "Object");

  return withUpdatedSnapshot(
    workspace,
    {
      floors: snapshot.floors.map((f) => (f.id === targetFloorId ? nextFloorModel.floor : f)),
      rooms: [...snapshot.rooms.filter((r) => r.floorId !== targetFloorId), ...nextFloorModel.rooms],
      walls: [...snapshot.walls.filter((w) => w.floorId !== targetFloorId), ...nextFloorModel.walls],
      objects: [...snapshot.objects.filter((o) => o.floorId !== targetFloorId), ...nextFloorModel.objects],
      floorPlans: snapshot.floorPlans,
    },
    nowIso,
  );
}

export function addOpeningToWall(
  workspace: ProjectWorkspace,
  wallId: string,
  opening: Opening,
  nowIso?: string,
): ProjectWorkspace {
  const { snapshot } = getActiveScenario(workspace);
  const wallIndex = snapshot.walls.findIndex((wall) => wall.id === wallId);
  const targetWall = snapshot.walls[wallIndex];
  if (!targetWall) {
    throw new Error(`Wall "${wallId}" not found in active scenario`);
  }
  const candidateWall = WallSchema.parse({
    ...targetWall,
    openings: [...targetWall.openings, opening],
  });
  // Verify watertight 1D segmentation bounds via geometry-core as well.
  buildWallSegments(candidateWall);

  const nextWalls = snapshot.walls.map((wall, i) => (i === wallIndex ? candidateWall : wall));
  return withUpdatedSnapshot(workspace, { ...snapshot, walls: nextWalls }, nowIso);
}

export function addSceneObject(
  workspace: ProjectWorkspace,
  obj: SceneObject,
  nowIso?: string,
): ProjectWorkspace {
  const validatedObject = SceneObjectSchema.parse(obj);
  const { snapshot } = getActiveScenario(workspace);
  return withUpdatedSnapshot(
    workspace,
    { ...snapshot, objects: [...snapshot.objects, validatedObject] },
    nowIso,
  );
}

function patchMeasurement(
  current: MeasurementMetadata,
  sourceType: MeasurementSourceType,
  updatedAt: string,
  options?: ProvenanceUpdateOptions,
): MeasurementMetadata {
  return {
    ...current,
    sourceType,
    updatedAt,
    ...(options?.verifiedByUser !== undefined ? { verifiedByUser: options.verifiedByUser } : {}),
    ...(options?.sourceReference !== undefined ? { sourceReference: options.sourceReference } : {}),
    ...(options?.notes !== undefined ? { notes: options.notes } : {}),
  };
}

function mapEntityProvenance(
  snapshot: ModelSnapshot,
  entityRef: EntityRef,
  sourceType: MeasurementSourceType,
  updatedAt: string,
  options?: ProvenanceUpdateOptions,
): { snapshot: ModelSnapshot; found: boolean } {
  let found = false;
  const update = (current: MeasurementMetadata): MeasurementMetadata => {
    found = true;
    return patchMeasurement(current, sourceType, updatedAt, options);
  };

  if (entityRef.kind === "wall") {
    return {
      snapshot: { ...snapshot, walls: snapshot.walls.map((w) => (w.id === entityRef.id ? { ...w, measurement: update(w.measurement) } : w)) },
      found,
    };
  }
  if (entityRef.kind === "room") {
    return {
      snapshot: { ...snapshot, rooms: snapshot.rooms.map((r) => (r.id === entityRef.id ? { ...r, measurement: update(r.measurement) } : r)) },
      found,
    };
  }
  if (entityRef.kind === "object") {
    return {
      snapshot: { ...snapshot, objects: snapshot.objects.map((o) => (o.id === entityRef.id ? { ...o, measurement: update(o.measurement) } : o)) },
      found,
    };
  }
  const walls = snapshot.walls.map((w) =>
    w.openings.some((o) => o.id === entityRef.id)
      ? { ...w, openings: w.openings.map((o) => (o.id === entityRef.id ? { ...o, measurement: update(o.measurement) } : o)) }
      : w,
  );
  return { snapshot: { ...snapshot, walls }, found };
}

export function updateEntityProvenance(
  workspace: ProjectWorkspace,
  entityRef: EntityRef,
  sourceType: MeasurementSourceType,
  options?: ProvenanceUpdateOptions,
): ProjectWorkspace {
  const parsedSourceType = MeasurementSourceTypeSchema.parse(sourceType);
  const updatedAt = getTimestamp(options?.nowIso);
  const { snapshot } = getActiveScenario(workspace);
  const result = mapEntityProvenance(snapshot, entityRef, parsedSourceType, updatedAt, options);
  if (!result.found) {
    throw new Error(`${entityRef.kind} "${entityRef.id}" not found in active scenario`);
  }
  return withUpdatedSnapshot(workspace, result.snapshot, updatedAt);
}

export function createDefaultProjectDraft(
  name: string,
  unitSystem: UnitSystem = "metric",
  nowIso?: string,
): ProjectWorkspace {
  const timestamp = getTimestamp(nowIso);
  const projectId = crypto.randomUUID();
  const baseScenarioId = crypto.randomUUID();
  const floorId = crypto.randomUUID();

  const envelope = ProjectExportEnvelopeSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    exportedAt: timestamp,
    project: {
      id: projectId,
      name,
      displayUnitSystem: unitSystem,
      northAngleDegrees: 0,
      location: null,
      baseScenarioId,
      activeScenarioId: baseScenarioId,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    scenarios: [
      {
        id: baseScenarioId,
        projectId,
        name: "Base",
        baseScenarioId: null,
        status: "base",
        snapshot: {
          floors: [{ id: floorId, name: "Ground Floor", levelIndex: 0, elevation: 0, ceilingHeight: DEFAULT_CEILING_HEIGHT_METERS }],
          rooms: [],
          walls: [],
          objects: [],
          floorPlans: [],
        },
        operations: [],
        assumptions: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ],
  });
  return { project: envelope.project, scenarios: envelope.scenarios };
}

export function createFourWallSampleWalls(
  floorId: string,
  width: number,
  depth: number,
  height: number,
  options: SampleWallOptions = {},
): Wall[] {
  const thickness = options.thickness ?? DEFAULT_EXTERIOR_WALL_THICKNESS_METERS;
  const isExterior = options.isExterior ?? true;
  const updatedAt = getTimestamp(options.nowIso);
  const corners = [
    { start: { x: 0, z: 0 }, end: { x: width, z: 0 } },
    { start: { x: width, z: 0 }, end: { x: width, z: depth } },
    { start: { x: width, z: depth }, end: { x: 0, z: depth } },
    { start: { x: 0, z: depth }, end: { x: 0, z: 0 } },
  ];
  return corners.map((seg) =>
    WallSchema.parse({
      id: crypto.randomUUID(),
      floorId,
      startPoint: seg.start,
      endPoint: seg.end,
      thickness,
      height,
      isExterior,
      openings: [],
      measurement: { sourceType: "assumed", verifiedByUser: false, updatedAt },
    }),
  );
}
