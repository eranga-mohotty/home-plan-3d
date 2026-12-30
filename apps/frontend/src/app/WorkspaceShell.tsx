import {
  ProjectExportEnvelopeSchema,
  type FloorPlanReference,
  type MeasurementSourceType,
  type Opening,
  type PixelPoint,
  type Point2D,
  type Project,
  type RoomArea,
  type SceneObject,
  type UnitSystem,
  type Wall,
} from "@hometwin/shared-schemas";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import rawPoolPatio from "../../../../samples/pool-patio.hometwin.json";
import rawRectRoom from "../../../../samples/rect-room.hometwin.json";
import { PlanEditor2D } from "../features/editor-2d";
import {
  buildRoomViewData,
  computePlanBounds,
  type PlanFloorModel,
  type SelectedPlanEntity,
} from "../features/editor-2d/planEditorModel";
import {
  ExtractionReviewModal,
  fileToBase64,
  FloorPlanOverlay,
  FloorPlanPanel,
  mergeAcceptedCandidates,
  validateFloorPlanFile,
  worldPointToAssetPixel,
} from "../features/floorplan";
import {
  type ApiClient,
  type CalibrateFloorPlanInput,
  calibrateFloorPlan,
  createProject,
  deleteFloorPlan,
  exportProject,
  extractFloorPlanCandidates,
  type FloorPlanExtractionResult,
  getFloorPlanFileUrl,
  getHealth,
  getProject,
  importProject,
  listFloorPlans,
  listProjects,
  listScenarios,
  type ProjectSummary,
  updateProject,
  updateScenario,
  uploadFloorPlan,
} from "../shared/api";
import { type AutosaveStatus, useAutosave } from "../shared/useAutosave";
import {
  addOpeningToWall,
  addSceneObject,
  createFourWallSampleWalls,
  extractPlanFloor,
  getActiveScenario,
  type ProjectWorkspace,
  replacePlanFloor,
  updateEntityProvenance,
} from "../shared/workspaceModel";
import { SceneRoot } from "../three";
import { HierarchyPanel } from "./HierarchyPanel";
import { InspectorPanel } from "./InspectorPanel";
import "./WorkspaceShell.css";

type HealthState = "checking" | "online" | "offline";
type ViewMode = "2d" | "split" | "3d";
type LeftSidebarTab = "model" | "floorplan";
type SampleKey = "rect-room" | "pool-patio";

export type WorkspaceApiClient = Pick<
  ApiClient,
  | "getHealth"
  | "listProjects"
  | "getProject"
  | "createProject"
  | "updateProject"
  | "exportProject"
  | "importProject"
  | "listScenarios"
  | "updateScenario"
  | "getFloorPlanFileUrl"
  | "listFloorPlans"
  | "uploadFloorPlan"
  | "calibrateFloorPlan"
  | "extractFloorPlanCandidates"
  | "deleteFloorPlan"
>;

export interface WorkspaceShellProps {
  apiClient?: WorkspaceApiClient;
}

const DEFAULT_API_CLIENT: WorkspaceApiClient = {
  getHealth,
  listProjects,
  getProject,
  createProject,
  updateProject,
  exportProject,
  importProject,
  listScenarios,
  updateScenario,
  getFloorPlanFileUrl,
  listFloorPlans,
  uploadFloorPlan,
  calibrateFloorPlan,
  extractFloorPlanCandidates,
  deleteFloorPlan,
};

const AUTOSAVE_DELAY_MS = 400;

function toSummary(project: Project): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    description: null,
    unitSystem: project.displayUnitSystem,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function toFileSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "hometwin-project";
}

function parseSampleEnvelope(key: SampleKey) {
  const raw = key === "rect-room" ? rawRectRoom : rawPoolPatio;
  return ProjectExportEnvelopeSchema.parse(raw);
}

function combineSaveStatus(
  projectStatus: AutosaveStatus,
  scenarioStatus: AutosaveStatus,
): "saved" | "dirty" | "saving" | "error" {
  if (projectStatus === "error" || scenarioStatus === "error") return "error";
  if (projectStatus === "saving" || scenarioStatus === "saving") return "saving";
  if (projectStatus === "dirty" || scenarioStatus === "dirty") return "dirty";
  return "saved";
}

function triggerJsonDownload(fileName: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function WorkspaceShell({ apiClient }: WorkspaceShellProps) {
  const api = apiClient ?? DEFAULT_API_CLIENT;

  const [health, setHealth] = useState<HealthState>("checking");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [workspace, setWorkspace] = useState<ProjectWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [leftTab, setLeftTab] = useState<LeftSidebarTab>("model");
  const [selectedEntity, setSelectedEntity] = useState<SelectedPlanEntity | null>(null);
  const [newProjectName, setNewProjectName] = useState("My Home Project");

  const [floorPlans, setFloorPlans] = useState<FloorPlanReference[]>([]);
  const [activeFloorPlanId, setActiveFloorPlanId] = useState<string | null>(null);
  const [floorPlanOpacity, setFloorPlanOpacity] = useState(0.65);
  const [floorPlanLocked, setFloorPlanLocked] = useState(false);
  const [calibrationPickTarget, setCalibrationPickTarget] = useState<"A" | "B" | null>(null);
  const [draftPointA, setDraftPointA] = useState<PixelPoint | null>(null);
  const [draftPointB, setDraftPointB] = useState<PixelPoint | null>(null);
  const [floorPlanBusy, setFloorPlanBusy] = useState(false);
  const [floorPlanError, setFloorPlanError] = useState<string | null>(null);
  const [extractionResult, setExtractionResult] = useState<FloorPlanExtractionResult | null>(null);

  const activeRequestRef = useRef(0);

  const resetFloorPlanUi = useCallback((nextAssets: FloorPlanReference[] = []) => {
    setFloorPlans(nextAssets);
    const first = nextAssets[0] ?? null;
    setActiveFloorPlanId(first?.id ?? null);
    setFloorPlanOpacity(first?.opacity ?? 0.65);
    setFloorPlanLocked(first?.locked ?? false);
    setCalibrationPickTarget(null);
    setDraftPointA(null);
    setDraftPointB(null);
    setFloorPlanError(null);
    setExtractionResult(null);
  }, []);

  const refreshFloorPlans = useCallback(
    async (projectId: string, requestSeq: number, signal?: AbortSignal) => {
      try {
        const assets = await api.listFloorPlans(projectId, signal);
        if (signal?.aborted || requestSeq !== activeRequestRef.current) return;
        resetFloorPlanUi(assets);
      } catch (error) {
        if (signal?.aborted || requestSeq !== activeRequestRef.current) return;
        resetFloorPlanUi([]);
        setFloorPlanError(error instanceof Error ? error.message : "Failed to load floor plans.");
      }
    },
    [api, resetFloorPlanUi],
  );

  const loadProjectById = useCallback(
    async (projectId: string, signal?: AbortSignal): Promise<ProjectWorkspace> => {
      const [project, scenarios] = await Promise.all([
        api.getProject(projectId, signal),
        api.listScenarios(projectId, signal),
      ]);
      if (scenarios.length === 0) {
        throw new Error(`Project "${project.name}" has no scenarios.`);
      }
      const hasActive = scenarios.some((s) => s.id === project.activeScenarioId);
      const normalizedProject = hasActive
        ? project
        : { ...project, activeScenarioId: scenarios[0]?.id ?? project.activeScenarioId };
      return { project: normalizedProject, scenarios };
    },
    [api],
  );

  useEffect(() => {
    const controller = new AbortController();
    const requestSeq = ++activeRequestRef.current;

    async function bootstrap(): Promise<void> {
      try {
        await api.getHealth(controller.signal);
        if (!controller.signal.aborted) setHealth("online");
      } catch {
        if (!controller.signal.aborted) setHealth("offline");
      }

      try {
        const list = await api.listProjects(controller.signal);
        if (controller.signal.aborted || requestSeq !== activeRequestRef.current) return;
        setProjects(list);
        const first = list[0];
        if (first) {
          const loaded = await loadProjectById(first.id, controller.signal);
          if (controller.signal.aborted || requestSeq !== activeRequestRef.current) return;
          setWorkspace(loaded);
          setSelectedEntity(null);
          await refreshFloorPlans(loaded.project.id, requestSeq, controller.signal);
        }
      } catch (error) {
        if (!controller.signal.aborted && requestSeq === activeRequestRef.current) {
          setErrorMessage(error instanceof Error ? error.message : "Failed to load projects.");
        }
      } finally {
        if (!controller.signal.aborted && requestSeq === activeRequestRef.current) {
          setLoading(false);
        }
      }
    }

    void bootstrap();
    return () => controller.abort();
  }, [api, loadProjectById, refreshFloorPlans]);

  const activeScenario = useMemo(() => {
    if (!workspace) return null;
    try {
      return getActiveScenario(workspace);
    } catch {
      return null;
    }
  }, [workspace]);

  const activeFloor = useMemo(() => {
    if (!workspace || !activeScenario) return null;
    try {
      return extractPlanFloor(workspace);
    } catch {
      return null;
    }
  }, [activeScenario, workspace]);

  const projectMeta = useMemo(
    () =>
      workspace
        ? {
            name: workspace.project.name,
            displayUnitSystem: workspace.project.displayUnitSystem,
            northAngleDegrees: workspace.project.northAngleDegrees,
          }
        : null,
    [workspace],
  );

  const projectAutosave = useAutosave({
    value: projectMeta,
    delayMs: AUTOSAVE_DELAY_MS,
    enabled: workspace !== null && projectMeta !== null,
    resetKey: workspace?.project.id ?? "none",
    onSave: async (meta, signal) => {
      if (!workspace || !meta) return;
      const saved = await api.updateProject(workspace.project.id, meta, signal);
      setProjects((prev) => prev.map((p) => (p.id === saved.id ? toSummary(saved) : p)));
    },
  });

  const scenarioAutosave = useAutosave({
    value: activeScenario?.snapshot ?? null,
    delayMs: AUTOSAVE_DELAY_MS,
    enabled: workspace !== null && activeScenario !== null,
    resetKey: workspace && activeScenario ? `${workspace.project.id}:${activeScenario.id}` : "none",
    onSave: async (snapshot, signal) => {
      if (!workspace || !activeScenario || !snapshot) return;
      await api.updateScenario(workspace.project.id, activeScenario.id, { snapshot }, signal);
    },
  });

  const saveAllNow = useCallback(async () => {
    await Promise.all([projectAutosave.saveNow(), scenarioAutosave.saveNow()]);
  }, [projectAutosave, scenarioAutosave]);

  const combinedSave = combineSaveStatus(projectAutosave.status, scenarioAutosave.status);
  const saveError = projectAutosave.errorMessage ?? scenarioAutosave.errorMessage;
  const saveLabel =
    combinedSave === "error"
      ? "Save failed"
      : combinedSave === "saving"
        ? "Saving..."
        : combinedSave === "dirty"
          ? "Unsaved changes"
          : "Saved";

  const handleSelectProject = async (projectId: string) => {
    if (!projectId || projectId === workspace?.project.id) return;
    const requestSeq = ++activeRequestRef.current;
    setBusy(true);
    setErrorMessage(null);
    try {
      const loaded = await loadProjectById(projectId);
      if (requestSeq !== activeRequestRef.current) return;
      setWorkspace(loaded);
      setSelectedEntity(null);
      await refreshFloorPlans(loaded.project.id, requestSeq);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Failed to switch project.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProject = async (nameOverride?: string) => {
    const trimmed = (nameOverride ?? newProjectName).trim();
    const projectName = trimmed.length > 0 ? trimmed : `Untitled Project ${projects.length + 1}`;
    const requestSeq = ++activeRequestRef.current;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await api.createProject({
        name: projectName,
        displayUnitSystem: workspace?.project.displayUnitSystem ?? "metric",
      });
      const scenarios = await api.listScenarios(created.id);
      if (requestSeq !== activeRequestRef.current) return;
      if (scenarios.length === 0) {
        throw new Error("Created project is missing its base scenario.");
      }
      setProjects((prev) => [toSummary(created), ...prev.filter((p) => p.id !== created.id)]);
      setWorkspace({ project: created, scenarios });
      setSelectedEntity(null);
      resetFloorPlanUi([]);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Failed to create project.");
    } finally {
      setBusy(false);
    }
  };

  const handleEmptyCreateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleCreateProject(newProjectName);
  };

  const handleImportSample = async (key: SampleKey) => {
    const requestSeq = ++activeRequestRef.current;
    setBusy(true);
    setErrorMessage(null);
    try {
      const envelope = parseSampleEnvelope(key);
      const imported = await api.importProject(envelope);
      if (requestSeq !== activeRequestRef.current) return;
      setProjects((prev) => [toSummary(imported.project), ...prev.filter((p) => p.id !== imported.project.id)]);
      setWorkspace({ project: imported.project, scenarios: imported.scenarios });
      setSelectedEntity(null);
      await refreshFloorPlans(imported.project.id, requestSeq);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Failed to import sample project.");
    } finally {
      setBusy(false);
    }
  };

  const handleExportJson = async () => {
    if (!workspace) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      if (combinedSave === "dirty" || combinedSave === "error") {
        await saveAllNow();
      }
      const envelope = await api.exportProject(workspace.project.id);
      triggerJsonDownload(`${toFileSlug(workspace.project.name)}.hometwin.json`, envelope);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Failed to export project JSON.");
    } finally {
      setBusy(false);
    }
  };

  const updateProjectFields = (
    patch: Partial<Pick<Project, "name" | "displayUnitSystem" | "northAngleDegrees">>,
  ) => {
    if (!workspace) return;
    const nextProject = { ...workspace.project, ...patch, updatedAt: new Date().toISOString() };
    setWorkspace({ ...workspace, project: nextProject });
    setProjects((prev) => prev.map((p) => (p.id === nextProject.id ? toSummary(nextProject) : p)));
  };

  const handleChangeFloor = (nextFloor: PlanFloorModel) => {
    if (!workspace) return;
    setWorkspace(replacePlanFloor(workspace, nextFloor));
  };

  const handleAddFourWallRoom = () => {
    if (!workspace || !activeFloor) return;
    const offsetX =
      activeFloor.walls.length > 0 ? Math.ceil((computePlanBounds(activeFloor, 0).maxX + 1.5) * 2) / 2 : 0;
    const nowIso = new Date().toISOString();
    const baseWalls = createFourWallSampleWalls(activeFloor.floor.id, 4, 3, activeFloor.floor.ceilingHeight, { nowIso });
    const walls =
      offsetX > 0
        ? baseWalls.map((w) => ({
            ...w,
            startPoint: { x: w.startPoint.x + offsetX, z: w.startPoint.z },
            endPoint: { x: w.endPoint.x + offsetX, z: w.endPoint.z },
          }))
        : baseWalls;
    const roomId = crypto.randomUUID();
    const room: RoomArea = {
      id: roomId,
      floorId: activeFloor.floor.id,
      name: `Room ${activeFloor.rooms.length + 1}`,
      category: "living_room",
      isOutdoor: false,
      boundary: [
        { x: offsetX, z: 0 },
        { x: offsetX + 4, z: 0 },
        { x: offsetX + 4, z: 3 },
        { x: offsetX, z: 3 },
      ],
      measurement: { sourceType: "assumed", verifiedByUser: false, updatedAt: nowIso },
    };
    setWorkspace(
      replacePlanFloor(workspace, {
        ...activeFloor,
        rooms: [...activeFloor.rooms, room],
        walls: [...activeFloor.walls, ...walls],
      }),
    );
    setSelectedEntity({ kind: "room", id: roomId });
  };

  const handleAddObject = () => {
    if (!workspace || !activeFloor) return;
    const roomViews = buildRoomViewData(activeFloor.rooms, workspace.project.displayUnitSystem);
    const center = roomViews[0]?.centroid ?? { x: 2, z: 1.5 };
    const newObject: SceneObject = {
      id: crypto.randomUUID(),
      floorId: activeFloor.floor.id,
      parentAreaId: activeFloor.rooms[0]?.id ?? null,
      name: `Object ${activeFloor.objects.length + 1}`,
      category: "furniture",
      geometryType: "box",
      position: { x: center.x, y: activeFloor.floor.elevation, z: center.z },
      rotationDeg: 0,
      dimensions: { width: 1.2, height: 0.75, depth: 0.6 },
      castsShadow: true,
      colorHex: "#64748b",
      status: "existing",
      measurement: { sourceType: "assumed", verifiedByUser: false, updatedAt: new Date().toISOString() },
    };
    setWorkspace(addSceneObject(workspace, newObject));
    setSelectedEntity({ kind: "object", id: newObject.id });
  };

  const handleAddOpening = (wallId: string, opening: Opening) => {
    if (!workspace) return;
    setWorkspace(addOpeningToWall(workspace, wallId, opening));
  };

  const handleDeleteOpening = (wallId: string, openingId: string) => {
    if (!activeFloor) return;
    handleChangeFloor({
      ...activeFloor,
      walls: activeFloor.walls.map((w) =>
        w.id === wallId ? { ...w, openings: w.openings.filter((o) => o.id !== openingId) } : w,
      ),
    });
  };

  const handleUpdateProvenance = (
    entity: SelectedPlanEntity,
    sourceType: MeasurementSourceType,
    verifiedByUser: boolean,
  ) => {
    if (!workspace) return;
    setWorkspace(updateEntityProvenance(workspace, entity, sourceType, { verifiedByUser }));
  };

  const activeFloorPlan = useMemo(
    () => floorPlans.find((a) => a.id === activeFloorPlanId) ?? floorPlans[0] ?? null,
    [floorPlans, activeFloorPlanId],
  );

  const visibleOverlayAsset =
    activeFloorPlan && activeFloor && activeFloorPlan.floorId === activeFloor.floor.id
      ? activeFloorPlan
      : null;

  const hasUncalibratedPlan = floorPlans.some((a) => a.calibration === null);

  const handleSelectFloorPlan = (assetId: string) => {
    setActiveFloorPlanId(assetId);
    const chosen = floorPlans.find((a) => a.id === assetId);
    if (chosen) {
      setFloorPlanOpacity(chosen.opacity);
      setFloorPlanLocked(chosen.locked);
    }
    setCalibrationPickTarget(null);
    setDraftPointA(null);
    setDraftPointB(null);
    setFloorPlanError(null);
  };

  const handleUploadFloorPlan = async (file: File) => {
    if (!workspace || !activeFloor) return;
    const validation = validateFloorPlanFile(file);
    if (!validation.mimeType) {
      throw new Error(validation.error ?? "Unsupported floor plan file.");
    }
    setFloorPlanBusy(true);
    setFloorPlanError(null);
    try {
      const dataBase64 = await fileToBase64(file);
      const uploaded = await api.uploadFloorPlan(workspace.project.id, {
        floorId: activeFloor.floor.id,
        fileName: file.name,
        mimeType: validation.mimeType,
        dataBase64,
      });
      setFloorPlans((prev) => [...prev, uploaded]);
      setActiveFloorPlanId(uploaded.id);
      setFloorPlanOpacity(uploaded.opacity);
      setFloorPlanLocked(uploaded.locked);
      setDraftPointA(null);
      setDraftPointB(null);
      setCalibrationPickTarget(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to upload floor plan.";
      setFloorPlanError(message);
      throw error;
    } finally {
      setFloorPlanBusy(false);
    }
  };

  const handlePickWorldPoint = (worldPoint: Point2D) => {
    if (!activeFloorPlan || !calibrationPickTarget) return;
    const pixel = worldPointToAssetPixel(worldPoint, activeFloorPlan);
    if (calibrationPickTarget === "A") {
      setDraftPointA(pixel);
      setCalibrationPickTarget(draftPointB === null ? "B" : null);
    } else {
      setDraftPointB(pixel);
      setCalibrationPickTarget(null);
    }
  };

  const handleSaveCalibration = async (assetId: string, input: CalibrateFloorPlanInput) => {
    if (!workspace) return;
    setFloorPlanBusy(true);
    setFloorPlanError(null);
    try {
      const updated = await api.calibrateFloorPlan(workspace.project.id, assetId, input);
      setFloorPlans((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setDraftPointA(null);
      setDraftPointB(null);
      setCalibrationPickTarget(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to save calibration.";
      setFloorPlanError(message);
      throw error;
    } finally {
      setFloorPlanBusy(false);
    }
  };

  const handleExtractCandidates = async (assetId: string) => {
    if (!workspace) return;
    setFloorPlanBusy(true);
    setFloorPlanError(null);
    try {
      const extracted = await api.extractFloorPlanCandidates(workspace.project.id, assetId);
      setExtractionResult(extracted);
    } catch (error) {
      setFloorPlanError(
        error instanceof Error ? error.message : "Failed to extract floor-plan candidates.",
      );
    } finally {
      setFloorPlanBusy(false);
    }
  };

  const handleDeleteFloorPlan = async (assetId: string) => {
    if (!workspace) return;
    setFloorPlanBusy(true);
    setFloorPlanError(null);
    try {
      await api.deleteFloorPlan(workspace.project.id, assetId);
      const remaining = floorPlans.filter((a) => a.id !== assetId);
      setFloorPlans(remaining);
      if (activeFloorPlanId === assetId) {
        const next = remaining[0] ?? null;
        setActiveFloorPlanId(next?.id ?? null);
        setFloorPlanOpacity(next?.opacity ?? 0.65);
        setFloorPlanLocked(next?.locked ?? false);
        setDraftPointA(null);
        setDraftPointB(null);
        setCalibrationPickTarget(null);
      }
    } catch (error) {
      setFloorPlanError(error instanceof Error ? error.message : "Failed to delete floor plan.");
    } finally {
      setFloorPlanBusy(false);
    }
  };

  const handleConfirmExtraction = (
    acceptedWallIds: ReadonlySet<string>,
    acceptedRoomIds: ReadonlySet<string>,
    acceptedOpeningIds: ReadonlySet<string>,
  ) => {
    if (!activeFloor || !extractionResult) return;
    const nextFloor = mergeAcceptedCandidates(
      activeFloor,
      extractionResult.candidates,
      acceptedWallIds,
      acceptedRoomIds,
      acceptedOpeningIds,
    );
    if (nextFloor !== activeFloor) {
      handleChangeFloor(nextFloor);
    }
    setExtractionResult(null);
  };

  const healthLabel =
    health === "online" ? "API Online" : health === "offline" ? "API Offline" : "API Checking";
  const unitSystem: UnitSystem = workspace?.project.displayUnitSystem ?? "metric";

  return (
    <div className="ht-workspace">
      <header className="ht-ws-topbar">
        <div className="ht-ws-topbar-left">
          <div className="ht-ws-brand">
            <h1>HomeTwin</h1>
            <div className={`ht-health-pill ht-health-${health}`} role="status" aria-live="polite">
              <span className="ht-health-dot" aria-hidden="true" />
              <span>{healthLabel}</span>
            </div>
          </div>

          {projects.length > 0 && (
            <select
              className="ht-ws-select ht-ws-project-select"
              aria-label="Active project"
              value={workspace?.project.id ?? ""}
              disabled={busy}
              onChange={(e) => void handleSelectProject(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-primary"
            disabled={busy}
            onClick={() => void handleCreateProject(`Untitled Project ${projects.length + 1}`)}
          >
            New Project
          </button>

          <select
            className="ht-ws-select"
            aria-label="Load sample project"
            value=""
            disabled={busy}
            onChange={(e) => {
              const value = e.target.value;
              if (value === "rect-room" || value === "pool-patio") {
                void handleImportSample(value);
              }
            }}
          >
            <option value="">Load Sample...</option>
            <option value="rect-room">Rect Room (4×3)</option>
            <option value="pool-patio">Pool &amp; Patio</option>
          </select>
        </div>

        <div className="ht-ws-topbar-center">
          {workspace && (
            <div className="ht-ws-segmented" role="group" aria-label="View mode">
              {(["2d", "split", "3d"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`ht-ws-seg-btn${viewMode === mode ? " ht-ws-seg-btn-active" : ""}`}
                  aria-pressed={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                >
                  {mode === "2d" ? "2D" : mode === "split" ? "Split" : "3D"}
                </button>
              ))}
            </div>
          )}

          {workspace && (
            <div className="ht-ws-segmented" role="group" aria-label="Unit system">
              {(["metric", "imperial"] as const).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  className={`ht-ws-seg-btn${unitSystem === unit ? " ht-ws-seg-btn-active" : ""}`}
                  aria-pressed={unitSystem === unit}
                  onClick={() => updateProjectFields({ displayUnitSystem: unit })}
                >
                  {unit === "metric" ? "Metric" : "Imperial"}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="ht-ws-topbar-right">
          {workspace && (
            <>
              <span
                className={`ht-save-badge ht-save-badge-${combinedSave}`}
                role="status"
                aria-live="polite"
                title={saveError ?? undefined}
              >
                {saveLabel}
              </span>
              {(combinedSave === "dirty" || combinedSave === "error") && (
                <button
                  type="button"
                  className="ht-ws-btn ht-ws-btn-sm"
                  onClick={() => void saveAllNow()}
                >
                  Save
                </button>
              )}
              <button
                type="button"
                className="ht-ws-btn"
                disabled={busy}
                onClick={() => void handleExportJson()}
              >
                Export JSON
              </button>
            </>
          )}
        </div>
      </header>

      {errorMessage && (
        <div className="ht-ws-alert" role="alert">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-sm"
            onClick={() => setErrorMessage(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <main className="ht-ws-empty-wrap">
          <div className="ht-ws-empty-card" role="status">
            <h2>Loading workspace...</h2>
            <p>Connecting to the HomeTwin backend and fetching your projects.</p>
          </div>
        </main>
      ) : !workspace || !activeScenario || !activeFloor ? (
        <main className="ht-ws-empty-wrap">
          <div className="ht-ws-empty-card">
            <h2>Welcome to HomeTwin</h2>
            <p>Create a blank project to start drafting in 2D and 3D, or import a sample home layout.</p>
            <form className="ht-ws-create-row" onSubmit={handleEmptyCreateSubmit}>
              <input
                type="text"
                aria-label="New project name"
                className="ht-ws-input"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="Project name"
              />
              <button type="submit" className="ht-ws-btn ht-ws-btn-primary" disabled={busy}>
                Create Project
              </button>
            </form>
            <div className="ht-ws-divider">or import a sample</div>
            <div className="ht-ws-sample-row">
              <button type="button" className="ht-ws-btn" disabled={busy} onClick={() => void handleImportSample("rect-room")}>
                Import Rect Room Sample
              </button>
              <button type="button" className="ht-ws-btn" disabled={busy} onClick={() => void handleImportSample("pool-patio")}>
                Import Pool Patio Sample
              </button>
            </div>
          </div>
        </main>
      ) : (
        <div className="ht-ws-body">
          <div className="ht-panel ht-hierarchy">
            <div
              style={{
                padding: "8px 10px",
                borderBottom: "1px solid #e2e8f0",
                background: "#f8fafc",
                flexShrink: 0,
              }}
            >
              <div
                className="ht-ws-segmented"
                role="tablist"
                aria-label="Sidebar mode"
                style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr" }}
              >
                <button
                  type="button"
                  role="tab"
                  className={`ht-ws-seg-btn${leftTab === "model" ? " ht-ws-seg-btn-active" : ""}`}
                  aria-selected={leftTab === "model"}
                  onClick={() => setLeftTab("model")}
                >
                  Model
                </button>
                <button
                  type="button"
                  role="tab"
                  className={`ht-ws-seg-btn${leftTab === "floorplan" ? " ht-ws-seg-btn-active" : ""}`}
                  aria-selected={leftTab === "floorplan"}
                  onClick={() => setLeftTab("floorplan")}
                >
                  Floor Plan{hasUncalibratedPlan ? " •" : ""}
                </button>
              </div>
            </div>

            {leftTab === "model" ? (
              <HierarchyPanel
                floor={activeFloor}
                unitSystem={unitSystem}
                selectedEntity={selectedEntity}
                onSelectEntity={setSelectedEntity}
                onAddFourWallRoom={handleAddFourWallRoom}
                onAddObject={handleAddObject}
              />
            ) : (
              <aside className="ht-panel" aria-label="Floor plan manager" style={{ flex: 1 }}>
                <FloorPlanPanel
                  assets={floorPlans}
                  activeAssetId={activeFloorPlan?.id ?? null}
                  opacity={floorPlanOpacity}
                  locked={floorPlanLocked}
                  northAngleDegrees={workspace.project.northAngleDegrees}
                  calibrationPickTarget={calibrationPickTarget}
                  draftPointA={draftPointA}
                  draftPointB={draftPointB}
                  busy={floorPlanBusy}
                  errorMessage={floorPlanError}
                  onSelectAsset={handleSelectFloorPlan}
                  onUploadFile={handleUploadFloorPlan}
                  onChangeOpacity={setFloorPlanOpacity}
                  onToggleLocked={setFloorPlanLocked}
                  onChangeNorthAngle={(deg) => updateProjectFields({ northAngleDegrees: deg })}
                  onStartPickPoint={setCalibrationPickTarget}
                  onResetDraftPoints={() => {
                    setDraftPointA(null);
                    setDraftPointB(null);
                    setCalibrationPickTarget(null);
                  }}
                  onSaveCalibration={handleSaveCalibration}
                  onExtractCandidates={handleExtractCandidates}
                  onDeleteAsset={handleDeleteFloorPlan}
                  onClearError={() => setFloorPlanError(null)}
                />
              </aside>
            )}
          </div>

          <main className={`ht-viewport ht-viewport-${viewMode}`} aria-label="Workspace viewport">
            {(viewMode === "2d" || viewMode === "split") && (
              <div className="ht-viewport-pane">
                <PlanEditor2D
                  floor={activeFloor}
                  unitSystem={unitSystem}
                  selectedEntity={selectedEntity}
                  onSelectEntity={setSelectedEntity}
                  onChangeFloor={handleChangeFloor}
                  calibrationPickMode={calibrationPickTarget !== null}
                  onPickWorldPoint={handlePickWorldPoint}
                  northAngleDegrees={workspace.project.northAngleDegrees}
                  onChangeNorthAngle={(deg) => updateProjectFields({ northAngleDegrees: deg })}
                  backgroundOverlay={
                    visibleOverlayAsset ? (
                      <FloorPlanOverlay
                        asset={visibleOverlayAsset}
                        imageUrl={api.getFloorPlanFileUrl(
                          workspace.project.id,
                          visibleOverlayAsset.id,
                        )}
                        opacity={floorPlanOpacity}
                        locked={floorPlanLocked}
                        draftPointA={draftPointA}
                        draftPointB={draftPointB}
                      />
                    ) : undefined
                  }
                />
              </div>
            )}
            {(viewMode === "3d" || viewMode === "split") && (
              <div className="ht-viewport-pane">
                <SceneRoot
                  floor={activeFloor}
                  selectedEntity={selectedEntity}
                  onSelectEntity={setSelectedEntity}
                />
              </div>
            )}
          </main>

          <InspectorPanel
            project={workspace.project}
            scenarioName={activeScenario.name}
            floor={activeFloor}
            unitSystem={unitSystem}
            selectedEntity={selectedEntity}
            onUpdateProject={updateProjectFields}
            onUpdateFloorCeiling={(ceilingHeight) =>
              handleChangeFloor({ ...activeFloor, floor: { ...activeFloor.floor, ceilingHeight } })
            }
            onUpdateWall={(nextWall: Wall) =>
              handleChangeFloor({
                ...activeFloor,
                walls: activeFloor.walls.map((w) => (w.id === nextWall.id ? nextWall : w)),
              })
            }
            onDeleteWall={(wallId) => {
              handleChangeFloor({
                ...activeFloor,
                walls: activeFloor.walls.filter((w) => w.id !== wallId),
              });
              setSelectedEntity(null);
            }}
            onAddOpening={handleAddOpening}
            onDeleteOpening={handleDeleteOpening}
            onUpdateRoom={(nextRoom) =>
              handleChangeFloor({
                ...activeFloor,
                rooms: activeFloor.rooms.map((r) => (r.id === nextRoom.id ? nextRoom : r)),
              })
            }
            onDeleteRoom={(roomId) => {
              handleChangeFloor({
                ...activeFloor,
                rooms: activeFloor.rooms.filter((r) => r.id !== roomId),
                objects: activeFloor.objects.map((o) =>
                  o.parentAreaId === roomId ? { ...o, parentAreaId: null } : o,
                ),
              });
              setSelectedEntity(null);
            }}
            onUpdateObject={(nextObj) =>
              handleChangeFloor({
                ...activeFloor,
                objects: activeFloor.objects.map((o) => (o.id === nextObj.id ? nextObj : o)),
              })
            }
            onDeleteObject={(objectId) => {
              handleChangeFloor({
                ...activeFloor,
                objects: activeFloor.objects.filter((o) => o.id !== objectId),
              });
              setSelectedEntity(null);
            }}
            onUpdateProvenance={handleUpdateProvenance}
          />
        </div>
      )}
      {extractionResult && (
        <ExtractionReviewModal
          result={extractionResult}
          unitSystem={unitSystem}
          onConfirmAdd={handleConfirmExtraction}
          onRejectAll={() => setExtractionResult(null)}
          onClose={() => setExtractionResult(null)}
        />
      )}
    </div>
  );
}
