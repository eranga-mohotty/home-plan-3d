import { checkObjectCollisions } from "@hometwin/geometry-core";
import {
  ProjectExportEnvelopeSchema,
  ToolCallLogEntrySchema,
  type SceneObject,
} from "@hometwin/shared-schemas";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { createLocalDemoApiClient } from "./localDemoApi";

function createMockStorage(options: { failOnBlobWrite?: boolean } = {}): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    key(index: number): string | null {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    setItem(key: string, value: string): void {
      if (options.failOnBlobWrite && key.includes(".blob:")) {
        throw new Error("QuotaExceededError");
      }
      data.set(key, value);
    },
  };
}

function makePngBase64(width: number, height: number): string {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return btoa(String.fromCharCode(...bytes));
}

function makeJpegBase64(width: number, height: number): string {
  const bytes = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  return btoa(String.fromCharCode(...bytes));
}

function makeSampleObject(id: string, floorId: string): SceneObject {
  return {
    id,
    floorId,
    parentAreaId: null,
    name: "Test Table",
    category: "furniture",
    geometryType: "box",
    position: { x: 2, y: 0, z: 6 },
    rotationDeg: 0,
    dimensions: { width: 1.4, height: 0.75, depth: 0.8 },
    castsShadow: true,
    colorHex: "#8B5E3C",
    status: "proposed",
    measurement: {
      sourceType: "assumed",
      verifiedByUser: false,
      updatedAt: "2026-12-30T00:00:00.000Z",
    },
  };
}

async function expectApiError(
  promise: Promise<unknown>,
  expectedStatus: number,
  expectedCode: string,
): Promise<ApiError> {
  try {
    await promise;
    throw new Error(`Expected ApiError(${expectedStatus}, ${expectedCode}) but resolved`);
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(expectedStatus);
    expect(apiError.code).toBe(expectedCode);
    return apiError;
  }
}

describe("createLocalDemoApiClient", () => {
  it("reports browser demo health and auto-seeds farmhouse, pool-patio, and rect-room on first run", async () => {
    const storage = createMockStorage();
    const api = createLocalDemoApiClient(storage);

    const health = await api.getHealth();
    expect(health.status).toBe("ok");
    expect(health.service).toBe("hometwin-browser-demo");
    expect(health.schemaVersion).toBe("1.0.0");
    expect(Date.parse(health.timestamp)).not.toBeNaN();

    const projects = await api.listProjects();
    expect(projects.map((p) => p.id)).toEqual([
      "proj-farmhouse-extended-01",
      "proj-pool-01",
      "proj-rect-01",
    ]);

    const farmhouseScenarios = await api.listScenarios("proj-farmhouse-extended-01");
    expect(farmhouseScenarios).toHaveLength(1);
    expect(farmhouseScenarios[0]?.id).toBe("scen-farmhouse-base-01");
    expect(farmhouseScenarios[0]?.snapshot.floors).toHaveLength(2);
    expect(farmhouseScenarios[0]?.snapshot.rooms).toHaveLength(17);
    expect(farmhouseScenarios[0]?.snapshot.walls).toHaveLength(30);
    expect(farmhouseScenarios[0]?.snapshot.objects).toHaveLength(19);

    const poolScenarios = await api.listScenarios("proj-pool-01");
    expect(poolScenarios).toHaveLength(1);
    expect(poolScenarios[0]?.id).toBe("scen-pool-base");
    expect(poolScenarios[0]?.snapshot.objects.length).toBeGreaterThanOrEqual(4);

    // Persists across fresh client instances pointing at the same storage.
    const reloaded = createLocalDemoApiClient(storage);
    const reloadedProjects = await reloaded.listProjects();
    expect(reloadedProjects.map((p) => p.id)).toEqual([
      "proj-farmhouse-extended-01",
      "proj-pool-01",
      "proj-rect-01",
    ]);
  });

  it("handles projects CRUD and does not re-seed after all projects are deleted", async () => {
    const storage = createMockStorage();
    const api = createLocalDemoApiClient(storage);

    const created = await api.createProject({ name: "Garden Shed", displayUnitSystem: "imperial" });
    expect(created.name).toBe("Garden Shed");
    expect(created.displayUnitSystem).toBe("imperial");

    const updated = await api.updateProject(created.id, {
      name: "Cedar Shed",
      northAngleDegrees: 45,
      description: "Back corner",
    });
    expect(updated.name).toBe("Cedar Shed");
    expect(updated.northAngleDegrees).toBe(45);

    const list = await api.listProjects();
    expect(list.find((p) => p.id === created.id)?.description).toBe("Back corner");

    await expectApiError(api.createProject({ id: created.id, name: "Dup" }), 409, "ERR_CONFLICT");

    for (const p of list) {
      await api.deleteProject(p.id);
    }
    expect(await api.listProjects()).toEqual([]);
    await expectApiError(api.getProject(created.id), 404, "ERR_NOT_FOUND");

    const reloaded = createLocalDemoApiClient(storage);
    expect(await reloaded.listProjects()).toEqual([]);
  });

  it("enforces ERR_SCENARIO_READONLY on non-draft ops, computes diff, discards, and approves atomically", async () => {
    const api = createLocalDemoApiClient(createMockStorage());
    const baseScenario = await api.getScenario("proj-pool-01", "scen-pool-base");
    const floorId = baseScenario.snapshot.floors[0]?.id ?? "floor-ground";
    const objA = makeSampleObject("obj-draft-a", floorId);

    await expectApiError(
      api.applyScenarioOperation("proj-pool-01", baseScenario.id, { type: "ADD_OBJECT", object: objA }),
      409,
      "ERR_SCENARIO_READONLY",
    );

    const draft1 = await api.createScenarioDraft("proj-pool-01", { name: "Draft One" });
    expect(draft1.status).toBe("draft");
    expect(draft1.baseScenarioId).toBe(baseScenario.id);

    const afterAdd = await api.applyScenarioOperation("proj-pool-01", draft1.id, {
      type: "ADD_OBJECT",
      object: objA,
    });
    expect(afterAdd.operations).toHaveLength(1);
    expect(afterAdd.snapshot.objects.some((o) => o.id === objA.id)).toBe(true);

    const diff = await api.getScenarioDiff("proj-pool-01", draft1.id);
    expect(diff.added.map((o) => o.id)).toEqual([objA.id]);
    expect(diff.removed).toEqual([]);

    const discarded = await api.discardScenario("proj-pool-01", draft1.id);
    expect(discarded).toEqual({
      discardedScenarioId: draft1.id,
      status: "archived",
      activeScenarioId: baseScenario.id,
    });
    await expectApiError(
      api.updateScenario("proj-pool-01", draft1.id, { name: "Mutate Archived" }),
      409,
      "ERR_SCENARIO_READONLY",
    );

    const draft2 = await api.createScenarioDraft("proj-pool-01", { name: "Approved Option" });
    const objB = makeSampleObject("obj-draft-b", floorId);
    await api.applyScenarioOperation("proj-pool-01", draft2.id, { type: "ADD_OBJECT", object: objB });

    const approved = await api.approveScenario("proj-pool-01", draft2.id);
    expect(approved.approvedScenarioId).toBe(draft2.id);
    expect(approved.archivedScenarioId).toBe(baseScenario.id);
    expect(approved.status).toBe("approved");

    const projectAfter = await api.getProject("proj-pool-01");
    expect(projectAfter.activeScenarioId).toBe(draft2.id);
    expect(projectAfter.baseScenarioId).toBe(draft2.id);
    expect((await api.getScenario("proj-pool-01", baseScenario.id)).status).toBe("archived");
    expect((await api.getScenario("proj-pool-01", draft2.id)).status).toBe("approved");

    await expectApiError(
      api.applyScenarioOperation("proj-pool-01", draft2.id, { type: "DELETE_OBJECT", objectId: objB.id }),
      409,
      "ERR_SCENARIO_READONLY",
    );
  });

  it("uploads PNG/JPEG floor plans, handles quota fallback, calibrates scale, extracts inferred candidates, and deletes", async () => {
    const api = createLocalDemoApiClient(createMockStorage({ failOnBlobWrite: true }));
    const pngBase64 = makePngBase64(1024, 512);
    const jpegBase64 = makeJpegBase64(640, 480);

    const png = await api.uploadFloorPlan("proj-pool-01", {
      floorId: "floor-ground",
      fileName: "site.png",
      mimeType: "image/png",
      dataBase64: pngBase64,
    });
    expect(png.widthPx).toBe(1024);
    expect(png.heightPx).toBe(512);
    expect(png.calibration).toBeNull();
    expect(api.getFloorPlanFileUrl("proj-pool-01", png.id)).toBe(`data:image/png;base64,${pngBase64}`);

    const jpg = await api.uploadFloorPlan("proj-pool-01", {
      floorId: "floor-ground",
      fileName: "sketch.jpg",
      mimeType: "image/jpeg",
      dataBase64: jpegBase64,
    });
    expect(jpg.widthPx).toBe(640);
    expect(jpg.heightPx).toBe(480);

    await expectApiError(
      api.uploadFloorPlan("proj-pool-01", {
        floorId: "floor-ground",
        fileName: "bad.png",
        mimeType: "image/png",
        dataBase64: jpegBase64,
      }),
      415,
      "ERR_UNSUPPORTED_FORMAT",
    );
    await expectApiError(
      api.uploadFloorPlan("proj-pool-01", {
        floorId: "floor-ground",
        fileName: "bad.png",
        mimeType: "image/png",
        dataBase64: "not-base64!!!",
      }),
      400,
      "ERR_VALIDATION",
    );

    const uncalibratedExtract = await api.extractFloorPlanCandidates("proj-pool-01", png.id);
    expect(uncalibratedExtract.candidates.warnings.some((w) => w.includes("No scale calibration"))).toBe(true);

    const calibrated = await api.calibrateFloorPlan("proj-pool-01", png.id, {
      pixelA: { u: 100, v: 50 },
      pixelB: { u: 500, v: 50 },
      knownDistanceMeters: 8,
    });
    expect(calibrated.calibration?.metersPerPixel).toBeCloseTo(0.02, 8);

    await expectApiError(
      api.calibrateFloorPlan("proj-pool-01", png.id, {
        pixelA: { u: 10, v: 10 },
        pixelB: { u: 10, v: 10 },
        knownDistanceMeters: 5,
      }),
      400,
      "ERR_INVALID_GEOMETRY",
    );

    const extracted = await api.extractFloorPlanCandidates("proj-pool-01", png.id);
    expect(extracted.candidates.walls).toHaveLength(4);
    expect(extracted.candidates.rooms).toHaveLength(1);
    for (const wall of extracted.candidates.walls) {
      expect(wall.measurement.sourceType).toBe("inferred");
      expect(wall.measurement.verifiedByUser).toBe(false);
      for (const opening of wall.openings) {
        expect(opening.measurement.sourceType).toBe("inferred");
        expect(opening.measurement.verifiedByUser).toBe(false);
      }
    }
    for (const room of extracted.candidates.rooms) {
      expect(room.measurement.sourceType).toBe("inferred");
      expect(room.measurement.verifiedByUser).toBe(false);
    }

    await api.deleteFloorPlan("proj-pool-01", png.id);
    expect(api.getFloorPlanFileUrl("proj-pool-01", png.id)).toBe("");
    const remaining = await api.listFloorPlans("proj-pool-01");
    expect(remaining.map((a) => a.id)).toEqual([jpg.id]);
  });

  it("enforces assistant privacy/unsupported guards and executes local pergola draft flow", async () => {
    const api = createLocalDemoApiClient(createMockStorage());

    await expectApiError(
      api.sendAssistantChat("proj-pool-01", { message: "hello", provider: "gemini", allowRemoteAi: false }),
      403,
      "ERR_PRIVACY_BLOCKED",
    );

    const unsupported = await expectApiError(
      api.sendAssistantChat("proj-pool-01", { message: "hello", provider: "gemini", allowRemoteAi: true }),
      400,
      "ERR_UNSUPPORTED",
    );
    expect(unsupported.message).toContain("GEMINI_API_KEY");

    const response = await api.sendAssistantChat("proj-pool-01", {
      message: "Propose a patio pergola",
      provider: "fake",
    });
    expect(response.providerName).toBe("browser-demo-fake");
    expect(response.isRemote).toBe(false);
    expect(response.turnsUsed).toBe(4);
    expect(response.createdDraftScenarioId).not.toBeNull();
    expect(response.toolCallLog).toHaveLength(4);
    for (const entry of response.toolCallLog) {
      expect(ToolCallLogEntrySchema.safeParse(entry).success).toBe(true);
    }

    const draftId = response.createdDraftScenarioId ?? "";
    const draft = await api.getScenario("proj-pool-01", draftId);
    expect(draft.status).toBe("draft");
    expect(draft.name).toBe("AI Proposal — Patio Pergola");
    expect(draft.assumptions.length).toBeGreaterThan(0);

    const diff = await api.getScenarioDiff("proj-pool-01", draftId);
    expect(diff.added).toHaveLength(1);
    const added = diff.added[0];
    expect(added?.geometryType).toBe("pergola_frame");
    expect(added?.status).toBe("proposed");
    expect(added?.measurement.sourceType).toBe("assumed");
    expect(added?.measurement.verifiedByUser).toBe(false);

    const baseline = await api.getScenario("proj-pool-01", "scen-pool-base");
    const floor = baseline.snapshot.floors[0];
    const baseCollisions = floor
      ? checkObjectCollisions(baseline.snapshot.objects, baseline.snapshot.walls, floor.elevation)
      : { solidCollisions: [], clearanceViolations: [] };
    const collisionEntry = response.toolCallLog.find((entry) => entry.toolName === "check_collisions");
    expect(collisionEntry?.result.data).toMatchObject({
      solidCollisionCount: baseCollisions.solidCollisions.length,
      clearanceViolationCount: baseCollisions.clearanceViolations.length,
    });
    expect(collisionEntry?.result.warnings.every((w) => !w.includes(added?.id ?? ""))).toBe(true);

    const rectResponse = await api.sendAssistantChat("proj-rect-01", {
      message: "Propose a patio pergola",
      provider: "fake",
    });
    const rectCollisionEntry = rectResponse.toolCallLog.find((entry) => entry.toolName === "check_collisions");
    const rectBase = await api.getScenario("proj-rect-01", "scen-rect-base");
    const rectFloor = rectBase.snapshot.floors[0];
    const rectBaseCollisions = rectFloor
      ? checkObjectCollisions(rectBase.snapshot.objects, rectBase.snapshot.walls, rectFloor.elevation)
      : { solidCollisions: [], clearanceViolations: [] };
    expect(rectCollisionEntry?.result.data).toMatchObject({
      solidCollisionCount: rectBaseCollisions.solidCollisions.length,
      clearanceViolationCount: rectBaseCollisions.clearanceViolations.length,
    });
    const rectDraft = await api.getScenario("proj-rect-01", rectResponse.createdDraftScenarioId ?? "");
    const rectPergola = rectDraft.snapshot.objects.find((o) => o.geometryType === "pergola_frame");
    expect(rectPergola).toBeDefined();
    expect(rectCollisionEntry?.result.warnings.every((w) => !w.includes(rectPergola?.id ?? ""))).toBe(true);

    const fhResponse = await api.sendAssistantChat("proj-farmhouse-extended-01", {
      message: "Propose a patio pergola",
      provider: "fake",
    });
    expect(fhResponse.createdDraftScenarioId).not.toBeNull();
    const fhCollisionEntry = fhResponse.toolCallLog.find((entry) => entry.toolName === "check_collisions");
    const fhBase = await api.getScenario("proj-farmhouse-extended-01", "scen-farmhouse-base-01");
    const fhFloor1 = fhBase.snapshot.floors[0];
    expect(fhFloor1?.id).toBe("floor-1");
    const fhBaseFloorObjects = fhBase.snapshot.objects.filter((o) => o.floorId === "floor-1");
    const fhBaseFloorWalls = fhBase.snapshot.walls.filter((w) => w.floorId === "floor-1");
    const fhBaseCollisions = fhFloor1
      ? checkObjectCollisions(fhBaseFloorObjects, fhBaseFloorWalls, fhFloor1.elevation)
      : { solidCollisions: [], clearanceViolations: [] };
    expect(fhCollisionEntry?.result.data).toMatchObject({
      solidCollisionCount: fhBaseCollisions.solidCollisions.length,
      clearanceViolationCount: fhBaseCollisions.clearanceViolations.length,
    });
    const fhDraft = await api.getScenario("proj-farmhouse-extended-01", fhResponse.createdDraftScenarioId ?? "");
    const fhPergola = fhDraft.snapshot.objects.find((o) => o.geometryType === "pergola_frame");
    expect(fhPergola).toBeDefined();
    expect(fhPergola?.floorId).toBe("floor-1");
    expect(fhCollisionEntry?.result.warnings.every((w) => !w.includes(fhPergola?.id ?? ""))).toBe(true);
  });

  it("round-trips export and import while remapping all IDs cleanly", async () => {
    const api = createLocalDemoApiClient(createMockStorage());
    const draft = await api.createScenarioDraft("proj-rect-01", { name: "Imported Draft" });
    const floorId = draft.snapshot.floors[0]?.id ?? "floor-0";
    await api.applyScenarioOperation("proj-rect-01", draft.id, {
      type: "ADD_OBJECT",
      object: makeSampleObject("obj-export-1", floorId),
    });

    const exported = await api.exportProject("proj-rect-01");
    expect(ProjectExportEnvelopeSchema.safeParse(exported).success).toBe(true);

    const imported = await api.importProject(exported);
    expect(imported.project.id).not.toBe(exported.project.id);
    expect(imported.scenarios).toHaveLength(2);

    const originalScenarioIds = new Set(exported.scenarios.map((s) => s.id));
    for (const scenario of imported.scenarios) {
      expect(originalScenarioIds.has(scenario.id)).toBe(false);
      expect(scenario.projectId).toBe(imported.project.id);
    }

    const importedDraft = imported.scenarios.find((s) => s.status === "draft");
    expect(importedDraft?.operations).toHaveLength(1);
    const importedOp = importedDraft?.operations[0];
    expect(importedOp?.type).toBe("ADD_OBJECT");
    if (importedOp?.type === "ADD_OBJECT") {
      expect(importedOp.object.id).not.toBe("obj-export-1");
      expect(importedDraft?.snapshot.objects.some((o) => o.id === importedOp.object.id)).toBe(true);
    }
    if (importedDraft) {
      const diff = await api.getScenarioDiff(imported.project.id, importedDraft.id);
      expect(diff.added).toHaveLength(1);
    }
  });

  it("falls back cleanly to in-memory storage when globalThis.localStorage throws", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const api = createLocalDemoApiClient();
      const projects = await api.listProjects();
      expect(projects.map((p) => p.id)).toEqual([
        "proj-farmhouse-extended-01",
        "proj-pool-01",
        "proj-rect-01",
      ]);
      const created = await api.createProject({ name: "Memory Only" });
      expect((await api.getProject(created.id)).name).toBe("Memory Only");
    } finally {
      spy.mockRestore();
      if (descriptor) {
        Object.defineProperty(globalThis, "localStorage", descriptor);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});
