/** @vitest-environment jsdom */
import { applyOperation, computeSnapshotDiff } from "@hometwin/geometry-core";
import { GeometryTypeSchema, type Project, type Scenario } from "@hometwin/shared-schemas";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultProjectDraft } from "../shared/workspaceModel";
import { WorkspaceShell, type WorkspaceApiClient } from "./WorkspaceShell";

vi.mock("../three", () => ({
  SceneRoot: ({
    floor,
    selectedEntity,
    preferWebGPU = false,
    ghostObjects,
    sunSlot,
    alignmentSlot,
  }: {
    floor: { rooms: unknown[]; walls: unknown[]; objects: unknown[] };
    selectedEntity: { kind: string; id: string } | null;
    preferWebGPU?: boolean;
    ghostObjects?: { existing: unknown[]; proposed: unknown[] };
    sunSlot?: ReactNode;
    alignmentSlot?: ReactNode;
  }) => (
    <div
      data-testid="scene-root-mock"
      data-selected={selectedEntity ? `${selectedEntity.kind}:${selectedEntity.id}` : "none"}
      data-prefer-webgpu={String(preferWebGPU)}
      data-ghost-existing={ghostObjects?.existing.length ?? 0}
      data-ghost-proposed={ghostObjects?.proposed.length ?? 0}
      data-has-sun={sunSlot ? "true" : "false"}
      data-has-alignment={alignmentSlot ? "true" : "false"}
    >
      3D:{floor.rooms.length}r/{floor.walls.length}w/{floor.objects.length}o
      {sunSlot}
      {alignmentSlot}
    </div>
  ),
  SunRig: ({
    sunVector3D,
    isDaylight,
    elevationDeg,
  }: {
    sunVector3D: { x: number; y: number; z: number };
    isDaylight: boolean;
    elevationDeg?: number;
  }) => (
    <div
      data-testid="sun-rig-mock"
      data-daylight={String(isDaylight)}
      data-sun-x={sunVector3D.x.toFixed(4)}
      data-sun-y={sunVector3D.y.toFixed(4)}
      data-sun-z={sunVector3D.z.toFixed(4)}
      data-elevation={elevationDeg !== undefined ? elevationDeg.toFixed(2) : ""}
    />
  ),
  AlignmentOverlay: ({
    layer,
  }: {
    layer: { id: string; pointCloud?: { pointCount: number } } | null;
  }) =>
    layer?.pointCloud ? (
      <div
        data-testid="alignment-overlay-mock"
        data-point-count={layer.pointCloud.pointCount}
      />
    ) : null,
  loadGlbModel: vi.fn(),
}));

function makeMockApi() {
  const draft = createDefaultProjectDraft("Studio Draft", "metric", "2026-12-30T00:00:00.000Z");
  let storedProject: Project = draft.project;
  let storedScenarios: Scenario[] = [draft.scenarios[0] as Scenario];

  const getStoredScenario = (scenarioId?: string): Scenario => {
    const found = scenarioId
      ? storedScenarios.find((s) => s.id === scenarioId)
      : storedScenarios.find((s) => s.id === storedProject.activeScenarioId) ?? storedScenarios[0];
    if (!found) {
      throw new Error(`Scenario "${scenarioId ?? "active"}" not found`);
    }
    return found;
  };

  const api: WorkspaceApiClient = {
    getHealth: vi.fn(async () => ({
      status: "ok" as const,
      service: "@hometwin/backend",
      schemaVersion: "1.0.0",
      timestamp: "2026-12-30T00:00:00.000Z",
    })),
    listProjects: vi.fn(async () => []),
    getProject: vi.fn(async () => storedProject),
    createProject: vi.fn(async (input) => {
      storedProject = {
        ...draft.project,
        name: input.name,
        displayUnitSystem: input.displayUnitSystem ?? "metric",
      };
      return storedProject;
    }),
    updateProject: vi.fn(async (_id, patch) => {
      storedProject = { ...storedProject, ...patch, updatedAt: new Date().toISOString() };
      return storedProject;
    }),
    exportProject: vi.fn(async () => ({
      schemaVersion: "1.0.0" as const,
      exportedAt: "2026-12-30T00:00:00.000Z",
      project: storedProject,
      scenarios: storedScenarios,
    })),
    importProject: vi.fn(async (envelope) => ({
      project: envelope.project,
      scenarios: envelope.scenarios,
    })),
    listScenarios: vi.fn(async () => storedScenarios),
    updateScenario: vi.fn(async (_projectId, scenarioId, patch) => {
      const target = getStoredScenario(scenarioId);
      const updated: Scenario = {
        ...target,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.snapshot !== undefined ? { snapshot: patch.snapshot } : {}),
        ...(patch.assumptions !== undefined ? { assumptions: patch.assumptions } : {}),
        updatedAt: new Date().toISOString(),
      };
      storedScenarios = storedScenarios.map((s) => (s.id === scenarioId ? updated : s));
      return updated;
    }),
    createScenarioDraft: vi.fn(async (_projectId, input) => {
      const source = getStoredScenario(input.baseScenarioId);
      const nowIso = new Date().toISOString();
      const draftScenario: Scenario = {
        id: `draft-${storedScenarios.length}`,
        projectId: storedProject.id,
        name: input.name,
        ...(input.description !== undefined ? { description: input.description } : {}),
        baseScenarioId: source.id,
        status: "draft",
        snapshot: structuredClone(source.snapshot),
        operations: [],
        assumptions: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      storedScenarios = [...storedScenarios, draftScenario];
      return draftScenario;
    }),
    applyScenarioOperation: vi.fn(async (_projectId, scenarioId, op) => {
      const target = getStoredScenario(scenarioId);
      const updated: Scenario = {
        ...target,
        snapshot: applyOperation(target.snapshot, op),
        operations: [...target.operations, op],
        updatedAt: new Date().toISOString(),
      };
      storedScenarios = storedScenarios.map((s) => (s.id === scenarioId ? updated : s));
      return updated;
    }),
    getScenarioDiff: vi.fn(async (_projectId, scenarioId) => {
      const target = getStoredScenario(scenarioId);
      const base = target.baseScenarioId ? getStoredScenario(target.baseScenarioId) : getStoredScenario();
      return computeSnapshotDiff(base.snapshot, target.snapshot);
    }),
    approveScenario: vi.fn(async (_projectId, scenarioId) => {
      const target = getStoredScenario(scenarioId);
      const prior = storedScenarios.find((s) => s.id !== scenarioId && (s.status === "base" || s.status === "approved"));
      const approvedAt = new Date().toISOString();
      storedScenarios = storedScenarios.map((s) => {
        if (s.id === scenarioId) return { ...s, status: "approved" as const, updatedAt: approvedAt };
        if (prior && s.id === prior.id) return { ...s, status: "archived" as const, updatedAt: approvedAt };
        return s;
      });
      storedProject = { ...storedProject, activeScenarioId: scenarioId, updatedAt: approvedAt };
      return {
        approvedScenarioId: scenarioId,
        archivedScenarioId: prior?.id ?? target.id,
        status: "approved" as const,
        approvedAt,
      };
    }),
    discardScenario: vi.fn(async (_projectId, scenarioId) => {
      const target = getStoredScenario(scenarioId);
      const fallbackId = target.baseScenarioId ?? storedScenarios.find((s) => s.status === "base" || s.status === "approved")?.id ?? target.id;
      storedScenarios = storedScenarios.map((s) =>
        s.id === scenarioId ? { ...s, status: "archived" as const, updatedAt: new Date().toISOString() } : s,
      );
      storedProject = { ...storedProject, activeScenarioId: fallbackId };
      return {
        discardedScenarioId: scenarioId,
        status: "archived" as const,
        activeScenarioId: fallbackId,
      };
    }),
    getFloorPlanFileUrl: vi.fn((projectId, assetId) => `/api/projects/${projectId}/floor-plans/${assetId}/file`),
    listFloorPlans: vi.fn(async () => []),
    uploadFloorPlan: vi.fn(async (_projectId, input) => ({
      id: "plan-mock-1",
      floorId: input.floorId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      widthPx: 800,
      heightPx: 600,
      storageKey: "projects/mock/plan.png",
      opacity: 0.65,
      locked: false,
      calibration: null,
    })),
    calibrateFloorPlan: vi.fn(async (_projectId, assetId, input) => ({
      id: assetId,
      floorId: getStoredScenario().snapshot.floors[0]?.id ?? "floor-1",
      fileName: "plan.png",
      mimeType: "image/png" as const,
      widthPx: 800,
      heightPx: 600,
      storageKey: "projects/mock/plan.png",
      opacity: 0.65,
      locked: false,
      calibration: {
        pixelA: input.pixelA,
        pixelB: input.pixelB,
        knownDistanceMeters: input.knownDistanceMeters,
        metersPerPixel:
          input.knownDistanceMeters /
          Math.hypot(input.pixelB.u - input.pixelA.u, input.pixelB.v - input.pixelA.v),
        originPixel: input.originPixel ?? { u: 0, v: 0 },
        calibratedAt: "2026-12-30T00:00:00.000Z",
      },
    })),
    extractFloorPlanCandidates: vi.fn(async () => ({
      extractorName: "StubPlanExtractor",
      candidates: { walls: [], rooms: [], warnings: [], confidenceNotes: [] },
    })),
    deleteFloorPlan: vi.fn(async () => undefined),
    sendAssistantChat: vi.fn(async () => {
      const base = getStoredScenario();
      const nowIso = "2026-12-30T12:00:00.000Z";
      const aiDraft: Scenario = {
        id: "draft-ai-1",
        projectId: storedProject.id,
        name: "AI Pergola Proposal",
        baseScenarioId: base.id,
        status: "draft",
        snapshot: structuredClone(base.snapshot),
        operations: [],
        assumptions: ["Assumed 3.0 m x 2.5 m footprint"],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      storedScenarios = [...storedScenarios.filter((s) => s.id !== aiDraft.id), aiDraft];
      return {
        reply: "Drafted an AI Pergola Proposal scenario.",
        toolCallLog: [
          {
            id: "tc-ai-1",
            toolName: "create_scenario_draft",
            arguments: { name: "AI Pergola Proposal" },
            result: {
              ok: true,
              toolName: "create_scenario_draft",
              data: { scenarioId: aiDraft.id },
              warnings: [],
              errors: [],
            },
            timestamp: nowIso,
          },
        ],
        createdDraftScenarioId: aiDraft.id,
        assumptions: ["Assumed 3.0 m x 2.5 m footprint"],
        turnsUsed: 1,
        providerName: "FakeAssistantProvider",
        isRemote: false,
      };
    }),
  };

  return { api, getScenario: () => getStoredScenario() };
}

describe("WorkspaceShell", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("goes from empty state to project creation, 4-wall room, door, object, and autosave", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    expect(await screen.findByText("Welcome to HomeTwin")).toBeTruthy();
    expect(screen.getByText("API Online")).toBeTruthy();

    const nameInput = screen.getByLabelText("New project name");
    fireEvent.change(nameInput, { target: { value: "My Test House" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));

    const hierarchy = await screen.findByRole("complementary", { name: "Scene hierarchy" });
    expect(api.createProject).toHaveBeenCalledWith({
      name: "My Test House",
      displayUnitSystem: "metric",
    });

    // Add 4-wall room
    fireEvent.click(within(hierarchy).getByRole("button", { name: "Add 4-Wall Room" }));
    expect(within(hierarchy).getByText("Rooms (1)")).toBeTruthy();
    expect(within(hierarchy).getByText("Walls (4)")).toBeTruthy();

    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    expect(within(inspector).getByText("12.00 m²")).toBeTruthy();
    expect(within(inspector).getByText("14.00 m")).toBeTruthy();

    // Select first wall and verify 3D viewport selection stays synchronized
    const wallButtons = within(within(hierarchy).getByRole("region", { name: "Walls" })).getAllByRole("button");
    const firstWallBtn = wallButtons[0];
    expect(firstWallBtn).toBeDefined();
    if (!firstWallBtn) return;
    fireEvent.click(firstWallBtn);
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-selected")).toMatch(/^wall:/);

    // Add a door opening
    fireEvent.click(within(inspector).getByRole("button", { name: "Add Opening" }));
    expect(within(inspector).getByText("Openings (1)")).toBeTruthy();

    // Attempting to add an overlapping door displays a clear alert error
    fireEvent.click(within(inspector).getByRole("button", { name: "Add Opening" }));
    expect(within(inspector).getByRole("alert").textContent).toContain("overlaps");

    // Add an object and verify all 9 geometry types are available
    fireEvent.click(within(hierarchy).getByRole("button", { name: "Add Object" }));
    expect(within(hierarchy).getByText("Objects (1)")).toBeTruthy();
    const geoSelect = within(inspector).getByLabelText("Geometry type") as HTMLSelectElement;
    const optionValues = Array.from(geoSelect.options).map((o) => o.value);
    expect(optionValues).toEqual(GeometryTypeSchema.options);

    // Verify 3D viewport received the live synchronized counts
    expect(screen.getByTestId("scene-root-mock").textContent).toBe("3D:1r/4w/1o");

    // Debounced autosave persists the snapshot to updateScenario
    await waitFor(
      () => {
        expect(api.updateScenario).toHaveBeenCalledTimes(1);
      },
      { timeout: 1500 },
    );

    const saveCall = vi.mocked(api.updateScenario).mock.calls[0];
    const savedSnapshot = saveCall?.[2].snapshot;
    expect(savedSnapshot?.rooms).toHaveLength(1);
    expect(savedSnapshot?.walls).toHaveLength(4);
    expect(savedSnapshot?.walls.some((w) => w.openings.length === 1 && w.openings[0]?.type === "door")).toBe(true);
    expect(savedSnapshot?.objects).toHaveLength(1);
    await waitFor(() => {
      expect(screen.getByText("Saved")).toBeTruthy();
    });
  });

  it("toggles unit system and saves project metadata via debounced updateProject", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    await screen.findByRole("complementary", { name: "Scene hierarchy" });

    fireEvent.click(screen.getByRole("button", { name: "Imperial" }));
    expect(screen.getByText("Unsaved changes")).toBeTruthy();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 480));
    });

    expect(api.updateProject).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ displayUnitSystem: "imperial" }),
      expect.any(AbortSignal),
    );
  });

  it("runs draft create, add object, ghost overlay, undo/redo, diff, discard, archived read-only, and approve flow", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    const hierarchy = await screen.findByRole("complementary", { name: "Scene hierarchy" });

    // Create draft and add an object
    fireEvent.click(screen.getByRole("button", { name: "New Draft" }));
    fireEvent.change(screen.getByLabelText("Draft name"), { target: { value: "Pergola Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Draft" }));
    await waitFor(() => {
      expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Draft");
    });

    fireEvent.click(within(hierarchy).getByRole("button", { name: "Add Object" }));
    expect(within(hierarchy).getByText("Objects (1)")).toBeTruthy();
    expect(screen.getByTestId("ghost-layer-proposed")).toBeTruthy();
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-ghost-proposed")).toBe("1");

    // Undo and redo update both viewports and send operations
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(within(hierarchy).getByText("Objects (0)")).toBeTruthy();
    expect(screen.queryByTestId("ghost-layer-proposed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(within(hierarchy).getByText("Objects (1)")).toBeTruthy();
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-ghost-proposed")).toBe("1");

    // Inspect diff drawer
    fireEvent.click(screen.getByRole("button", { name: "Compare / Diff" }));
    const dialog = await screen.findByRole("dialog", { name: "Scenario Diff" });
    await waitFor(() => {
      expect(api.getScenarioDiff).toHaveBeenCalledTimes(1);
    });
    expect(within(dialog).getByText("Added (1)")).toBeTruthy();
    expect(within(dialog).getByText("+ Object 1")).toBeTruthy();

    // Discard draft returns to base with 0 objects and archives the draft as read-only
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => {
      expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Base");
    });
    expect(within(hierarchy).getByText("Objects (0)")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Active scenario"), { target: { value: "draft-1" } });
    await waitFor(() => {
      expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Archived (Read-only)");
    });
    expect(screen.getByTestId("scenario-readonly-notice").textContent).toContain("Archived (Read-only)");
    expect(within(hierarchy).getByRole("button", { name: "Add Object" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Draw Wall" }).hasAttribute("disabled")).toBe(true);

    // Create a second draft, add an object, and approve it
    fireEvent.click(screen.getByRole("button", { name: "New Draft" }));
    fireEvent.change(screen.getByLabelText("Draft name"), { target: { value: "Approved Option" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Draft" }));
    await waitFor(() => {
      expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Draft");
    });
    fireEvent.click(within(hierarchy).getByRole("button", { name: "Add Object" }));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Approved");
    });
    expect(within(hierarchy).getByText("Objects (1)")).toBeTruthy();
    expect(api.applyScenarioOperation).toHaveBeenCalled();
    expect(api.discardScenario).toHaveBeenCalledTimes(1);
    expect(api.approveScenario).toHaveBeenCalledTimes(1);
  });

  it("opens AssistantDrawer, runs chat to create a draft, reloads scenarios, and opens ScenarioDiffDrawer", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    await screen.findByRole("complementary", { name: "Scene hierarchy" });

    const assistantToggle = screen.getByRole("button", { name: "Assistant" });
    expect(assistantToggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(assistantToggle);
    expect(assistantToggle.getAttribute("aria-pressed")).toBe("true");

    const assistant = screen.getByRole("complementary", { name: "AI Assistant" });
    fireEvent.change(within(assistant).getByLabelText("Assistant prompt"), {
      target: { value: "Propose a pergola draft" },
    });
    fireEvent.click(within(assistant).getByRole("button", { name: "Send" }));

    expect(await within(assistant).findByText("Drafted an AI Pergola Proposal scenario.")).toBeTruthy();
    const listScenariosCallsBefore = vi.mocked(api.listScenarios).mock.calls.length;

    fireEvent.click(within(assistant).getByRole("button", { name: "Inspect Scenario Diff" }));

    const dialog = await screen.findByRole("dialog", { name: "Scenario Diff" });
    expect(vi.mocked(api.listScenarios).mock.calls.length).toBe(listScenariosCallsBefore + 1);
    expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Draft");
    expect(within(dialog).getByText(/AI Pergola Proposal/)).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "AI Assistant" })).toBeNull();
  });

  it("switches to Sun Study tab, displays disclaimer, edits and autosaves location, scrubs time, and drives SunRig slot", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    await screen.findByRole("complementary", { name: "Scene hierarchy" });

    fireEvent.click(screen.getByRole("tab", { name: "Sun Study" }));
    const sunAside = screen.getByRole("complementary", { name: "Sun study manager" });

    // Disclaimer is visibly rendered and default date/time are set to 2026-06-21 12:00
    expect(within(sunAside).getByRole("note", { name: "Shadow preview disclaimer" }).textContent).toContain(
      "Geometric shadow preview only",
    );
    expect((within(sunAside).getByLabelText("Date") as HTMLInputElement).value).toBe("2026-06-21");
    expect(within(sunAside).getByTestId("sun-local-time").textContent).toBe("12:00");
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-has-sun")).toBe("false");
    expect(screen.queryByTestId("sun-rig-mock")).toBeNull();

    // Enter coordinates + timezone and save location
    fireEvent.change(within(sunAside).getByLabelText("Latitude"), { target: { value: "6.848" } });
    fireEvent.change(within(sunAside).getByLabelText("Longitude"), { target: { value: "79.9265" } });
    fireEvent.change(within(sunAside).getByLabelText("IANA Timezone"), {
      target: { value: "Asia/Colombo" },
    });
    fireEvent.change(within(sunAside).getByLabelText("Site Label (optional)"), {
      target: { value: "Backyard" },
    });
    fireEvent.click(within(sunAside).getByRole("button", { name: "Save Location" }));

    expect(screen.getByTestId("scene-root-mock").getAttribute("data-has-sun")).toBe("true");
    const noonRig = screen.getByTestId("sun-rig-mock");
    expect(noonRig.getAttribute("data-daylight")).toBe("true");
    const noonSunX = noonRig.getAttribute("data-sun-x");
    expect(within(sunAside).getByTestId("sun-azimuth").textContent).not.toBe("—");

    // Scrub time to 07:00 and confirm solar vector updates
    const timeSlider = within(sunAside).getByLabelText("Local Time");
    fireEvent.change(timeSlider, { target: { value: "420" } });
    expect(within(sunAside).getByTestId("sun-local-time").textContent).toBe("07:00");
    expect(screen.getByTestId("sun-rig-mock").getAttribute("data-sun-x")).not.toBe(noonSunX);

    // Scrub to 19:30 (below horizon) and verify SunRig dims to night mode
    fireEvent.change(timeSlider, { target: { value: "1170" } });
    expect(within(sunAside).getByTestId("sun-local-time").textContent).toBe("19:30");
    expect(screen.getByTestId("sun-rig-mock").getAttribute("data-daylight")).toBe("false");
    expect(within(sunAside).getByText("Below Horizon")).toBeTruthy();

    // Debounced autosave persists location via updateProject
    await waitFor(
      () => {
        expect(api.updateProject).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            location: {
              latitude: 6.848,
              longitude: 79.9265,
              ianaTimezone: "Asia/Colombo",
              label: "Backyard",
            },
          }),
          expect.any(AbortSignal),
        );
      },
      { timeout: 1500 },
    );

    // Cross-tab persistence toggle controls whether SunRig stays mounted on Model tab
    fireEvent.click(screen.getByRole("tab", { name: "Model" }));
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-has-sun")).toBe("false");

    fireEvent.click(screen.getByRole("tab", { name: "Sun Study" }));
    const keepToggle = screen.getByLabelText("Keep sun lighting on across tabs");
    fireEvent.click(keepToggle);
    fireEvent.click(screen.getByRole("tab", { name: "Model" }));
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-has-sun")).toBe("true");
  });

  it("switches view mode to Materials, renders wall/room quantities, and switches to Board Cut List tab", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    const hierarchy = await screen.findByRole("complementary", { name: "Scene hierarchy" });

    fireEvent.click(within(hierarchy).getByRole("button", { name: "Add 4-Wall Room" }));

    const materialsBtn = within(screen.getByRole("group", { name: "View mode" })).getByRole("button", {
      name: "Materials",
    });
    fireEvent.click(materialsBtn);

    expect(materialsBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("scene-root-mock")).toBeNull();

    const materials = screen.getByRole("region", { name: "Materials and Cut List" });
    expect(within(materials).getByText("4 walls · 1 room")).toBeTruthy();
    expect(within(materials).getByTestId("quantity-wall-paint").textContent).toContain("L");
    expect(within(materials).getByTestId("quantity-floor-area").textContent).toContain("m²");
    expect(within(materials).getByTestId("quantity-perimeter").textContent).toContain("m");

    fireEvent.click(within(materials).getByRole("tab", { name: "Board Cut List" }));
    const cutListPanel = within(materials).getByRole("tabpanel", { name: "Board Cut List" });
    expect(within(cutListPanel).getByLabelText("Stock lengths (m, comma-separated)")).toBeTruthy();
    expect(within(cutListPanel).getByRole("button", { name: "Add Cut Row" })).toBeTruthy();
    expect(within(cutListPanel).queryByTestId("cut-list-error")).toBeNull();
  });

  it("switches to Align tab, loads an ASCII PLY point cloud into AlignmentOverlay, and clears it", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    await screen.findByRole("complementary", { name: "Scene hierarchy" });

    expect(screen.getByTestId("scene-root-mock").getAttribute("data-has-alignment")).toBe("false");

    fireEvent.click(screen.getByRole("tab", { name: "Align" }));
    const alignAside = screen.getByRole("complementary", { name: "Alignment manager" });
    expect(within(alignAside).getByRole("note", { name: "Alignment safety notice" }).textContent).toContain(
      "Reference alignment only",
    );

    const plyContent = [
      "ply",
      "format ascii 1.0",
      "element vertex 2",
      "property float x",
      "property float y",
      "property float z",
      "end_header",
      "0 0 0",
      "2 1 3",
    ].join("\n");
    const plyFile = new File([plyContent], "scan.ply", { type: "text/plain" });
    fireEvent.change(within(alignAside).getByLabelText("Point Cloud (.ply / .obj, ASCII)"), {
      target: { files: [plyFile] },
    });

    await waitFor(() => {
      expect(screen.getByTestId("scene-root-mock").getAttribute("data-has-alignment")).toBe("true");
    });
    expect(screen.getByTestId("alignment-overlay-mock").getAttribute("data-point-count")).toBe("2");

    fireEvent.click(within(alignAside).getByRole("button", { name: "Clear Reference" }));
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-has-alignment")).toBe("false");
  });

  it("toggles opt-in WebGPU renderer with aria-pressed and shows optional glTF attach note on objects", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    const hierarchy = await screen.findByRole("complementary", { name: "Scene hierarchy" });

    const webgpuBtn = screen.getByRole("button", { name: "WebGPU" });
    expect(webgpuBtn.getAttribute("aria-pressed")).toBe("false");
    expect(webgpuBtn.getAttribute("title")).toBe("Opt-in WebGPU renderer (auto-falls back to WebGL2)");
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-prefer-webgpu")).toBe("false");

    fireEvent.click(webgpuBtn);
    expect(webgpuBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-prefer-webgpu")).toBe("true");

    fireEvent.click(within(hierarchy).getByRole("button", { name: "Add Object" }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const gltfSection = within(inspector).getByRole("region", { name: "Visual model preview" });
    expect(within(gltfSection).getByLabelText("Visual Model (.glb/.gltf)")).toBeTruthy();
    expect(within(gltfSection).getByRole("button", { name: "Clear Model" }).hasAttribute("disabled")).toBe(true);
    expect(gltfSection.textContent).toContain("Domain dimensions and collision bounds stay authoritative");
  });

  it("imports Farmhouse Extended sample and switches cleanly between 1st Floor and 2nd Floor", async () => {
    const { api } = makeMockApi();
    render(<WorkspaceShell apiClient={api} />);

    await screen.findByText("Welcome to HomeTwin");
    fireEvent.click(screen.getByRole("button", { name: "Import Farmhouse Extended" }));

    const hierarchy = await screen.findByRole("complementary", { name: "Scene hierarchy" });
    expect(within(hierarchy).getByRole("heading", { name: "1st Floor" })).toBeTruthy();
    expect(within(hierarchy).getByText("Rooms (9)")).toBeTruthy();
    expect(within(hierarchy).getByText("Walls (15)")).toBeTruthy();
    expect(within(hierarchy).getByText("Objects (15)")).toBeTruthy();
    expect(screen.getByTestId("scene-root-mock").textContent).toBe("3D:9r/15w/15o");

    // Select a 1st floor room, then switch to 2nd Floor and verify selection clears and counts update
    const roomsRegion = within(hierarchy).getByRole("region", { name: "Rooms" });
    fireEvent.click(within(roomsRegion).getByRole("button", { name: /Living Room/ }));
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-selected")).toBe("room:room-living");

    const floorSelect = within(hierarchy).getByLabelText("Active floor") as HTMLSelectElement;
    expect(Array.from(floorSelect.options).map((o) => o.text)).toEqual(["1st Floor", "2nd Floor"]);
    fireEvent.change(floorSelect, { target: { value: "floor-2" } });

    expect(within(hierarchy).getByRole("heading", { name: "2nd Floor" })).toBeTruthy();
    expect(within(hierarchy).getByText("Rooms (8)")).toBeTruthy();
    expect(within(hierarchy).getByText("Walls (15)")).toBeTruthy();
    expect(within(hierarchy).getByText("Objects (4)")).toBeTruthy();
    expect(screen.getByTestId("scene-root-mock").textContent).toBe("3D:8r/15w/4o");
    expect(screen.getByTestId("scene-root-mock").getAttribute("data-selected")).toBe("none");
  });
});
