import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ProjectExportEnvelopeSchema,
  type FloorPlanReference,
  type Project,
  type ProjectExportEnvelope,
  type Scenario,
} from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it } from "vitest";
import {
  AssetRepository,
  initDatabase,
  ProjectRepository,
  ScenarioRepository,
} from "../infrastructure/db/index.js";
import { buildServer } from "../server.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLES_DIR = resolve(__dirname, "../../../../samples");

function loadSample(fileName: string): ProjectExportEnvelope {
  const raw = readFileSync(join(SAMPLES_DIR, fileName), "utf8");
  return ProjectExportEnvelopeSchema.parse(JSON.parse(raw) as unknown);
}

function makePngBuffer(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLength = Buffer.alloc(4);
  ihdrLength.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from("IHDR", "ascii");
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  return Buffer.concat([sig, ihdrLength, ihdrType, ihdrData, ihdrCrc, iend]);
}

function stripProjectMeta(project: Project) {
  const {
    id: _id,
    baseScenarioId: _baseScenarioId,
    activeScenarioId: _activeScenarioId,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...domain
  } = project;
  return domain;
}

function stripScenarioMeta(scenario: Scenario) {
  const {
    id: _id,
    projectId: _projectId,
    baseScenarioId: _baseScenarioId,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...domain
  } = scenario;
  return domain;
}

interface ErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

interface ProjectSummaryResponse {
  id: string;
  name: string;
  description: string | null;
  unitSystem: "metric" | "imperial";
  updatedAt: string;
  createdAt: string;
}

interface ImportResponse {
  project: Project;
  scenarios: Scenario[];
}

describe("Project REST API & SQLite persistence", () => {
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
    const dir = mkdtempSync(join(tmpdir(), "hometwin-p13-"));
    tempDirs.push(dir);
    return join(dir, ...subpaths);
  }

  it("supports full CRUD lifecycle, strict validation, and 404/409 responses", async () => {
    const server = buildServer();
    servers.push(server);

    const initialList = await server.inject({
      method: "GET",
      url: "/api/projects",
    });
    expect(initialList.statusCode).toBe(200);
    expect(initialList.json()).toEqual([]);

    const createRes = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: {
        name: "My Study",
        description: "Initial study model",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<Project>();
    expect(created.name).toBe("My Study");
    expect(created.displayUnitSystem).toBe("metric");
    expect(created.northAngleDegrees).toBe(0);
    expect(created.location).toBeNull();
    expect(created.baseScenarioId).toBe(created.activeScenarioId);

    const createFullRes = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: {
        id: "proj-custom-1",
        name: "Imperial Remodel",
        displayUnitSystem: "imperial",
        northAngleDegrees: 45,
        location: {
          latitude: 37.7749,
          longitude: -122.4194,
          ianaTimezone: "America/Los_Angeles",
        },
        baseScenarioId: "scen-custom-base",
        activeScenarioId: "scen-custom-base",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    });
    expect(createFullRes.statusCode).toBe(201);
    expect(createFullRes.json<Project>().id).toBe("proj-custom-1");

    const duplicateRes = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: { id: "proj-custom-1", name: "Duplicate" },
    });
    expect(duplicateRes.statusCode).toBe(409);
    expect(duplicateRes.json<ErrorResponse>().error.code).toBe("ERR_CONFLICT");

    const listRes = await server.inject({
      method: "GET",
      url: "/api/projects",
    });
    expect(listRes.statusCode).toBe(200);
    const summaries = listRes.json<ProjectSummaryResponse[]>();
    expect(summaries).toHaveLength(2);
    expect(summaries[0]).toMatchObject({
      id: created.id,
      name: "My Study",
      description: "Initial study model",
      unitSystem: "metric",
    });
    expect(summaries[1]).toMatchObject({
      id: "proj-custom-1",
      name: "Imperial Remodel",
      description: null,
      unitSystem: "imperial",
    });

    const getRes = await server.inject({
      method: "GET",
      url: `/api/projects/${created.id}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json<Project>()).toEqual(created);

    const patchRes = await server.inject({
      method: "PATCH",
      url: `/api/projects/${created.id}`,
      payload: {
        name: "Updated Study",
        description: null,
        displayUnitSystem: "imperial",
        northAngleDegrees: 90,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const updated = patchRes.json<Project>();
    expect(updated.id).toBe(created.id);
    expect(updated.name).toBe("Updated Study");
    expect(updated.displayUnitSystem).toBe("imperial");
    expect(updated.northAngleDegrees).toBe(90);
    expect(updated.createdAt).toBe(created.createdAt);
    expect(Date.parse(updated.updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(created.updatedAt),
    );

    const patchedList = await server.inject({
      method: "GET",
      url: "/api/projects",
    });
    expect(patchedList.json<ProjectSummaryResponse[]>()[0]).toMatchObject({
      id: created.id,
      description: null,
      unitSystem: "imperial",
    });

    const deleteRes = await server.inject({
      method: "DELETE",
      url: `/api/projects/${created.id}`,
    });
    expect(deleteRes.statusCode).toBe(204);

    const missingGet = await server.inject({
      method: "GET",
      url: `/api/projects/${created.id}`,
    });
    expect(missingGet.statusCode).toBe(404);
    expect(missingGet.json<ErrorResponse>().error.code).toBe("ERR_NOT_FOUND");

    const missingPatch = await server.inject({
      method: "PATCH",
      url: `/api/projects/${created.id}`,
      payload: { name: "Ghost" },
    });
    expect(missingPatch.statusCode).toBe(404);

    const missingDelete = await server.inject({
      method: "DELETE",
      url: `/api/projects/${created.id}`,
    });
    expect(missingDelete.statusCode).toBe(404);

    const missingExport = await server.inject({
      method: "GET",
      url: `/api/projects/${created.id}/export`,
    });
    expect(missingExport.statusCode).toBe(404);
  });

  it("rejects invalid payloads, id overwrites, and broken scenario refs with 400", async () => {
    const server = buildServer();
    servers.push(server);

    const created = (
      await server.inject({
        method: "POST",
        url: "/api/projects",
        payload: { name: "Validation Test" },
      })
    ).json<Project>();

    const invalidCases = [
      { method: "POST" as const, url: "/api/projects", payload: { name: "   " } },
      {
        method: "POST" as const,
        url: "/api/projects",
        payload: { name: "Bad Unit", displayUnitSystem: "furlongs" },
      },
      {
        method: "POST" as const,
        url: "/api/projects",
        payload: { name: "Bad Key", unexpected: true },
      },
      {
        method: "POST" as const,
        url: "/api/projects",
        payload: {
          name: "Mismatch",
          baseScenarioId: "s-1",
          activeScenarioId: "s-2",
        },
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/${created.id}`,
        payload: { id: "new-id" },
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/${created.id}`,
        payload: { northAngleDegrees: 360 },
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/${created.id}`,
        payload: {
          location: {
            latitude: 10,
            longitude: 20,
            ianaTimezone: "Not/A_Timezone",
          },
        },
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/${created.id}`,
        payload: { activeScenarioId: "does-not-exist" },
      },
      {
        method: "PATCH" as const,
        url: `/api/projects/${created.id}`,
        payload: { baseScenarioId: "does-not-exist" },
      },
    ];

    for (const testCase of invalidCases) {
      const response = await server.inject(testCase);
      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");
    }

    const malformedJson = await server.inject({
      method: "POST",
      url: "/api/projects",
      headers: { "content-type": "application/json" },
      payload: "{bad json",
    });
    expect(malformedJson.statusCode).toBe(400);
    expect(malformedJson.json<ErrorResponse>().error.code).toBe(
      "ERR_VALIDATION",
    );
  });

  it("persists across fresh DB/server reloads, enables WAL & FK cascade, and respects external DB ownership", async () => {
    const dbPath = createTempDbPath("nested", "data", "hometwin.sqlite");

    const server1 = buildServer({ dbPath });
    const createRes = await server1.inject({
      method: "POST",
      url: "/api/projects",
      payload: {
        name: "Persisted Home",
        description: "Reload check",
        northAngleDegrees: 120,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<Project>();
    await server1.close();

    const server2 = buildServer({ dbPath });
    servers.push(server2);
    const reloadedRes = await server2.inject({
      method: "GET",
      url: `/api/projects/${created.id}`,
    });
    expect(reloadedRes.statusCode).toBe(200);
    expect(reloadedRes.json<Project>()).toEqual(created);

    const exportRes = await server2.inject({
      method: "GET",
      url: `/api/projects/${created.id}/export`,
    });
    expect(exportRes.statusCode).toBe(200);
    const exported = ProjectExportEnvelopeSchema.parse(
      exportRes.json<unknown>(),
    );
    expect(exported.scenarios).toHaveLength(1);
    expect(exported.scenarios[0]?.status).toBe("base");
    await server2.close();
    servers.pop();

    const conn = initDatabase(dbPath);
    try {
      expect(conn.sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(conn.sqlite.pragma("foreign_keys", { simple: true })).toBe(1);

      const server3 = buildServer({ db: conn.db });
      const delRes = await server3.inject({
        method: "DELETE",
        url: `/api/projects/${created.id}`,
      });
      expect(delRes.statusCode).toBe(204);
      await server3.close();
      expect(conn.sqlite.open).toBe(true);

      const scenarioRepo = new ScenarioRepository(conn.db);
      expect(await scenarioRepo.listByProjectId(created.id)).toEqual([]);
    } finally {
      await conn.close();
    }
    expect(conn.sqlite.open).toBe(false);
  });

  it.each(["rect-room.hometwin.json", "pool-patio.hometwin.json"])(
    "round-trips %s via import -> export -> re-import under new IDs with domain equality",
    async (fileName) => {
      const server = buildServer();
      servers.push(server);
      const sample = loadSample(fileName);

      const firstImportRes = await server.inject({
        method: "POST",
        url: "/api/projects/import",
        payload: sample,
      });
      expect(firstImportRes.statusCode).toBe(201);
      const firstImport = firstImportRes.json<ImportResponse>();

      expect(firstImport.project.id).not.toBe(sample.project.id);
      expect(firstImport.project.baseScenarioId).not.toBe(
        sample.project.baseScenarioId,
      );
      expect(firstImport.scenarios).toHaveLength(sample.scenarios.length);
      expect(firstImport.scenarios[0]?.id).toBe(
        firstImport.project.baseScenarioId,
      );
      expect(firstImport.scenarios[0]?.projectId).toBe(firstImport.project.id);

      const exportRes = await server.inject({
        method: "GET",
        url: `/api/projects/${firstImport.project.id}/export`,
      });
      expect(exportRes.statusCode).toBe(200);
      expect(exportRes.headers["content-disposition"]).toMatch(
        /^attachment; filename="[a-z0-9-]+\.hometwin\.json"$/,
      );
      const exported = ProjectExportEnvelopeSchema.parse(
        exportRes.json<unknown>(),
      );
      expect(exported.project).toEqual(firstImport.project);

      const secondImportRes = await server.inject({
        method: "POST",
        url: "/api/projects/import",
        payload: exported,
      });
      expect(secondImportRes.statusCode).toBe(201);
      const secondImport = secondImportRes.json<ImportResponse>();

      expect(secondImport.project.id).not.toBe(firstImport.project.id);
      expect(secondImport.project.id).not.toBe(sample.project.id);
      expect(secondImport.project.baseScenarioId).not.toBe(
        firstImport.project.baseScenarioId,
      );
      expect(stripProjectMeta(secondImport.project)).toEqual(
        stripProjectMeta(sample.project),
      );
      expect(secondImport.scenarios.map(stripScenarioMeta)).toEqual(
        sample.scenarios.map(stripScenarioMeta),
      );
    },
  );

  it("remaps multi-scenario cross-references atomically and rejects invalid import envelopes", async () => {
    const server = buildServer();
    servers.push(server);

    const sample = loadSample("rect-room.hometwin.json");
    const baseScenario = sample.scenarios[0];
    if (!baseScenario) {
      throw new Error("Sample must include a base scenario");
    }

    const draftScenario: Scenario = {
      ...baseScenario,
      id: "scen-rect-draft",
      name: "Draft Layout",
      baseScenarioId: baseScenario.id,
      status: "draft",
      assumptions: ["Test assumption"],
    };

    const multiEnvelope: ProjectExportEnvelope = {
      ...sample,
      project: {
        ...sample.project,
        activeScenarioId: draftScenario.id,
      },
      scenarios: [baseScenario, draftScenario],
    };

    const importRes = await server.inject({
      method: "POST",
      url: "/api/projects/import",
      payload: multiEnvelope,
    });
    expect(importRes.statusCode).toBe(201);
    const imported = importRes.json<ImportResponse>();

    const newBase = imported.scenarios.find((s) => s.status === "base");
    const newDraft = imported.scenarios.find((s) => s.status === "draft");
    expect(newBase).toBeDefined();
    expect(newDraft).toBeDefined();
    expect(newBase?.id).not.toBe(baseScenario.id);
    expect(newDraft?.id).not.toBe(draftScenario.id);
    expect(imported.project.baseScenarioId).toBe(newBase?.id);
    expect(imported.project.activeScenarioId).toBe(newDraft?.id);
    expect(newBase?.projectId).toBe(imported.project.id);
    expect(newDraft?.projectId).toBe(imported.project.id);
    expect(newDraft?.baseScenarioId).toBe(newBase?.id);

    const badImportRes = await server.inject({
      method: "POST",
      url: "/api/projects/import",
      payload: {
        ...sample,
        project: {
          ...sample.project,
          activeScenarioId: "nonexistent-scenario",
        },
      },
    });
    expect(badImportRes.statusCode).toBe(400);
    expect(badImportRes.json<ErrorResponse>().error.code).toBe(
      "ERR_VALIDATION",
    );
  });

  it("removes uploaded floor-plan assets from both DB and disk when deleting a project", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "hometwin-del-assets-"));
    tempDirs.push(rootDir);
    const dbPath = join(rootDir, "hometwin.sqlite");
    const storageRootDir = join(rootDir, "storage");
    const conn = initDatabase(dbPath);
    try {
      const server = buildServer({ db: conn.db, storageRootDir });
      servers.push(server);

      const createRes = await server.inject({
        method: "POST",
        url: "/api/projects",
        payload: { name: "Cleanup Home" },
      });
      expect(createRes.statusCode).toBe(201);
      const project = createRes.json<Project>();

      const baseRes = await server.inject({
        method: "GET",
        url: `/api/projects/${project.id}/scenarios/${project.baseScenarioId}`,
      });
      expect(baseRes.statusCode).toBe(200);
      const floorId = baseRes.json<Scenario>().snapshot.floors[0]?.id;
      expect(floorId).toBeTruthy();

      const uploadRes = await server.inject({
        method: "POST",
        url: `/api/projects/${project.id}/floor-plans`,
        payload: {
          floorId,
          fileName: "ground.png",
          mimeType: "image/png",
          dataBase64: makePngBuffer(640, 480).toString("base64"),
        },
      });
      expect(uploadRes.statusCode).toBe(201);
      const uploaded = uploadRes.json<FloorPlanReference>();
      expect(uploaded.storageKey).toBe(
        `projects/${project.id}/assets/${uploaded.id}.png`,
      );

      const assetFilePath = join(storageRootDir, uploaded.storageKey);
      const assetsDir = join(storageRootDir, "projects", project.id, "assets");
      const projectDir = join(storageRootDir, "projects", project.id);
      const projectRepo = new ProjectRepository(conn.db);
      const assetRepo = new AssetRepository(conn.db);

      expect(existsSync(assetFilePath)).toBe(true);
      expect(await assetRepo.listByProjectId(project.id)).toHaveLength(1);

      const deleteRes = await server.inject({
        method: "DELETE",
        url: `/api/projects/${project.id}`,
      });
      expect(deleteRes.statusCode).toBe(204);

      expect(await projectRepo.findById(project.id)).toBeNull();
      expect(await assetRepo.listByProjectId(project.id)).toEqual([]);
      expect(existsSync(assetFilePath)).toBe(false);
      expect(existsSync(assetsDir)).toBe(false);
      expect(existsSync(projectDir)).toBe(false);

      await server.close();
      servers.pop();
    } finally {
      await conn.close();
    }
  });
});
