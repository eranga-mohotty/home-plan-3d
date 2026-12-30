import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FloorPlanReferenceSchema,
  type FloorPlanReference,
  type Project,
  type Scenario,
} from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  StubPlanExtractor,
  type IPlanExtractor,
  type PlanExtractionInput,
  type PlanExtractionResult,
} from "../infrastructure/plan-extractor/index.js";
import {
  AssetStorage,
  MAX_FLOOR_PLAN_BYTES,
} from "../infrastructure/storage/index.js";
import { buildServer } from "../server.js";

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

interface ErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

interface ExtractResponse {
  extractorName: string;
  candidates: PlanExtractionResult["candidates"];
}

describe("Floor-plan REST API (upload, serve, calibrate, extract, delete)", () => {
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

  function createTempWorkspace() {
    const dir = mkdtempSync(join(tmpdir(), "hometwin-floorplans-"));
    tempDirs.push(dir);
    return {
      rootDir: dir,
      dbPath: join(dir, "hometwin.sqlite"),
      storageRootDir: join(dir, "assets"),
    };
  }

  async function createProject(
    server: ReturnType<typeof buildServer>,
    name = "Floorplan Project",
  ): Promise<Project> {
    const res = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.json<Project>();
  }

  it("uploads, lists, serves, calibrates, persists across server reload, and deletes a PNG floor plan", async () => {
    const { dbPath, storageRootDir } = createTempWorkspace();
    const server1 = buildServer({ dbPath, storageRootDir });
    servers.push(server1);

    const project = await createProject(server1);
    const png = makePngBuffer(1200, 800);

    const emptyList = await server1.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans`,
    });
    expect(emptyList.statusCode).toBe(200);
    expect(emptyList.json()).toEqual([]);

    const uploadRes = await server1.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans`,
      payload: {
        floorId: "floor-ground",
        fileName: "../../ground-plan.png",
        mimeType: "image/png",
        dataBase64: png.toString("base64"),
      },
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploaded = FloorPlanReferenceSchema.parse(uploadRes.json<unknown>());
    expect(uploaded.floorId).toBe("floor-ground");
    expect(uploaded.fileName).toBe("ground-plan.png");
    expect(uploaded.mimeType).toBe("image/png");
    expect(uploaded.widthPx).toBe(1200);
    expect(uploaded.heightPx).toBe(800);
    expect(uploaded.opacity).toBe(0.5);
    expect(uploaded.locked).toBe(false);
    expect(uploaded.calibration).toBeNull();
    expect(uploaded.storageKey).toBe(
      `projects/${project.id}/assets/${uploaded.id}.png`,
    );

    const filePathOnDisk = join(storageRootDir, uploaded.storageKey);
    expect(existsSync(filePathOnDisk)).toBe(true);

    const listRes = await server1.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans`,
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<FloorPlanReference[]>()).toEqual([uploaded]);

    const fileRes = await server1.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}/file`,
    });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.headers["content-type"]).toBe("image/png");
    expect(fileRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(fileRes.headers["cache-control"]).toBe("private, max-age=3600");
    expect(fileRes.rawPayload.equals(png)).toBe(true);

    const calRes = await server1.inject({
      method: "PATCH",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}/calibration`,
      payload: {
        pixelA: { u: 100, v: 200 },
        pixelB: { u: 200, v: 200 },
        knownDistanceMeters: 2.5,
      },
    });
    expect(calRes.statusCode).toBe(200);
    const calibrated = FloorPlanReferenceSchema.parse(calRes.json<unknown>());
    expect(calibrated.calibration).not.toBeNull();
    expect(calibrated.calibration?.metersPerPixel).toBe(0.025);
    expect(calibrated.calibration?.originPixel).toEqual({ u: 0, v: 0 });

    const otherProject = await createProject(server1, "Other Project");
    const crossAccess = await server1.inject({
      method: "GET",
      url: `/api/projects/${otherProject.id}/floor-plans/${uploaded.id}/file`,
    });
    expect(crossAccess.statusCode).toBe(404);

    await server1.close();
    servers.pop();

    const server2 = buildServer({ dbPath, storageRootDir });
    servers.push(server2);

    const reloadedList = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans`,
    });
    expect(reloadedList.statusCode).toBe(200);
    expect(reloadedList.json<FloorPlanReference[]>()).toEqual([calibrated]);

    const reloadedFile = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}/file`,
    });
    expect(reloadedFile.statusCode).toBe(200);
    expect(reloadedFile.rawPayload.equals(png)).toBe(true);

    const deleteRes = await server2.inject({
      method: "DELETE",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}`,
    });
    expect(deleteRes.statusCode).toBe(204);
    expect(existsSync(filePathOnDisk)).toBe(false);

    const postDeleteList = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans`,
    });
    expect(postDeleteList.json()).toEqual([]);

    const postDeleteFile = await server2.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}/file`,
    });
    expect(postDeleteFile.statusCode).toBe(404);

    const postDeleteAgain = await server2.inject({
      method: "DELETE",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}`,
    });
    expect(postDeleteAgain.statusCode).toBe(404);
  });

  it("rejects spoofed MIME types, unsupported extensions, corrupt images, malformed base64, oversized payloads, and invalid calibrations", async () => {
    const { dbPath, storageRootDir } = createTempWorkspace();
    const server = buildServer({ dbPath, storageRootDir });
    servers.push(server);

    const project = await createProject(server);
    const png = makePngBuffer(64, 64);
    const headerOnlyJpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9,
    ]);

    const unsupportedCases = [
      {
        label: "HTML labeled image/png",
        fileName: "plan.png",
        mimeType: "image/png",
        dataBase64: Buffer.from("<html><body>bad</body></html>").toString(
          "base64",
        ),
      },
      {
        label: "PNG labeled image/jpeg",
        fileName: "plan.jpg",
        mimeType: "image/jpeg",
        dataBase64: png.toString("base64"),
      },
      {
        label: "SVG payload",
        fileName: "plan.svg",
        mimeType: "image/svg+xml",
        dataBase64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString(
          "base64",
        ),
      },
      {
        label: "PNG bytes with .svg extension",
        fileName: "plan.svg",
        mimeType: "image/png",
        dataBase64: png.toString("base64"),
      },
    ];

    for (const testCase of unsupportedCases) {
      const res = await server.inject({
        method: "POST",
        url: `/api/projects/${project.id}/floor-plans`,
        payload: {
          floorId: "floor-ground",
          fileName: testCase.fileName,
          mimeType: testCase.mimeType,
          dataBase64: testCase.dataBase64,
        },
      });
      expect(res.statusCode, testCase.label).toBe(415);
      expect(res.json<ErrorResponse>().error.code).toBe(
        "ERR_UNSUPPORTED_FORMAT",
      );
    }

    for (const badBase64 of ["not-base64!", "abc", "AA=A", "AB=="]) {
      const res = await server.inject({
        method: "POST",
        url: `/api/projects/${project.id}/floor-plans`,
        payload: {
          floorId: "floor-ground",
          fileName: "plan.png",
          mimeType: "image/png",
          dataBase64: badBase64,
        },
      });
      expect(res.statusCode, badBase64).toBe(400);
      expect(res.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");
    }

    const corruptRes = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans`,
      payload: {
        floorId: "floor-ground",
        fileName: "corrupt.jpg",
        mimeType: "image/jpeg",
        dataBase64: headerOnlyJpeg.toString("base64"),
      },
    });
    expect(corruptRes.statusCode).toBe(400);
    expect(corruptRes.json<ErrorResponse>().error.code).toBe("ERR_VALIDATION");
    expect(
      readdirSync(join(storageRootDir, "projects", project.id, "assets")),
    ).toEqual([]);
    const afterCorruptList = await server.inject({
      method: "GET",
      url: `/api/projects/${project.id}/floor-plans`,
    });
    expect(afterCorruptList.json()).toEqual([]);

    const oversized = Buffer.alloc(MAX_FLOOR_PLAN_BYTES + 1);
    png.copy(oversized);
    const oversizedRes = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans`,
      payload: {
        floorId: "floor-ground",
        fileName: "huge.png",
        mimeType: "image/png",
        dataBase64: oversized.toString("base64"),
      },
    });
    expect(oversizedRes.statusCode).toBe(413);
    expect(oversizedRes.json<ErrorResponse>().error.code).toBe(
      "ERR_PAYLOAD_TOO_LARGE",
    );

    // Confirm default Fastify body limit stays small on non-upload routes.
    const oversizedProjectRes = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "x".repeat(2 * 1024 * 1024) },
    });
    expect(oversizedProjectRes.statusCode).toBe(413);

    const validUpload = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans`,
      payload: {
        floorId: "floor-ground",
        fileName: "plan.png",
        mimeType: "image/png",
        dataBase64: png.toString("base64"),
      },
    });
    expect(validUpload.statusCode).toBe(201);
    const uploaded = validUpload.json<FloorPlanReference>();

    const zeroLengthCal = await server.inject({
      method: "PATCH",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}/calibration`,
      payload: {
        pixelA: { u: 100, v: 200 },
        pixelB: { u: 100, v: 200 },
        knownDistanceMeters: 2.5,
      },
    });
    expect(zeroLengthCal.statusCode).toBe(400);
    expect(zeroLengthCal.json<ErrorResponse>().error.code).toBe(
      "ERR_INVALID_GEOMETRY",
    );

    const missingProjectList = await server.inject({
      method: "GET",
      url: "/api/projects/no-such-project/floor-plans",
    });
    expect(missingProjectList.statusCode).toBe(404);
  });

  it("extracts strictly inferred candidates without mutating project or scenarios", async () => {
    const { dbPath, storageRootDir } = createTempWorkspace();
    const assetStorage = new AssetStorage({ rootDir: storageRootDir });
    const spyExtractor = new StubPlanExtractor();
    const extractSpy = vi.spyOn(spyExtractor, "extract");

    const server = buildServer({
      dbPath,
      storageRootDir,
      assetStorage,
      planExtractor: spyExtractor,
    });
    servers.push(server);

    const project = await createProject(server, "Extract Safety Check");
    const scenariosBefore = (
      await server.inject({
        method: "GET",
        url: `/api/projects/${project.id}/scenarios`,
      })
    ).json<Scenario[]>();

    const uploadRes = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans`,
      payload: {
        floorId: "floor-ground",
        fileName: "plan.png",
        mimeType: "image/png",
        dataBase64: makePngBuffer(640, 480).toString("base64"),
      },
    });
    const uploaded = uploadRes.json<FloorPlanReference>();

    const extractRes = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}/extract`,
    });
    expect(extractRes.statusCode).toBe(200);
    const body = extractRes.json<ExtractResponse>();
    expect(body.extractorName).toBe("stub-plan-extractor");
    expect(body.candidates.walls.length).toBeGreaterThan(0);
    expect(body.candidates.rooms.length).toBeGreaterThan(0);

    for (const wall of body.candidates.walls) {
      expect(wall.measurement.sourceType).toBe("inferred");
      expect(wall.measurement.verifiedByUser).toBe(false);
      for (const opening of wall.openings) {
        expect(opening.measurement.sourceType).toBe("inferred");
        expect(opening.measurement.verifiedByUser).toBe(false);
      }
    }
    for (const room of body.candidates.rooms) {
      expect(room.measurement.sourceType).toBe("inferred");
      expect(room.measurement.verifiedByUser).toBe(false);
    }

    const extractInput = extractSpy.mock.calls[0]?.[0] as PlanExtractionInput;
    expect(extractInput.assetPath).toBe(
      join(storageRootDir, uploaded.storageKey),
    );

    const projectAfter = (
      await server.inject({
        method: "GET",
        url: `/api/projects/${project.id}`,
      })
    ).json<Project>();
    const scenariosAfter = (
      await server.inject({
        method: "GET",
        url: `/api/projects/${project.id}/scenarios`,
      })
    ).json<Scenario[]>();

    expect(projectAfter).toEqual(project);
    expect(scenariosAfter).toEqual(scenariosBefore);
  });

  it("rejects a malicious custom IPlanExtractor returning non-inferred candidates with HTTP 500", async () => {
    const { dbPath, storageRootDir } = createTempWorkspace();
    const baseExtractor = new StubPlanExtractor();
    const maliciousExtractor: IPlanExtractor = {
      name: "malicious-extractor",
      async extract(input) {
        const result = await baseExtractor.extract(input);
        const firstWall = result.candidates.walls[0];
        if (!firstWall) {
          throw new Error("Expected stub wall");
        }
        firstWall.measurement.sourceType = "measured";
        return result;
      },
    };

    const server = buildServer({
      dbPath,
      storageRootDir,
      planExtractor: maliciousExtractor,
    });
    servers.push(server);

    const project = await createProject(server);
    const uploadRes = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans`,
      payload: {
        floorId: "floor-ground",
        fileName: "plan.png",
        mimeType: "image/png",
        dataBase64: makePngBuffer(320, 240).toString("base64"),
      },
    });
    const uploaded = uploadRes.json<FloorPlanReference>();

    const extractRes = await server.inject({
      method: "POST",
      url: `/api/projects/${project.id}/floor-plans/${uploaded.id}/extract`,
    });
    expect(extractRes.statusCode).toBe(500);
    expect(extractRes.json<ErrorResponse>().error.code).toBe(
      "ERR_PROVENANCE_VIOLATION",
    );
  });
});
