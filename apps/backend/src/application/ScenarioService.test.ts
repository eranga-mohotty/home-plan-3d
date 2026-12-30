import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ApprovalResultSchema,
  ProjectExportEnvelopeSchema,
  ScenarioDiffSchema,
  type ModelSnapshot,
  type Project,
  type ProjectExportEnvelope,
  type SceneObject,
  type Scenario,
} from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ProjectRepository,
  ScenarioRepository,
  initDatabase,
  type DatabaseConnection,
} from "../infrastructure/db/index.js";
import { ScenarioService, ScenarioServiceError } from "./ScenarioService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLES_DIR = resolve(__dirname, "../../../../samples");
const BASE_TIME = "2026-12-01T00:00:00.000Z";

function loadSample(fileName: string): ProjectExportEnvelope {
  const raw = readFileSync(join(SAMPLES_DIR, fileName), "utf8");
  return ProjectExportEnvelopeSchema.parse(JSON.parse(raw) as unknown);
}

function makeProposedObject(baseSnapshot: ModelSnapshot, id: string, name: string, x = 2.0): SceneObject {
  const floorId = baseSnapshot.floors[0]?.id;
  const roomId = baseSnapshot.rooms[0]?.id ?? null;
  if (!floorId) throw new Error("Expected at least one floor");
  return {
    id,
    floorId,
    parentAreaId: roomId,
    name,
    category: "furniture",
    geometryType: "box",
    position: { x, y: 0, z: 1.5 },
    rotationDeg: 0,
    dimensions: { width: 1.2, height: 0.75, depth: 0.6 },
    castsShadow: true,
    status: "proposed",
    measurement: {
      sourceType: "assumed",
      verifiedByUser: false,
      updatedAt: BASE_TIME,
    },
  };
}

async function seedProjectFromSample(
  conn: DatabaseConnection,
  projectId: string,
  fileName = "rect-room.hometwin.json",
): Promise<{ project: Project; base: Scenario }> {
  const sample = loadSample(fileName);
  const baseSample = sample.scenarios.find((s) => s.id === sample.project.baseScenarioId);
  if (!baseSample) throw new Error("Missing base scenario in sample");

  const baseId = `${projectId}-base`;
  const project: Project = {
    ...sample.project,
    id: projectId,
    baseScenarioId: baseId,
    activeScenarioId: baseId,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
  const base: Scenario = {
    ...baseSample,
    id: baseId,
    projectId,
    baseScenarioId: null,
    status: "base",
    operations: [],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };

  await new ProjectRepository(conn.db).create(project);
  await new ScenarioRepository(conn.db).create(base);
  return { project, base };
}

async function expectServiceError(
  promise: Promise<unknown>,
  code: string,
  statusCode: number,
): Promise<ScenarioServiceError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ScenarioServiceError);
    const svcErr = error as ScenarioServiceError;
    expect(svcErr.code).toBe(code);
    expect(svcErr.statusCode).toBe(statusCode);
    return svcErr;
  }
  throw new Error(`Expected ScenarioServiceError(${code}, ${statusCode})`);
}

describe("ScenarioService", () => {
  const connections: DatabaseConnection[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (connections.length > 0) {
      const conn = connections.pop();
      if (conn) await conn.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  function createMemoryDb(): DatabaseConnection {
    const conn = initDatabase(":memory:");
    connections.push(conn);
    return conn;
  }

  function createFileDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), "hometwin-p32-svc-"));
    tempDirs.push(dir);
    return join(dir, "hometwin.sqlite");
  }

  it("branches drafts without modifying base or switching activeScenarioId", async () => {
    const conn = createMemoryDb();
    const { project, base } = await seedProjectFromSample(conn, "proj-branch");
    const service = new ScenarioService(conn.db);

    const draft = await service.createDraft({
      projectId: project.id,
      name: "Reading Nook",
      description: "Adds an armchair",
      assumptions: ["Chair clearance assumed at 0.6m"],
    });

    expect(draft.status).toBe("draft");
    expect(draft.baseScenarioId).toBe(base.id);
    expect(draft.operations).toEqual([]);
    expect(draft.assumptions).toEqual(["Chair clearance assumed at 0.6m"]);
    expect(draft.description).toBe("Adds an armchair");
    expect(draft.snapshot).toEqual(base.snapshot);

    const addedObj = makeProposedObject(base.snapshot, "obj-armchair", "Armchair");
    const afterAdd = await service.applyOperation(project.id, draft.id, {
      type: "ADD_OBJECT",
      object: addedObj,
    });
    expect(afterAdd.operations).toHaveLength(1);
    expect(afterAdd.snapshot.objects.some((o) => o.id === addedObj.id)).toBe(true);

    const storedBase = await service.getScenario(project.id, base.id);
    expect(storedBase).toEqual(base);
    const storedProject = await new ProjectRepository(conn.db).findById(project.id);
    expect(storedProject?.activeScenarioId).toBe(base.id);

    const nestedDraft = await service.createDraft({
      projectId: project.id,
      name: "Nested Draft",
      baseScenarioId: draft.id,
    });
    expect(nestedDraft.baseScenarioId).toBe(draft.id);
    expect(nestedDraft.snapshot).toEqual(afterAdd.snapshot);
    expect(nestedDraft.operations).toEqual([]);
    expect(nestedDraft.assumptions).toEqual([]);
  });

  it("skips archived activeScenarioId when choosing default draft source", async () => {
    const conn = createMemoryDb();
    const { project, base } = await seedProjectFromSample(conn, "proj-fallback");
    const service = new ScenarioService(conn.db);
    const scenarioRepo = new ScenarioRepository(conn.db);
    const projectRepo = new ProjectRepository(conn.db);

    const archived: Scenario = {
      ...base,
      id: "scen-old-archived",
      name: "Archived",
      baseScenarioId: base.id,
      status: "archived",
      snapshot: { ...base.snapshot, objects: [] },
    };
    await scenarioRepo.create(archived);
    await projectRepo.update({ ...project, activeScenarioId: archived.id });

    const draft = await service.createDraft({ projectId: project.id, name: "Clean Draft" });
    expect(draft.baseScenarioId).toBe(base.id);
    expect(draft.snapshot).toEqual(base.snapshot);
  });

  it("rejects cross-project baseScenarioId and missing projects", async () => {
    const conn = createMemoryDb();
    await seedProjectFromSample(conn, "proj-a");
    const { base: baseB } = await seedProjectFromSample(conn, "proj-b");
    const service = new ScenarioService(conn.db);

    await expectServiceError(
      service.createDraft({ projectId: "missing", name: "Draft" }),
      "ERR_NOT_FOUND",
      404,
    );
    await expectServiceError(
      service.createDraft({ projectId: "proj-a", name: "Cross", baseScenarioId: baseB.id }),
      "ERR_NOT_FOUND",
      404,
    );
  });

  it("maps geometry and validation errors and rolls back failed batches", async () => {
    const conn = createMemoryDb();
    const { project, base } = await seedProjectFromSample(conn, "proj-ops");
    const service = new ScenarioService(conn.db);
    const draft = await service.createDraft({ projectId: project.id, name: "Batch Test" });
    const validObj = makeProposedObject(base.snapshot, "obj-temp", "Temp Bench");
    const existingWall = base.snapshot.walls[0];
    if (!existingWall) throw new Error("Expected wall in rect-room sample");

    await expectServiceError(
      service.applyOperationsBatch(project.id, draft.id, [
        { type: "ADD_OBJECT", object: validObj },
        { type: "UPDATE_WALL", wallId: existingWall.id, patch: { startPoint: { x: 0, z: 0 }, endPoint: { x: 0.01, z: 0 } } },
      ]),
      "ERR_INVALID_GEOMETRY",
      400,
    );

    const unchangedDraft = await service.getScenario(project.id, draft.id);
    expect(unchangedDraft.operations).toEqual([]);
    expect(unchangedDraft.snapshot).toEqual(base.snapshot);

    await expectServiceError(
      service.applyOperation(project.id, draft.id, { type: "DELETE_OBJECT", objectId: "missing-obj" }),
      "ERR_NOT_FOUND",
      404,
    );
    await expectServiceError(
      service.applyOperation(project.id, draft.id, {
        type: "ADD_OBJECT",
        object: { ...validObj, floorId: "missing-floor" },
      }),
      "ERR_VALIDATION",
      400,
    );
    await expectServiceError(
      service.applyOperation(project.id, draft.id, {
        type: "ADD_OBJECT",
        object: base.snapshot.objects[0] ?? validObj,
      }),
      "ERR_VALIDATION",
      400,
    );
  });

  it("computes diffs across added, removed, and modified entities", async () => {
    const conn = createMemoryDb();
    const { project, base } = await seedProjectFromSample(conn, "proj-diff");
    const service = new ScenarioService(conn.db);
    const existingObj = base.snapshot.objects[0];
    const existingRoom = base.snapshot.rooms[0];
    if (!existingObj || !existingRoom) throw new Error("Expected object and room");

    expect(await service.getDiff(project.id, base.id)).toEqual({ added: [], removed: [], modified: [] });

    const draft = await service.createDraft({ projectId: project.id, name: "Diff Draft" });
    const newObj = makeProposedObject(base.snapshot, "obj-side-table", "Side Table", 3.2);
    await service.applyOperationsBatch(project.id, draft.id, [
      { type: "ADD_OBJECT", object: newObj },
      { type: "DELETE_OBJECT", objectId: existingObj.id },
      { type: "UPDATE_ROOM", roomId: existingRoom.id, patch: { name: "Updated Study" } },
    ]);

    const diff = ScenarioDiffSchema.parse(await service.getDiff(project.id, draft.id));
    expect(diff.added.map((o) => o.id)).toEqual([newObj.id]);
    expect(diff.removed.map((o) => o.id)).toEqual([existingObj.id]);
    expect(diff.modified).toEqual([{ id: existingRoom.id, name: "Updated Study", changedFields: ["name"] }]);
  });

  it("approves drafts atomically, chains approvals, persists across fresh DB reloads, and guards readonly statuses", async () => {
    const dbPath = createFileDbPath();
    const conn1 = initDatabase(dbPath);
    const { project, base } = await seedProjectFromSample(conn1, "proj-approve");
    const service1 = new ScenarioService(conn1.db);

    const draft1 = await service1.createDraft({ projectId: project.id, name: "Option 1" });
    const lamp = makeProposedObject(base.snapshot, "obj-lamp", "Floor Lamp");
    await service1.applyOperation(project.id, draft1.id, { type: "ADD_OBJECT", object: lamp });

    const approval1 = ApprovalResultSchema.parse(await service1.approveDraft(project.id, draft1.id));
    expect(approval1.approvedScenarioId).toBe(draft1.id);
    expect(approval1.archivedScenarioId).toBe(base.id);
    expect(approval1.status).toBe("approved");

    // Original base diff remains empty even after archiving.
    expect(await service1.getDiff(project.id, base.id)).toEqual({ added: [], removed: [], modified: [] });

    const draft2 = await service1.createDraft({ projectId: project.id, name: "Option 2" });
    expect(draft2.baseScenarioId).toBe(draft1.id);
    await service1.applyOperation(project.id, draft2.id, {
      type: "MOVE_OBJECT",
      objectId: lamp.id,
      position: { x: 2.5, y: 0, z: 2.0 },
    });
    const draft2Diff = await service1.getDiff(project.id, draft2.id);
    expect(draft2Diff.added).toEqual([]);
    expect(draft2Diff.modified).toEqual([{ id: lamp.id, name: lamp.name, changedFields: ["position"] }]);

    const approval2 = await service1.approveDraft(project.id, draft2.id);
    expect(approval2.archivedScenarioId).toBe(draft1.id);
    await conn1.close();

    const conn2 = initDatabase(dbPath);
    connections.push(conn2);
    const service2 = new ScenarioService(conn2.db);
    const reloadedProject = await new ProjectRepository(conn2.db).findById(project.id);
    expect(reloadedProject?.activeScenarioId).toBe(draft2.id);
    expect((await service2.getScenario(project.id, base.id)).status).toBe("archived");
    expect((await service2.getScenario(project.id, draft1.id)).status).toBe("archived");
    const reloadedApproved = await service2.getScenario(project.id, draft2.id);
    expect(reloadedApproved.status).toBe("approved");
    expect(reloadedApproved.snapshot.objects.find((o) => o.id === lamp.id)?.position).toEqual({ x: 2.5, y: 0, z: 2.0 });

    for (const readonlyId of [draft1.id, draft2.id]) {
      await expectServiceError(
        service2.applyOperationsBatch(project.id, readonlyId, []),
        "ERR_SCENARIO_READONLY",
        409,
      );
      await expectServiceError(
        service2.patchScenario(project.id, readonlyId, { name: "Blocked" }),
        "ERR_SCENARIO_READONLY",
        409,
      );
      await expectServiceError(service2.approveDraft(project.id, readonlyId), "ERR_SCENARIO_READONLY", 409);
      await expectServiceError(service2.discardDraft(project.id, readonlyId), "ERR_SCENARIO_READONLY", 409);
    }
  });

  it("rolls back approveDraft if project update fails and returns 404 when no archivable prior exists", async () => {
    const conn = createMemoryDb();
    const { project, base } = await seedProjectFromSample(conn, "proj-atomic");
    const service = new ScenarioService(conn.db);
    const draft = await service.createDraft({ projectId: project.id, name: "Atomic Draft" });

    vi.spyOn(ProjectRepository.prototype, "update").mockRejectedValueOnce(new Error("Simulated DB failure"));
    await expect(service.approveDraft(project.id, draft.id)).rejects.toThrow("Simulated DB failure");

    expect((await service.getScenario(project.id, base.id)).status).toBe("base");
    expect((await service.getScenario(project.id, draft.id)).status).toBe("draft");
    expect((await new ProjectRepository(conn.db).findById(project.id))?.activeScenarioId).toBe(base.id);

    await new ScenarioRepository(conn.db).update({ ...base, status: "archived" });
    await expectServiceError(service.approveDraft(project.id, draft.id), "ERR_NOT_FOUND", 404);
  });

  it("discards drafts, keeps base intact, and resets activeScenarioId when pointing at discarded draft", async () => {
    const conn = createMemoryDb();
    const { project, base } = await seedProjectFromSample(conn, "proj-discard");
    const service = new ScenarioService(conn.db);

    const draft = await service.createDraft({ projectId: project.id, name: "Throwaway" });
    await service.applyOperation(project.id, draft.id, {
      type: "ADD_OBJECT",
      object: makeProposedObject(base.snapshot, "obj-tmp", "Tmp"),
    });
    await new ProjectRepository(conn.db).update({ ...project, activeScenarioId: draft.id });

    const discarded = await service.discardDraft(project.id, draft.id);
    expect(discarded).toEqual({
      discardedScenarioId: draft.id,
      status: "archived",
      activeScenarioId: base.id,
    });
    expect((await service.getScenario(project.id, draft.id)).status).toBe("archived");
    expect(await service.getScenario(project.id, base.id)).toEqual(base);
    expect((await new ProjectRepository(conn.db).findById(project.id))?.activeScenarioId).toBe(base.id);

    await expectServiceError(service.discardDraft(project.id, base.id), "ERR_SCENARIO_READONLY", 409);
  });
});
