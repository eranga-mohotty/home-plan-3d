import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ProjectExportEnvelopeSchema,
  ScenarioSchema,
  type ModelSnapshot,
  type Project,
  type ProjectExportEnvelope,
  type Scenario,
} from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it } from "vitest";
import { initDatabase, ScenarioRepository } from "../infrastructure/db/index.js";
import { buildServer } from "../server.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLES_DIR = resolve(__dirname, "../../../../samples");

interface ErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

function loadSample(fileName: string): ProjectExportEnvelope {
  const raw = readFileSync(join(SAMPLES_DIR, fileName), "utf8");
  return ProjectExportEnvelopeSchema.parse(JSON.parse(raw) as unknown);
}

function buildUpdatedSnapshot(baseSnapshot: ModelSnapshot): ModelSnapshot {
  const sampleSnapshot = loadSample("rect-room.hometwin.json").scenarios[0]?.snapshot;
  if (!sampleSnapshot) {
    throw new Error("Expected rect-room sample snapshot");
  }
  const floorId = baseSnapshot.floors[0]?.id;
  if (!floorId) {
    throw new Error("Expected base scenario to contain a ground floor");
  }
  const room = sampleSnapshot.rooms[0];
  const wall = sampleSnapshot.walls[0];
  const object = sampleSnapshot.objects[0];
  if (!room || !wall || !object) {
    throw new Error("Expected rect-room sample to include room, wall, and object");
  }

  return {
    floors: baseSnapshot.floors,
    rooms: [{ ...room, floorId }],
    walls: [{ ...wall, floorId }],
    objects: [{ ...object, floorId, parentAreaId: room.id }],
    floorPlans: [],
  };
}

describe("Scenario REST API & SQLite persistence", () => {
  const servers: Array<ReturnType<typeof buildServer>> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop();
      if (server) {
        await server.close();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createTempDbPath(...subpaths: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), "hometwin-p15c-"));
    tempDirs.push(dir);
    return join(dir, ...subpaths);
  }

  async function createProject(
    server: ReturnType<typeof buildServer>,
    name: string,
    createdAt?: string,
  ): Promise<Project> {
    const res = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: createdAt ? { name, createdAt, updatedAt: createdAt } : { name },
    });
    expect(res.statusCode).toBe(201);
    return res.json<Project>();
  }

  it("lists scenarios ordered by created_at ASC and fetches a scenario by id", async () => {
    const conn = initDatabase(":memory:");
    const server = buildServer({ db: conn.db });
    servers.push(server);

    try {
      const project = await createProject(server, "Ordered Study", "2026-12-10T00:00:00.000Z");
      const baseRes = await server.inject({
        method: "GET",
        url: `/api/projects/${project.id}/scenarios/${project.baseScenarioId}`,
      });
      expect(baseRes.statusCode).toBe(200);
      const base = ScenarioSchema.parse(baseRes.json<unknown>());
      expect(base.projectId).toBe(project.id);
      expect(base.status).toBe("base");

      const scenarioRepo = new ScenarioRepository(conn.db);
      const earlier: Scenario = {
        ...base,
        id: "scen-earlier",
        name: "Earlier Draft",
        baseScenarioId: base.id,
        status: "draft",
        createdAt: "2026-12-09T00:00:00.000Z",
        updatedAt: "2026-12-09T00:00:00.000Z",
      };
      const later: Scenario = {
        ...base,
        id: "scen-later",
        name: "Later Draft",
        baseScenarioId: base.id,
        status: "draft",
        createdAt: "2026-12-11T00:00:00.000Z",
        updatedAt: "2026-12-11T00:00:00.000Z",
      };
      await scenarioRepo.create(later);
      await scenarioRepo.create(earlier);

      const listRes = await server.inject({
        method: "GET",
        url: `/api/projects/${project.id}/scenarios`,
      });
      expect(listRes.statusCode).toBe(200);
      const listed = listRes.json<Scenario[]>().map((item) => ScenarioSchema.parse(item));
      expect(listed.map((item) => item.id)).toEqual([earlier.id, base.id, later.id]);
    } finally {
      await server.close();
      servers.pop();
      await conn.close();
    }
  });

  it("patches name, assumptions, and snapshot and persists across DB/server reloads", async () => {
    const dbPath = createTempDbPath("data", "hometwin.sqlite");
    const server1 = buildServer({ dbPath });
    const project = await createProject(server1, "Autosave Home", "2026-12-01T00:00:00.000Z");

    const baseRes = await server1.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios/${project.baseScenarioId}`,
    });
    expect(baseRes.statusCode).toBe(200);
    const base = ScenarioSchema.parse(baseRes.json<unknown>());
    const nextSnapshot = buildUpdatedSnapshot(base.snapshot);

    const patchRes = await server1.inject({
      method: "PATCH",
      url: `/api/projects/${project.id}/scenarios/${base.id}`,
      payload: {
        name: "Measured Base",
        assumptions: ["Exterior walls are 0.2m thick"],
        snapshot: nextSnapshot,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = ScenarioSchema.parse(patchRes.json<unknown>());
    expect(patched.id).toBe(base.id);
    expect(patched.projectId).toBe(project.id);
    expect(patched.status).toBe(base.status);
    expect(patched.createdAt).toBe(base.createdAt);
    expect(patched.name).toBe("Measured Base");
    expect(patched.assumptions).toEqual(["Exterior walls are 0.2m thick"]);
    expect(patched.snapshot).toEqual(nextSnapshot);
    expect(Date.parse(patched.updatedAt)).toBeGreaterThan(Date.parse(base.updatedAt));

    const partialRes = await server1.inject({
      method: "PATCH",
      url: `/api/projects/${project.id}/scenarios/${base.id}`,
      payload: { name: "Measured Base v2" },
    });
    expect(partialRes.statusCode).toBe(200);
    const partial = ScenarioSchema.parse(partialRes.json<unknown>());
    expect(partial.name).toBe("Measured Base v2");
    expect(partial.assumptions).toEqual(["Exterior walls are 0.2m thick"]);
    expect(partial.snapshot).toEqual(nextSnapshot);
    await server1.close();

    const server2 = buildServer({ dbPath });
    servers.push(server2);
    const reloadGet = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios/${base.id}`,
    });
    expect(reloadGet.statusCode).toBe(200);
    expect(ScenarioSchema.parse(reloadGet.json<unknown>())).toEqual(partial);

    const reloadList = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios`,
    });
    expect(reloadList.statusCode).toBe(200);
    expect(reloadList.json<Scenario[]>()).toEqual([partial]);
  });

  it("rejects invalid snapshots, unknown keys, and immutable fields with 400", async () => {
    const server = buildServer();
    servers.push(server);
    const project = await createProject(server, "Validation Home");
    const baseRes = await server.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios/${project.baseScenarioId}`,
    });
    const base = ScenarioSchema.parse(baseRes.json<unknown>());
    const validSnapshot = buildUpdatedSnapshot(base.snapshot);
    const firstWall = validSnapshot.walls[0];
    if (!firstWall) {
      throw new Error("Expected at least one wall in valid snapshot");
    }

    const invalidPayloads: unknown[] = [
      { unexpected: true },
      { id: "other-id" },
      { projectId: "other-project" },
      { status: "approved" },
      { baseScenarioId: "other-base" },
      { operations: [] },
      { name: "   " },
      { assumptions: [42] },
      {
        snapshot: {
          ...validSnapshot,
          walls: [{ ...firstWall, floorId: "missing-floor" }],
        },
      },
      {
        snapshot: {
          ...validSnapshot,
          walls: [firstWall, firstWall],
        },
      },
      null,
    ];

    for (const payload of invalidPayloads) {
      const res = await server.inject({
        method: "PATCH",
        url: `/api/projects/${project.id}/scenarios/${base.id}`,
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");
    }

    const malformedJson = await server.inject({
      method: "PATCH",
      url: `/api/projects/${project.id}/scenarios/${base.id}`,
      headers: { "content-type": "application/json" },
      payload: "{bad json",
    });
    expect(malformedJson.statusCode).toBe(400);
    expect(malformedJson.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");

    const blankParam = await server.inject({
      method: "GET",
      url: "/api/projects/%20/scenarios",
    });
    expect(blankParam.statusCode).toBe(400);
    expect(blankParam.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");

    const unchanged = await server.inject({
      method: "GET",
      url: `/api/projects/${project.id}/scenarios/${base.id}`,
    });
    expect(unchanged.json<Scenario>()).toEqual(base);
  });

  it("returns 404 for missing projects, missing scenarios, and cross-project mismatches", async () => {
    const server = buildServer();
    servers.push(server);
    const projectA = await createProject(server, "Project A");
    const projectB = await createProject(server, "Project B");

    const cases = [
      { method: "GET" as const, url: "/api/projects/missing-project/scenarios" },
      {
        method: "GET" as const,
        url: `/api/projects/missing-project/scenarios/${projectA.baseScenarioId}`,
      },
      {
        method: "GET" as const,
        url: `/api/projects/${projectA.id}/scenarios/missing-scenario`,
      },
      {
        method: "GET" as const,
        url: `/api/projects/${projectA.id}/scenarios/${projectB.baseScenarioId}`,
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/missing-project/scenarios/${projectA.baseScenarioId}`,
        payload: { name: "Ghost" },
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/${projectA.id}/scenarios/missing-scenario`,
        payload: { name: "Ghost" },
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/${projectA.id}/scenarios/${projectB.baseScenarioId}`,
        payload: { name: "Cross-project" },
      },
    ];

    for (const testCase of cases) {
      const res = await server.inject(testCase);
      expect(res.statusCode).toBe(404);
      expect(res.json<ErrorResponse>().error.code).toBe("ERR_NOT_FOUND");
    }
  });
});
