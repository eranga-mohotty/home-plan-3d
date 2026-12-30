import { ProjectExportEnvelopeSchema } from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import rawRectRoom from "../../../../samples/rect-room.hometwin.json";
import {
  ApiError,
  applyScenarioOperation,
  approveScenario,
  calibrateFloorPlan,
  createApiClient,
  createProject,
  createScenarioDraft,
  deleteFloorPlan,
  deleteProject,
  discardScenario,
  exportProject,
  extractFloorPlanCandidates,
  getFloorPlanFileUrl,
  getHealth,
  getProject,
  getScenario,
  getScenarioDiff,
  importProject,
  listFloorPlans,
  listProjects,
  listScenarios,
  sendAssistantChat,
  updateProject,
  updateScenario,
  uploadFloorPlan,
} from "./api";

const sampleEnvelope = ProjectExportEnvelopeSchema.parse(rawRectRoom);
const sampleProject = sampleEnvelope.project;
const sampleScenarios = sampleEnvelope.scenarios;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("shared api client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("checks /api/health and validates the payload", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        status: "ok",
        service: "@hometwin/backend",
        schemaVersion: "1.0.0",
        timestamp: "2026-12-30T00:00:00.000Z",
      }),
    );

    const health = await getHealth();
    expect(health.status).toBe("ok");
    expect(health.service).toBe("@hometwin/backend");
    expect(fetchMock).toHaveBeenCalledWith("/api/health", undefined);
  });

  it("lists, gets, creates, updates, and deletes projects", async () => {
    const summary = {
      id: sampleProject.id,
      name: sampleProject.name,
      description: "Golden room fixture",
      unitSystem: sampleProject.displayUnitSystem,
      createdAt: sampleProject.createdAt,
      updatedAt: sampleProject.updatedAt,
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([summary]))
      .mockResolvedValueOnce(jsonResponse(sampleProject))
      .mockResolvedValueOnce(jsonResponse(sampleProject, 201))
      .mockResolvedValueOnce(
        jsonResponse({ ...sampleProject, name: "Renamed Study" }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const listed = await listProjects();
    expect(listed).toEqual([summary]);

    const fetched = await getProject("proj/with space");
    expect(fetched).toEqual(sampleProject);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/projects/proj%2Fwith%20space");

    const created = await createProject({
      name: sampleProject.name,
      displayUnitSystem: "metric",
      description: "Golden room fixture",
    });
    expect(created.id).toBe(sampleProject.id);
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    const updated = await updateProject(sampleProject.id, { name: "Renamed Study" });
    expect(updated.name).toBe("Renamed Study");
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({ method: "PATCH" });

    await expect(deleteProject(sampleProject.id)).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[4]?.[1]).toMatchObject({ method: "DELETE" });
  });

  it("exports and imports project envelopes with schema validation", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(sampleEnvelope))
      .mockResolvedValueOnce(
        jsonResponse({ project: sampleProject, scenarios: sampleScenarios }, 201),
      );

    const exported = await exportProject(sampleProject.id);
    expect(exported).toEqual(sampleEnvelope);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/projects/${sampleProject.id}/export`);

    const imported = await importProject(sampleEnvelope);
    expect(imported.project).toEqual(sampleProject);
    expect(imported.scenarios).toHaveLength(1);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/projects/import");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
  });

  it("preserves backend { code, message, status } details on ApiError", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: "ERR_NOT_FOUND",
            message: "Project not found",
            details: { id: "missing-id" },
          },
        },
        404,
      ),
    );
    const client = createApiClient({ baseUrl: "http://127.0.0.1:3001/", fetchImpl: mockFetch });

    await expect(client.getProject("missing-id")).rejects.toMatchObject({
      name: "ApiError",
      code: "ERR_NOT_FOUND",
      message: "Project not found",
      status: 404,
      details: { id: "missing-id" },
    });
    expect(mockFetch).toHaveBeenCalledWith("http://127.0.0.1:3001/api/projects/missing-id", undefined);
  });

  it("falls back to HTTP status error for non-JSON error responses", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("Service unavailable", { status: 503, statusText: "Service Unavailable" }),
    );
    const client = createApiClient({ fetchImpl: mockFetch });

    try {
      await client.listProjects();
      throw new Error("Expected ApiError");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      if (error instanceof ApiError) {
        expect(error.code).toBe("ERR_HTTP_503");
        expect(error.status).toBe(503);
        expect(error.message).toBe("Service unavailable");
      }
    }
  });

  it("throws ApiError with ERR_INVALID_RESPONSE when payload violates schema", async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ id: "bad-project", name: "" }))
      .mockResolvedValueOnce(jsonResponse({ schemaVersion: "9.9.9", project: sampleProject }, 200))
      .mockResolvedValueOnce(
        jsonResponse([{ id: "p1", name: "Ok", description: null, unitSystem: "metric", createdAt: "2026-12-30T00:00:00.000Z", updatedAt: "2026-12-30T00:00:00.000Z" }]),
      );
    const client = createApiClient({ fetchImpl: mockFetch });

    await expect(client.getProject("bad-project")).rejects.toMatchObject({
      code: "ERR_INVALID_RESPONSE",
      status: 200,
    });
    await expect(client.exportProject("proj-rect-01")).rejects.toMatchObject({
      code: "ERR_INVALID_RESPONSE",
      status: 200,
    });
    await expect(client.listProjects()).resolves.toHaveLength(1);
  });

  it("lists, gets, and updates scenarios with URL encoding and schema validation", async () => {
    const baseScenario = sampleScenarios[0];
    if (!baseScenario) {
      throw new Error("Missing sample scenario");
    }
    const renamedScenario = { ...baseScenario, name: "Edited Base", assumptions: ["Measured"] };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([baseScenario]))
      .mockResolvedValueOnce(jsonResponse(baseScenario))
      .mockResolvedValueOnce(jsonResponse(renamedScenario))
      .mockResolvedValueOnce(jsonResponse({ not: "an-array" }))
      .mockResolvedValueOnce(jsonResponse({ ...baseScenario, id: "" }));

    const listed = await listScenarios("proj/one");
    expect(listed).toEqual([baseScenario]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/projects/proj%2Fone/scenarios");

    const fetched = await getScenario("proj/one", "scen/base 1");
    expect(fetched).toEqual(baseScenario);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "/api/projects/proj%2Fone/scenarios/scen%2Fbase%201",
    );

    const updated = await updateScenario(baseScenario.projectId, baseScenario.id, {
      name: "Edited Base",
      snapshot: baseScenario.snapshot,
      assumptions: ["Measured"],
    });
    expect(updated).toEqual(renamedScenario);
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      `/api/projects/${baseScenario.projectId}/scenarios/${baseScenario.id}`,
    );
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
    });

    await expect(listScenarios(baseScenario.projectId)).rejects.toMatchObject({
      code: "ERR_INVALID_RESPONSE",
      status: 200,
    });
    await expect(getScenario(baseScenario.projectId, baseScenario.id)).rejects.toMatchObject({
      code: "ERR_INVALID_RESPONSE",
      status: 200,
    });
  });

  it("handles floor-plan list, upload, file URL, calibration, extraction, and delete", async () => {
    const baseAsset = {
      id: "plan-1",
      floorId: "floor-ground",
      fileName: "ground.png",
      mimeType: "image/png" as const,
      widthPx: 1000,
      heightPx: 800,
      storageKey: "projects/p1/ground.png",
      opacity: 0.65,
      locked: false,
      calibration: null,
    };
    const calibratedAsset = {
      ...baseAsset,
      calibration: {
        pixelA: { u: 0, v: 0 },
        pixelB: { u: 200, v: 0 },
        knownDistanceMeters: 4,
        metersPerPixel: 0.02,
        originPixel: { u: 0, v: 0 },
        calibratedAt: "2026-12-30T00:00:00.000Z",
      },
    };
    const sampleWall = sampleScenarios[0]?.snapshot.walls[0];
    if (!sampleWall) {
      throw new Error("Missing sample wall");
    }
    const inferredWall = {
      ...sampleWall,
      id: "wall-inf-1",
      openings: [],
      measurement: {
        sourceType: "inferred" as const,
        verifiedByUser: false,
        updatedAt: "2026-12-30T00:00:00.000Z",
      },
    };
    const extraction = {
      extractorName: "StubPlanExtractor",
      candidates: {
        walls: [inferredWall],
        rooms: [],
        warnings: ["Verify dimensions on site"],
        confidenceNotes: ["Stub output"],
      },
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([baseAsset]))
      .mockResolvedValueOnce(jsonResponse(baseAsset, 201))
      .mockResolvedValueOnce(jsonResponse(calibratedAsset))
      .mockResolvedValueOnce(jsonResponse(extraction))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ extractorName: "Bad", candidates: { walls: "nope", rooms: [] } }));

    expect(getFloorPlanFileUrl("proj/1", "asset/2")).toBe(
      "/api/projects/proj%2F1/floor-plans/asset%2F2/file",
    );

    const list = await listFloorPlans("proj/1");
    expect(list).toEqual([baseAsset]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/projects/proj%2F1/floor-plans");

    const uploaded = await uploadFloorPlan("proj/1", {
      floorId: "floor-ground",
      fileName: "ground.png",
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
    });
    expect(uploaded).toEqual(baseAsset);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    const calibrated = await calibrateFloorPlan("proj/1", "plan-1", {
      pixelA: { u: 0, v: 0 },
      pixelB: { u: 200, v: 0 },
      knownDistanceMeters: 4,
      originPixel: { u: 0, v: 0 },
    });
    expect(calibrated.calibration?.metersPerPixel).toBeCloseTo(0.02, 6);
    expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/projects/proj%2F1/floor-plans/plan-1/calibration");
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({ method: "PATCH" });

    const extracted = await extractFloorPlanCandidates("proj/1", "plan-1");
    expect(extracted).toEqual(extraction);
    expect(fetchMock.mock.calls[3]?.[0]).toBe("/api/projects/proj%2F1/floor-plans/plan-1/extract");
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({ method: "POST" });

    await expect(deleteFloorPlan("proj/1", "plan-1")).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[4]?.[1]).toMatchObject({ method: "DELETE" });

    await expect(extractFloorPlanCandidates("proj/1", "plan-1")).rejects.toMatchObject({
      code: "ERR_INVALID_RESPONSE",
      status: 200,
    });
  });

  it("handles scenario draft creation, operations, diff, approve, and discard", async () => {
    const baseScenario = sampleScenarios[0];
    if (!baseScenario) {
      throw new Error("Missing sample scenario");
    }
    const draftScenario = {
      ...baseScenario,
      id: "scen-draft-1",
      name: "Pergola Option",
      baseScenarioId: baseScenario.id,
      status: "draft" as const,
    };
    const addedObject = {
      id: "obj-pergola-1",
      floorId: baseScenario.snapshot.floors[0]?.id ?? "floor-ground",
      parentAreaId: null,
      name: "Pergola",
      category: "pergola" as const,
      geometryType: "pergola_frame" as const,
      position: { x: 2, y: 0, z: 1.5 },
      rotationDeg: 0,
      dimensions: { width: 3, height: 2.5, depth: 2.5 },
      castsShadow: true,
      status: "proposed" as const,
      measurement: {
        sourceType: "assumed" as const,
        verifiedByUser: false,
        updatedAt: "2026-12-30T00:00:00.000Z",
      },
    };
    const updatedDraft = {
      ...draftScenario,
      snapshot: {
        ...draftScenario.snapshot,
        objects: [addedObject],
      },
      operations: [{ type: "ADD_OBJECT" as const, object: addedObject }],
    };
    const diffPayload = {
      added: [addedObject],
      removed: [],
      modified: [],
    };
    const approvalPayload = {
      approvedScenarioId: draftScenario.id,
      archivedScenarioId: baseScenario.id,
      status: "approved" as const,
      approvedAt: "2026-12-30T01:00:00.000Z",
    };
    const discardPayload = {
      discardedScenarioId: draftScenario.id,
      status: "archived" as const,
      activeScenarioId: baseScenario.id,
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(draftScenario, 201))
      .mockResolvedValueOnce(jsonResponse(updatedDraft))
      .mockResolvedValueOnce(jsonResponse(diffPayload))
      .mockResolvedValueOnce(jsonResponse(approvalPayload))
      .mockResolvedValueOnce(jsonResponse(discardPayload))
      .mockResolvedValueOnce(jsonResponse({ discardedScenarioId: "", status: "draft" }));

    const created = await createScenarioDraft("proj/1", {
      name: "Pergola Option",
      baseScenarioId: baseScenario.id,
    });
    expect(created).toEqual(draftScenario);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/projects/proj%2F1/scenarios");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });

    const operated = await applyScenarioOperation("proj/1", "scen/draft 1", {
      type: "ADD_OBJECT",
      object: addedObject,
    });
    expect(operated).toEqual(updatedDraft);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "/api/projects/proj%2F1/scenarios/scen%2Fdraft%201/operations",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });

    const diff = await getScenarioDiff("proj/1", "scen-draft-1");
    expect(diff).toEqual(diffPayload);
    expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/projects/proj%2F1/scenarios/scen-draft-1/diff");

    const approved = await approveScenario("proj/1", "scen-draft-1");
    expect(approved).toEqual(approvalPayload);
    expect(fetchMock.mock.calls[3]?.[0]).toBe(
      "/api/projects/proj%2F1/scenarios/scen-draft-1/approve",
    );
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({ method: "POST" });

    const discarded = await discardScenario("proj/1", "scen-draft-1");
    expect(discarded).toEqual(discardPayload);
    expect(fetchMock.mock.calls[4]?.[0]).toBe(
      "/api/projects/proj%2F1/scenarios/scen-draft-1/discard",
    );
    expect(fetchMock.mock.calls[4]?.[1]).toMatchObject({ method: "POST" });

    await expect(discardScenario("proj/1", "scen-draft-1")).rejects.toMatchObject({
      code: "ERR_INVALID_RESPONSE",
      status: 200,
    });
  });

  it("sends assistant chat requests, validates toolCallLog, and preserves ERR_PRIVACY_BLOCKED", async () => {
    const validResponse = {
      reply: "Created a pergola draft scenario for review.",
      toolCallLog: [
        {
          id: "tc-1",
          toolName: "create_scenario_draft",
          arguments: { name: "Pergola Concept" },
          result: {
            ok: true,
            toolName: "create_scenario_draft",
            data: { scenarioId: "scen-draft-9" },
            warnings: ["Verify setback"],
            errors: [],
          },
          timestamp: "2026-12-30T12:00:00.000Z",
        },
      ],
      createdDraftScenarioId: "scen-draft-9",
      assumptions: ["Assumed 3.0 m x 2.5 m pergola footprint"],
      turnsUsed: 2,
      providerName: "FakeAssistantProvider",
      isRemote: false,
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(validResponse))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: "ERR_PRIVACY_BLOCKED",
              message: "Remote AI calls are disabled unless allowRemoteAi is true.",
            },
          },
          403,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ reply: "missing fields" }));

    const result = await sendAssistantChat("proj/alpha", {
      message: "Add a pergola draft",
      history: [{ role: "user", content: "Summarize the project" }],
      allowRemoteAi: false,
      provider: "fake",
    });
    expect(result).toEqual(validResponse);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/projects/proj%2Falpha/assistant/chat");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      message: "Add a pergola draft",
      history: [{ role: "user", content: "Summarize the project" }],
      allowRemoteAi: false,
      provider: "fake",
    });

    await expect(
      sendAssistantChat("proj/alpha", {
        message: "Use Gemini",
        allowRemoteAi: false,
        provider: "gemini",
      }),
    ).rejects.toMatchObject({
      name: "ApiError",
      code: "ERR_PRIVACY_BLOCKED",
      status: 403,
    });

    await expect(
      sendAssistantChat("proj/alpha", { message: "Broken payload" }),
    ).rejects.toMatchObject({
      code: "ERR_INVALID_RESPONSE",
      status: 200,
    });
  });
});
