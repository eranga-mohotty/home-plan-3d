/** @vitest-environment jsdom */
import { GeometryTypeSchema, type Project, type Scenario } from "@hometwin/shared-schemas";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultProjectDraft } from "../shared/workspaceModel";
import { WorkspaceShell, type WorkspaceApiClient } from "./WorkspaceShell";

vi.mock("../three", () => ({
  SceneRoot: ({
    floor,
    selectedEntity,
  }: {
    floor: { rooms: unknown[]; walls: unknown[]; objects: unknown[] };
    selectedEntity: { kind: string; id: string } | null;
  }) => (
    <div
      data-testid="scene-root-mock"
      data-selected={selectedEntity ? `${selectedEntity.kind}:${selectedEntity.id}` : "none"}
    >
      3D:{floor.rooms.length}r/{floor.walls.length}w/{floor.objects.length}o
    </div>
  ),
}));

function makeMockApi() {
  const draft = createDefaultProjectDraft("Studio Draft", "metric", "2026-12-30T00:00:00.000Z");
  let storedProject: Project = draft.project;
  let storedScenario: Scenario = draft.scenarios[0] as Scenario;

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
      scenarios: [storedScenario],
    })),
    importProject: vi.fn(async (envelope) => ({
      project: envelope.project,
      scenarios: envelope.scenarios,
    })),
    listScenarios: vi.fn(async () => [storedScenario]),
    updateScenario: vi.fn(async (_projectId, _scenarioId, patch) => {
      storedScenario = {
        ...storedScenario,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.snapshot !== undefined ? { snapshot: patch.snapshot } : {}),
        ...(patch.assumptions !== undefined ? { assumptions: patch.assumptions } : {}),
        updatedAt: new Date().toISOString(),
      };
      return storedScenario;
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
      floorId: storedScenario.snapshot.floors[0]?.id ?? "floor-1",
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
  };

  return { api, getScenario: () => storedScenario };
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
});
