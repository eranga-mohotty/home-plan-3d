import {
  ProjectExportEnvelopeSchema,
  type FloorPlanReference,
  type GeoLocation,
  type MeasurementSourceType,
  type ModelSnapshot,
  type Opening,
  type PixelPoint,
  type Point2D,
  type Project,
  type RoomArea,
  type ScenarioDiff,
  type ScenarioOperation,
  type SceneObject,
  type UnitSystem,
  type Wall,
} from "@hometwin/shared-schemas";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import rawFarmhouse from "../../../../samples/american-farmhouse-extended.hometwin.json";
import rawPoolPatio from "../../../../samples/pool-patio.hometwin.json";
import rawRectRoom from "../../../../samples/rect-room.hometwin.json";
import { type AlignmentLayerData, AlignmentPanel } from "../features/alignment";
import { AssistantDrawer } from "../features/assistant";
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
import { MaterialsPanel } from "../features/materials";
import {
  canRedoHistory,
  canUndoHistory,
  computeGhostObjects,
  computeLocalScenarioDiff,
  computeScenarioCollisions,
  createEmptyHistory,
  deriveFloorOperations,
  executeOperationBatch,
  getComparisonBaseScenario,
  isScenarioReadOnly,
  peekRedoLabel,
  peekUndoLabel,
  redoHistory,
  ScenarioBar,
  ScenarioDiffDrawer,
  type ScenarioHistoryState,
  undoHistory,
} from "../features/scenarios";
import {
  computeSunStudyState,
  DEFAULT_SUN_STUDY_DATE,
  SunStudyPanel,
} from "../features/sun-study";
import {
  type ApiClient,
  applyScenarioOperation,
  approveScenario,
  type CalibrateFloorPlanInput,
  calibrateFloorPlan,
  createProject,
  createScenarioDraft,
  deleteFloorPlan,
  discardScenario,
  exportProject,
  extractFloorPlanCandidates,
  type FloorPlanExtractionResult,
  getFloorPlanFileUrl,
  getHealth,
  getProject,
  getScenarioDiff,
  importProject,
  listFloorPlans,
  listProjects,
  listScenarios,
  type ProjectSummary,
  sendAssistantChat,
  updateProject,
  updateScenario,
  uploadFloorPlan,
} from "../shared/api";
import { createLocalDemoApiClient } from "../shared/localDemoApi";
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
import {
  AlignmentOverlay,
  loadGlbModel,
  type LoadedGlbModel,
  SceneRoot,
  SunRig,
} from "../three";
import { HierarchyPanel } from "./HierarchyPanel";
import { type AttachedGlbSummary, InspectorPanel } from "./InspectorPanel";
import "./WorkspaceShell.css";

type HealthState = "checking" | "online" | "offline";
type ViewMode = "2d" | "split" | "3d" | "materials";
type LeftSidebarTab = "model" | "floorplan" | "sun" | "align";
type SampleKey = "farmhouse" | "rect-room" | "pool-patio";

interface CustomGltfEntry {
  model: LoadedGlbModel;
  fileName: string;
}

const VIEW_MODE_LABELS: Record<ViewMode, string> = {
  "2d": "2D",
  split: "Split",
  "3d": "3D",
  materials: "Materials",
};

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
  | "createScenarioDraft"
  | "applyScenarioOperation"
  | "getScenarioDiff"
  | "approveScenario"
  | "discardScenario"
  | "getFloorPlanFileUrl"
  | "listFloorPlans"
  | "uploadFloorPlan"
  | "calibrateFloorPlan"
  | "extractFloorPlanCandidates"
  | "deleteFloorPlan"
  | "sendAssistantChat"
>;

export interface WorkspaceShellProps {
  apiClient?: WorkspaceApiClient;
}

const IS_STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === "true";

const DEFAULT_API_CLIENT: WorkspaceApiClient = IS_STATIC_DEMO
  ? createLocalDemoApiClient()
  : {
      getHealth,
      listProjects,
      getProject,
      createProject,
      updateProject,
      exportProject,
      importProject,
      listScenarios,
      updateScenario,
      createScenarioDraft,
      applyScenarioOperation,
      getScenarioDiff,
      approveScenario,
      discardScenario,
      getFloorPlanFileUrl,
      listFloorPlans,
      uploadFloorPlan,
      calibrateFloorPlan,
      extractFloorPlanCandidates,
      deleteFloorPlan,
      sendAssistantChat,
    };

const AUTOSAVE_DELAY_MS = 400;
const INITIAL_SUN_STUDY_MINUTES = 720;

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
  const raw =
    key === "farmhouse"
      ? rawFarmhouse
      : key === "rect-room"
        ? rawRectRoom
        : rawPoolPatio;
  return ProjectExportEnvelopeSchema.parse(raw);
}

function combineSaveStatus(
  projectStatus: AutosaveStatus,
  scenarioStatus: AutosaveStatus,
  draftSyncStatus: AutosaveStatus,
): "saved" | "dirty" | "saving" | "error" {
  if (projectStatus === "error" || scenarioStatus === "error" || draftSyncStatus === "error") return "error";
  if (projectStatus === "saving" || scenarioStatus === "saving" || draftSyncStatus === "saving") return "saving";
  if (projectStatus === "dirty" || scenarioStatus === "dirty" || draftSyncStatus === "dirty") return "dirty";
  return "saved";
}

function withScenarioSnapshot(
  current: ProjectWorkspace,
  scenarioId: string,
  snapshot: ModelSnapshot,
): ProjectWorkspace {
  const updatedAt = new Date().toISOString();
  return {
    project: { ...current.project, updatedAt },
    scenarios: current.scenarios.map((s) =>
      s.id === scenarioId ? { ...s, snapshot, updatedAt } : s,
    ),
  };
}

function isEntityInSnapshot(
  snapshot: ModelSnapshot,
  entity: SelectedPlanEntity | null,
): boolean {
  if (!entity) return true;
  if (entity.kind === "wall") return snapshot.walls.some((w) => w.id === entity.id);
  if (entity.kind === "room") return snapshot.rooms.some((r) => r.id === entity.id);
  return snapshot.objects.some((o) => o.id === entity.id);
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
  const [activeFloorId, setActiveFloorId] = useState<string | null>(null);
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

  const [historyByScenario, setHistoryByScenario] = useState<Record<string, ScenarioHistoryState>>({});
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [showGhostOverlay, setShowGhostOverlay] = useState(true);
  const [serverDiff, setServerDiff] = useState<ScenarioDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [scenarioBusy, setScenarioBusy] = useState(false);
  const [scenarioError, setScenarioError] = useState<string | null>(null);
  const [draftSyncStatus, setDraftSyncStatus] = useState<AutosaveStatus>("idle");
  const [draftSyncError, setDraftSyncError] = useState<string | null>(null);
  const [sunDate, setSunDate] = useState<string>(DEFAULT_SUN_STUDY_DATE);
  const [sunMinutes, setSunMinutes] = useState<number>(INITIAL_SUN_STUDY_MINUTES);
  const [sunStudyEnabled, setSunStudyEnabled] = useState(false);
  const [alignmentLayer, setAlignmentLayer] = useState<AlignmentLayerData | null>(null);
  const [preferWebGPU, setPreferWebGPU] = useState(false);
  const [customGltfEntries, setCustomGltfEntries] = useState<Record<string, CustomGltfEntry>>({});

  const activeRequestRef = useRef(0);
  const draftOpsQueueRef = useRef<Promise<void>>(Promise.resolve());
  const draftOpsPendingCountRef = useRef(0);
  const draftSyncFailedRef = useRef(false);
  const diffRequestSeqRef = useRef(0);
  const customGltfEntriesRef = useRef<Record<string, CustomGltfEntry>>({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const entry of Object.values(customGltfEntriesRef.current)) {
        entry.model.dispose();
      }
      customGltfEntriesRef.current = {};
    };
  }, []);

  const clearAlignmentLayer = useCallback(() => {
    setAlignmentLayer((prev) => {
      if (prev?.photoObjectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(prev.photoObjectUrl);
      }
      return null;
    });
  }, []);

  const disposeAllGltfModels = useCallback(() => {
    for (const entry of Object.values(customGltfEntriesRef.current)) {
      entry.model.dispose();
    }
    customGltfEntriesRef.current = {};
    setCustomGltfEntries({});
  }, []);

  const handleClearGlb = useCallback((objectId: string) => {
    const existing = customGltfEntriesRef.current[objectId];
    if (!existing) return;
    existing.model.dispose();
    const next = Object.fromEntries(
      Object.entries(customGltfEntriesRef.current).filter(([id]) => id !== objectId),
    );
    customGltfEntriesRef.current = next;
    setCustomGltfEntries(next);
  }, []);

  const resetScenarioUi = useCallback((clearHistory = true) => {
    diffRequestSeqRef.current += 1;
    setDiffOpen(false);
    setShowGhostOverlay(true);
    setServerDiff(null);
    setDiffLoading(false);
    setDiffError(null);
    setScenarioError(null);
    setDraftSyncStatus("idle");
    setDraftSyncError(null);
    draftSyncFailedRef.current = false;
    draftOpsPendingCountRef.current = 0;
    draftOpsQueueRef.current = Promise.resolve();
    if (clearHistory) {
      setHistoryByScenario({});
    }
  }, []);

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
          setActiveFloorId(null);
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

  const resolvedFloorId = useMemo(() => {
    if (!activeScenario) return undefined;
    if (activeFloorId && activeScenario.snapshot.floors.some((f) => f.id === activeFloorId)) {
      return activeFloorId;
    }
    return activeScenario.snapshot.floors[0]?.id;
  }, [activeFloorId, activeScenario]);

  const activeFloor = useMemo(() => {
    if (!workspace || !activeScenario) return null;
    try {
      return extractPlanFloor(workspace, resolvedFloorId);
    } catch {
      return null;
    }
  }, [activeScenario, resolvedFloorId, workspace]);

  const isDraftScenario = activeScenario?.status === "draft";
  const isArchivedScenario = activeScenario ? isScenarioReadOnly(activeScenario.status) : false;
  const isReadOnlyScenario = activeScenario
    ? isArchivedScenario || activeScenario.status === "approved"
    : false;
  const comparisonBaseScenario = useMemo(
    () => (workspace && activeScenario ? getComparisonBaseScenario(workspace.scenarios, activeScenario) : null),
    [activeScenario, workspace],
  );
  const activeHistory = useMemo(
    () => (activeScenario ? (historyByScenario[activeScenario.id] ?? createEmptyHistory()) : createEmptyHistory()),
    [activeScenario, historyByScenario],
  );
  const collisionSummary = useMemo(
    () =>
      activeScenario && activeFloor
        ? computeScenarioCollisions(activeScenario.snapshot, activeFloor.floor.id)
        : { solidCollisions: [], clearanceViolations: [], totalIssues: 0, hasError: false, checkError: null },
    [activeFloor, activeScenario],
  );
  const ghostObjects = useMemo(() => {
    if (!isDraftScenario || !showGhostOverlay || !comparisonBaseScenario || !activeScenario || !activeFloor) {
      return undefined;
    }
    return computeGhostObjects(comparisonBaseScenario.snapshot, activeScenario.snapshot, activeFloor.floor.id);
  }, [activeFloor, activeScenario, comparisonBaseScenario, isDraftScenario, showGhostOverlay]);
  const localDiff = useMemo(() => {
    if (!isDraftScenario || !comparisonBaseScenario || !activeScenario) return null;
    return computeLocalScenarioDiff(comparisonBaseScenario.snapshot, activeScenario.snapshot);
  }, [activeScenario, comparisonBaseScenario, isDraftScenario]);
  const displayedDiff = serverDiff ?? localDiff;

  const projectLocation = workspace?.project.location ?? null;
  const projectNorthAngle = workspace?.project.northAngleDegrees ?? 0;
  const sunState = useMemo(
    () =>
      computeSunStudyState({
        location: projectLocation,
        date: sunDate,
        minutes: sunMinutes,
        northAngleDegrees: projectNorthAngle,
      }),
    [projectLocation, projectNorthAngle, sunDate, sunMinutes],
  );
  const activeSunResult =
    sunState.result && (leftTab === "sun" || sunStudyEnabled) ? sunState.result : null;
  const sunSlot = useMemo(
    () =>
      activeSunResult ? (
        <SunRig
          sunVector3D={activeSunResult.sunVector3D}
          isDaylight={activeSunResult.isDaylight}
          elevationDeg={activeSunResult.elevationDeg}
        />
      ) : undefined,
    [activeSunResult],
  );

  const alignmentSlot = useMemo(
    () =>
      alignmentLayer?.kind === "point_cloud" && alignmentLayer.pointCloud ? (
        <AlignmentOverlay layer={alignmentLayer} />
      ) : undefined,
    [alignmentLayer],
  );

  const customGltfModels = useMemo<Readonly<Record<string, LoadedGlbModel>> | undefined>(() => {
    const entries = Object.entries(customGltfEntries);
    if (entries.length === 0) return undefined;
    const models: Record<string, LoadedGlbModel> = {};
    for (const [id, entry] of entries) {
      models[id] = entry.model;
    }
    return models;
  }, [customGltfEntries]);

  const attachedGlbByObjectId = useMemo<Readonly<Record<string, AttachedGlbSummary>>>(() => {
    const summaries: Record<string, AttachedGlbSummary> = {};
    for (const [id, entry] of Object.entries(customGltfEntries)) {
      summaries[id] = { fileName: entry.fileName, assetVersion: entry.model.assetVersion };
    }
    return summaries;
  }, [customGltfEntries]);

  const handleAttachGlb = useCallback(
    async (objectId: string, file: File) => {
      const target = activeFloor?.objects.find((obj) => obj.id === objectId);
      if (!target) {
        throw new Error("Selected object is no longer present on the active floor.");
      }
      const projectSeq = activeRequestRef.current;
      const loaded = await loadGlbModel(file, target.dimensions);
      if (!mountedRef.current || projectSeq !== activeRequestRef.current) {
        loaded.dispose();
        return;
      }
      const previous = customGltfEntriesRef.current[objectId];
      if (previous) {
        previous.model.dispose();
      }
      const next = {
        ...customGltfEntriesRef.current,
        [objectId]: { model: loaded, fileName: file.name },
      };
      customGltfEntriesRef.current = next;
      setCustomGltfEntries(next);
    },
    [activeFloor],
  );

  // Keep dimension-fitted glTF previews synchronized with authoritative object dimensions.
  useEffect(() => {
    if (!activeFloor) return;
    for (const obj of activeFloor.objects) {
      const entry = customGltfEntries[obj.id];
      if (!entry) continue;
      const { scale, position, targetDimensions } = entry.model.transform;
      const rx = obj.dimensions.width / targetDimensions.width;
      const ry = obj.dimensions.height / targetDimensions.height;
      const rz = obj.dimensions.depth / targetDimensions.depth;
      entry.model.group.scale.set(scale.x * rx, scale.y * ry, scale.z * rz);
      entry.model.group.position.set(position.x * rx, position.y * ry, position.z * rz);
      entry.model.group.updateMatrixWorld(true);
    }
  }, [activeFloor, customGltfEntries]);

  const projectMeta = useMemo(
    () =>
      workspace
        ? {
            name: workspace.project.name,
            displayUnitSystem: workspace.project.displayUnitSystem,
            northAngleDegrees: workspace.project.northAngleDegrees,
            location: workspace.project.location,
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
    enabled: workspace !== null && activeScenario !== null && activeScenario.status === "base",
    resetKey: workspace && activeScenario ? `${workspace.project.id}:${activeScenario.id}` : "none",
    onSave: async (snapshot, signal) => {
      if (!workspace || !activeScenario || !snapshot) return;
      await api.updateScenario(workspace.project.id, activeScenario.id, { snapshot }, signal);
    },
  });

  const enqueueDraftSync = useCallback(
    (
      projectId: string,
      scenarioId: string,
      ops: readonly ScenarioOperation[],
      fallbackSnapshot?: ModelSnapshot,
    ) => {
      draftOpsPendingCountRef.current += 1;
      draftSyncFailedRef.current = false;
      setDraftSyncStatus("saving");
      setDraftSyncError(null);
      const task = draftOpsQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          if (ops.length > 0) {
            for (const op of ops) {
              await api.applyScenarioOperation(projectId, scenarioId, op);
            }
          } else if (fallbackSnapshot) {
            await api.updateScenario(projectId, scenarioId, { snapshot: fallbackSnapshot });
          }
        })
        .then(() => {
          draftOpsPendingCountRef.current = Math.max(0, draftOpsPendingCountRef.current - 1);
          if (draftOpsPendingCountRef.current === 0) {
            setDraftSyncStatus("saved");
          }
        })
        .catch((error: unknown) => {
          draftOpsPendingCountRef.current = Math.max(0, draftOpsPendingCountRef.current - 1);
          const message = error instanceof Error ? error.message : "Failed to save draft changes.";
          draftSyncFailedRef.current = true;
          setDraftSyncStatus("error");
          setDraftSyncError(message);
          setScenarioError(message);
        });
      draftOpsQueueRef.current = task;
    },
    [api],
  );

  const refreshServerDiff = useCallback(
    async (projectId: string, scenarioId: string) => {
      const seq = ++diffRequestSeqRef.current;
      setDiffLoading(true);
      setDiffError(null);
      try {
        await draftOpsQueueRef.current.catch(() => undefined);
        if (seq !== diffRequestSeqRef.current) return;
        const fetched = await api.getScenarioDiff(projectId, scenarioId);
        if (seq !== diffRequestSeqRef.current) return;
        setServerDiff(fetched);
      } catch (error) {
        if (seq !== diffRequestSeqRef.current) return;
        setDiffError(error instanceof Error ? error.message : "Failed to load scenario diff.");
      } finally {
        if (seq === diffRequestSeqRef.current) {
          setDiffLoading(false);
        }
      }
    },
    [api],
  );

  const currentProjectId = workspace?.project.id ?? null;
  const currentScenarioId = activeScenario?.id ?? null;
  const currentScenarioStatus = activeScenario?.status ?? null;
  const currentScenarioSnapshot = activeScenario?.snapshot ?? null;

  useEffect(() => {
    if (!diffOpen || !currentProjectId || !currentScenarioId || currentScenarioStatus !== "draft" || !currentScenarioSnapshot) {
      return;
    }
    setServerDiff(null);
    void refreshServerDiff(currentProjectId, currentScenarioId);
  }, [diffOpen, currentProjectId, currentScenarioId, currentScenarioStatus, currentScenarioSnapshot, refreshServerDiff]);

  const saveAllNow = useCallback(async () => {
    const tasks: Promise<void>[] = [projectAutosave.saveNow()];
    if (activeScenario?.status === "base") {
      tasks.push(scenarioAutosave.saveNow());
    } else if (activeScenario?.status === "draft") {
      tasks.push(draftOpsQueueRef.current);
      if (draftSyncFailedRef.current && workspace) {
        const targetProjectId = workspace.project.id;
        const targetScenarioId = activeScenario.id;
        const latestSnapshot = activeScenario.snapshot;
        tasks.push(
          api
            .updateScenario(targetProjectId, targetScenarioId, { snapshot: latestSnapshot })
            .then(() => {
              draftSyncFailedRef.current = false;
              setDraftSyncStatus("saved");
              setDraftSyncError(null);
              setScenarioError(null);
            })
            .catch((error: unknown) => {
              const msg = error instanceof Error ? error.message : "Failed to save draft changes.";
              draftSyncFailedRef.current = true;
              setDraftSyncStatus("error");
              setDraftSyncError(msg);
              setScenarioError(msg);
            }),
        );
      }
    }
    await Promise.all(tasks);
  }, [activeScenario, api, projectAutosave, scenarioAutosave, workspace]);

  const combinedSave = combineSaveStatus(projectAutosave.status, scenarioAutosave.status, draftSyncStatus);
  const saveError = projectAutosave.errorMessage ?? scenarioAutosave.errorMessage ?? draftSyncError;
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
      setActiveFloorId(null);
      setSelectedEntity(null);
      setAssistantOpen(false);
      setSunStudyEnabled(false);
      clearAlignmentLayer();
      disposeAllGltfModels();
      resetScenarioUi(true);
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
      setActiveFloorId(null);
      setSelectedEntity(null);
      setAssistantOpen(false);
      setSunStudyEnabled(false);
      clearAlignmentLayer();
      disposeAllGltfModels();
      resetScenarioUi(true);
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
      setActiveFloorId(null);
      setSelectedEntity(null);
      setAssistantOpen(false);
      setSunStudyEnabled(false);
      clearAlignmentLayer();
      disposeAllGltfModels();
      resetScenarioUi(true);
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
      if (combinedSave === "dirty" || combinedSave === "saving" || combinedSave === "error") {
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
    patch: Partial<Pick<Project, "name" | "displayUnitSystem" | "northAngleDegrees" | "location">>,
  ) => {
    if (!workspace) return;
    const nextProject = { ...workspace.project, ...patch, updatedAt: new Date().toISOString() };
    setWorkspace({ ...workspace, project: nextProject });
    setProjects((prev) => prev.map((p) => (p.id === nextProject.id ? toSummary(nextProject) : p)));
  };

  const handleUpdateLocation = (location: GeoLocation) => {
    updateProjectFields({ location });
  };

  const commitFloorChange = useCallback(
    (nextFloor: PlanFloorModel, label?: string) => {
      if (!workspace || !activeScenario || !activeFloor || isReadOnlyScenario) return;
      const ops = deriveFloorOperations(activeFloor, nextFloor);
      if (ops.length > 0) {
        try {
          const step = executeOperationBatch(activeScenario.snapshot, activeHistory, ops, label);
          setHistoryByScenario((prev) => ({ ...prev, [activeScenario.id]: step.history }));
          setWorkspace(withScenarioSnapshot(workspace, activeScenario.id, step.snapshot));
          if (isDraftScenario) {
            enqueueDraftSync(workspace.project.id, activeScenario.id, step.entry.forward);
          }
          return;
        } catch (error) {
          setScenarioError(error instanceof Error ? error.message : "Failed to apply scenario edit.");
          return;
        }
      }
      const updated = replacePlanFloor(workspace, nextFloor);
      setWorkspace(updated);
      if (isDraftScenario) {
        const nextScenario = updated.scenarios.find((s) => s.id === activeScenario.id);
        if (nextScenario) {
          enqueueDraftSync(workspace.project.id, activeScenario.id, [], nextScenario.snapshot);
        }
      }
    },
    [activeFloor, activeHistory, activeScenario, enqueueDraftSync, isDraftScenario, isReadOnlyScenario, workspace],
  );

  const handleChangeFloor = (nextFloor: PlanFloorModel) => {
    commitFloorChange(nextFloor);
  };

  const handleAddFourWallRoom = () => {
    if (!workspace || !activeFloor || isReadOnlyScenario) return;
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
    commitFloorChange(
      {
        ...activeFloor,
        rooms: [...activeFloor.rooms, room],
        walls: [...activeFloor.walls, ...walls],
      },
      `Add 4-wall room "${room.name}"`,
    );
    setSelectedEntity({ kind: "room", id: roomId });
  };

  const handleAddObject = () => {
    if (!workspace || !activeFloor || isReadOnlyScenario) return;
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
      status: isDraftScenario ? "proposed" : "existing",
      measurement: { sourceType: "assumed", verifiedByUser: false, updatedAt: new Date().toISOString() },
    };
    const nextWorkspace = addSceneObject(workspace, newObject);
    const nextFloor = extractPlanFloor(nextWorkspace, activeFloor.floor.id);
    commitFloorChange(nextFloor, `Add object "${newObject.name}"`);
    setSelectedEntity({ kind: "object", id: newObject.id });
  };

  const handleAddOpening = (wallId: string, opening: Opening) => {
    if (!workspace || !activeFloor || isReadOnlyScenario) return;
    const validatedWorkspace = addOpeningToWall(workspace, wallId, opening);
    const nextFloor = extractPlanFloor(validatedWorkspace, activeFloor.floor.id);
    commitFloorChange(nextFloor, `Add ${opening.type} opening`);
  };

  const handleDeleteOpening = (wallId: string, openingId: string) => {
    if (!activeFloor || isReadOnlyScenario) return;
    commitFloorChange(
      {
        ...activeFloor,
        walls: activeFloor.walls.map((w) =>
          w.id === wallId ? { ...w, openings: w.openings.filter((o) => o.id !== openingId) } : w,
        ),
      },
      "Delete opening",
    );
  };

  const handleUpdateProvenance = (
    entity: SelectedPlanEntity,
    sourceType: MeasurementSourceType,
    verifiedByUser: boolean,
  ) => {
    if (!workspace || !activeFloor || isReadOnlyScenario) return;
    const updatedWorkspace = updateEntityProvenance(workspace, entity, sourceType, { verifiedByUser });
    const nextFloor = extractPlanFloor(updatedWorkspace, activeFloor.floor.id);
    commitFloorChange(nextFloor, "Update provenance");
  };

  const handleUndo = () => {
    if (!workspace || !activeScenario || isReadOnlyScenario) return;
    const step = undoHistory(activeScenario.snapshot, activeHistory);
    if (!step) return;
    setHistoryByScenario((prev) => ({ ...prev, [activeScenario.id]: step.history }));
    setWorkspace(withScenarioSnapshot(workspace, activeScenario.id, step.snapshot));
    if (!isEntityInSnapshot(step.snapshot, selectedEntity)) {
      setSelectedEntity(null);
    }
    if (isDraftScenario) {
      enqueueDraftSync(workspace.project.id, activeScenario.id, step.entry.inverse);
    }
  };

  const handleRedo = () => {
    if (!workspace || !activeScenario || isReadOnlyScenario) return;
    const step = redoHistory(activeScenario.snapshot, activeHistory);
    if (!step) return;
    setHistoryByScenario((prev) => ({ ...prev, [activeScenario.id]: step.history }));
    setWorkspace(withScenarioSnapshot(workspace, activeScenario.id, step.snapshot));
    if (!isEntityInSnapshot(step.snapshot, selectedEntity)) {
      setSelectedEntity(null);
    }
    if (isDraftScenario) {
      enqueueDraftSync(workspace.project.id, activeScenario.id, step.entry.forward);
    }
  };

  const handleSelectScenario = async (scenarioId: string) => {
    if (!workspace || !activeScenario || scenarioId === activeScenario.id) return;
    const target = workspace.scenarios.find((s) => s.id === scenarioId);
    if (!target) return;
    setScenarioBusy(true);
    setScenarioError(null);
    try {
      if (activeScenario.status === "base") {
        await scenarioAutosave.saveNow();
      } else if (activeScenario.status === "draft") {
        await draftOpsQueueRef.current.catch(() => undefined);
      }
      setWorkspace((prev) =>
        prev ? { ...prev, project: { ...prev.project, activeScenarioId: scenarioId } } : prev,
      );
      setSelectedEntity(null);
      resetScenarioUi(false);
    } catch (error) {
      setScenarioError(error instanceof Error ? error.message : "Failed to switch scenario.");
    } finally {
      setScenarioBusy(false);
    }
  };

  const handleCreateDraft = async (name: string) => {
    if (!workspace || !activeScenario) return;
    setScenarioBusy(true);
    setScenarioError(null);
    try {
      if (activeScenario.status === "base") {
        await scenarioAutosave.saveNow();
      } else if (activeScenario.status === "draft") {
        await draftOpsQueueRef.current.catch(() => undefined);
      }
      const baselineFallback = workspace.scenarios.find((s) => s.status === "base" || s.status === "approved");
      const baseScenarioId =
        activeScenario.status === "base" || activeScenario.status === "approved"
          ? activeScenario.id
          : activeScenario.status === "draft"
            ? (activeScenario.baseScenarioId ?? baselineFallback?.id)
            : baselineFallback?.id;
      const draft = await api.createScenarioDraft(workspace.project.id, {
        name,
        ...(baseScenarioId ? { baseScenarioId } : {}),
      });
      setWorkspace((prev) =>
        prev
          ? {
              project: { ...prev.project, activeScenarioId: draft.id },
              scenarios: [...prev.scenarios.filter((s) => s.id !== draft.id), draft],
            }
          : prev,
      );
      setHistoryByScenario((prev) => ({ ...prev, [draft.id]: createEmptyHistory() }));
      setSelectedEntity(null);
      resetScenarioUi(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to create draft scenario.";
      setScenarioError(message);
      throw error;
    } finally {
      setScenarioBusy(false);
    }
  };

  const handleToggleDiff = () => {
    setDiffOpen((prev) => {
      const next = !prev;
      if (next) setAssistantOpen(false);
      return next;
    });
  };

  const handleToggleAssistant = () => {
    setAssistantOpen((prev) => {
      const next = !prev;
      if (next) setDiffOpen(false);
      return next;
    });
  };

  const handleInspectScenarioDiff = async (draftScenarioId: string) => {
    if (!workspace) return;
    setScenarioBusy(true);
    setScenarioError(null);
    try {
      if (activeScenario?.status === "base") {
        await scenarioAutosave.saveNow();
      } else if (activeScenario?.status === "draft") {
        await draftOpsQueueRef.current.catch(() => undefined);
      }
      const scenarios = await api.listScenarios(workspace.project.id);
      const target = scenarios.find((s) => s.id === draftScenarioId);
      if (!target) {
        throw new Error(`Draft scenario "${draftScenarioId}" was not found.`);
      }
      setWorkspace((prev) =>
        prev
          ? {
              project: { ...prev.project, activeScenarioId: target.id },
              scenarios,
            }
          : prev,
      );
      setHistoryByScenario((prev) => ({
        ...prev,
        [target.id]: prev[target.id] ?? createEmptyHistory(),
      }));
      setSelectedEntity(null);
      resetScenarioUi(false);
      setAssistantOpen(false);
      setDiffOpen(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load draft scenario diff.";
      setScenarioError(message);
      throw error;
    } finally {
      setScenarioBusy(false);
    }
  };

  const handleApproveDraft = async () => {
    if (!workspace || !activeScenario || activeScenario.status !== "draft") return;
    setScenarioBusy(true);
    setScenarioError(null);
    try {
      await draftOpsQueueRef.current.catch(() => undefined);
      if (draftSyncFailedRef.current) {
        throw new Error("Resolve draft save errors before approving.");
      }
      await api.approveScenario(workspace.project.id, activeScenario.id);
      const loaded = await loadProjectById(workspace.project.id);
      setWorkspace(loaded);
      setSelectedEntity(null);
      setHistoryByScenario((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([id]) => id !== activeScenario.id)),
      );
      resetScenarioUi(false);
    } catch (error) {
      setScenarioError(error instanceof Error ? error.message : "Failed to approve draft scenario.");
    } finally {
      setScenarioBusy(false);
    }
  };

  const handleDiscardDraft = async () => {
    if (!workspace || !activeScenario || activeScenario.status !== "draft") return;
    setScenarioBusy(true);
    setScenarioError(null);
    try {
      await draftOpsQueueRef.current.catch(() => undefined);
      await api.discardScenario(workspace.project.id, activeScenario.id);
      const loaded = await loadProjectById(workspace.project.id);
      setWorkspace(loaded);
      setSelectedEntity(null);
      setHistoryByScenario((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([id]) => id !== activeScenario.id)),
      );
      resetScenarioUi(false);
    } catch (error) {
      setScenarioError(error instanceof Error ? error.message : "Failed to discard draft scenario.");
    } finally {
      setScenarioBusy(false);
    }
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
    health === "online"
      ? IS_STATIC_DEMO
        ? "Browser Demo"
        : "API Online"
      : health === "offline"
        ? "API Offline"
        : "API Checking";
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
              if (value === "farmhouse" || value === "rect-room" || value === "pool-patio") {
                void handleImportSample(value);
              }
            }}
          >
            <option value="">Load Sample...</option>
            <option value="farmhouse">Farmhouse Extended</option>
            <option value="rect-room">Rect Room (4×3)</option>
            <option value="pool-patio">Pool &amp; Patio</option>
          </select>
        </div>

        <div className="ht-ws-topbar-center">
          {workspace && (
            <div className="ht-ws-segmented" role="group" aria-label="View mode">
              {(["2d", "split", "3d", "materials"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`ht-ws-seg-btn${viewMode === mode ? " ht-ws-seg-btn-active" : ""}`}
                  aria-pressed={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                >
                  {VIEW_MODE_LABELS[mode]}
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

          {workspace && (
            <button
              type="button"
              className={`ht-ws-btn ht-ws-btn-sm${preferWebGPU ? " ht-ws-btn-primary" : ""}`}
              aria-pressed={preferWebGPU}
              title="Opt-in WebGPU renderer (auto-falls back to WebGL2)"
              onClick={() => setPreferWebGPU((prev) => !prev)}
            >
              WebGPU
            </button>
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
                className={`ht-ws-btn${assistantOpen ? " ht-ws-btn-primary" : ""}`}
                aria-pressed={assistantOpen}
                onClick={handleToggleAssistant}
              >
                Assistant
              </button>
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
              <button
                type="button"
                className="ht-ws-btn"
                style={{ gridColumn: "1 / -1" }}
                disabled={busy}
                onClick={() => void handleImportSample("farmhouse")}
              >
                Import Farmhouse Extended
              </button>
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
        <>
          <ScenarioBar
            scenarios={workspace.scenarios}
            activeScenario={activeScenario}
            collisionSummary={collisionSummary}
            canUndo={canUndoHistory(activeHistory) && !isReadOnlyScenario}
            canRedo={canRedoHistory(activeHistory) && !isReadOnlyScenario}
            undoLabel={peekUndoLabel(activeHistory)}
            redoLabel={peekRedoLabel(activeHistory)}
            busy={busy || scenarioBusy}
            errorMessage={scenarioError}
            diffOpen={diffOpen}
            onSelectScenario={handleSelectScenario}
            onCreateDraft={handleCreateDraft}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onToggleDiff={handleToggleDiff}
            onApproveDraft={handleApproveDraft}
            onDiscardDraft={handleDiscardDraft}
            onClearError={() => setScenarioError(null)}
          />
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
                style={{ width: "100%", display: "grid", gridTemplateColumns: "0.9fr 1.4fr 1.25fr 0.85fr" }}
              >
                <button
                  type="button"
                  role="tab"
                  className={`ht-ws-seg-btn${leftTab === "model" ? " ht-ws-seg-btn-active" : ""}`}
                  style={{ padding: "0 2px", fontSize: "10.5px", whiteSpace: "nowrap" }}
                  aria-selected={leftTab === "model"}
                  onClick={() => setLeftTab("model")}
                >
                  Model
                </button>
                <button
                  type="button"
                  role="tab"
                  className={`ht-ws-seg-btn${leftTab === "floorplan" ? " ht-ws-seg-btn-active" : ""}`}
                  style={{ padding: "0 2px", fontSize: "10.5px", whiteSpace: "nowrap" }}
                  aria-selected={leftTab === "floorplan"}
                  onClick={() => setLeftTab("floorplan")}
                >
                  Floor Plan{hasUncalibratedPlan ? " •" : ""}
                </button>
                <button
                  type="button"
                  role="tab"
                  className={`ht-ws-seg-btn${leftTab === "sun" ? " ht-ws-seg-btn-active" : ""}`}
                  style={{ padding: "0 2px", fontSize: "10.5px", whiteSpace: "nowrap" }}
                  aria-selected={leftTab === "sun"}
                  onClick={() => setLeftTab("sun")}
                >
                  Sun Study
                </button>
                <button
                  type="button"
                  role="tab"
                  className={`ht-ws-seg-btn${leftTab === "align" ? " ht-ws-seg-btn-active" : ""}`}
                  style={{ padding: "0 2px", fontSize: "10.5px", whiteSpace: "nowrap" }}
                  aria-selected={leftTab === "align"}
                  onClick={() => setLeftTab("align")}
                >
                  Align
                </button>
              </div>
            </div>

            {leftTab === "model" ? (
              <HierarchyPanel
                floor={activeFloor}
                floors={activeScenario.snapshot.floors}
                activeFloorId={activeFloor.floor.id}
                onSelectFloor={(floorId) => {
                  setActiveFloorId(floorId);
                  setSelectedEntity(null);
                }}
                unitSystem={unitSystem}
                selectedEntity={selectedEntity}
                onSelectEntity={setSelectedEntity}
                onAddFourWallRoom={handleAddFourWallRoom}
                onAddObject={handleAddObject}
                readOnly={isReadOnlyScenario}
              />
            ) : leftTab === "floorplan" ? (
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
            ) : leftTab === "sun" ? (
              <aside className="ht-panel" aria-label="Sun study manager" style={{ flex: 1 }}>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "8px 12px",
                    borderBottom: "1px solid #e2e8f0",
                    background: "#f8fafc",
                    fontSize: "11px",
                    fontWeight: 600,
                    color: "#334155",
                    cursor: workspace.project.location ? "pointer" : "not-allowed",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={sunStudyEnabled}
                    disabled={!workspace.project.location}
                    onChange={(e) => setSunStudyEnabled(e.target.checked)}
                  />
                  Keep sun lighting on across tabs
                </label>
                <SunStudyPanel
                  location={workspace.project.location}
                  northAngleDegrees={workspace.project.northAngleDegrees}
                  date={sunDate}
                  minutes={sunMinutes}
                  onDateChange={setSunDate}
                  onMinutesChange={setSunMinutes}
                  onLocationChange={handleUpdateLocation}
                />
              </aside>
            ) : (
              <aside className="ht-panel" aria-label="Alignment manager" style={{ flex: 1 }}>
                <AlignmentPanel layer={alignmentLayer} onLayerChange={setAlignmentLayer} />
              </aside>
            )}
          </div>

          <main
            className={`ht-viewport ht-viewport-${viewMode}`}
            aria-label="Workspace viewport"
            style={
              viewMode === "materials"
                ? { gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr)" }
                : undefined
            }
          >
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
                  ghostObjects={ghostObjects}
                  readOnly={isReadOnlyScenario}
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
                  preferWebGPU={preferWebGPU}
                  ghostObjects={ghostObjects}
                  sunSlot={sunSlot}
                  alignmentSlot={alignmentSlot}
                  customGltfModels={customGltfModels}
                />
              </div>
            )}
            {viewMode === "materials" && (
              <div
                className="ht-viewport-pane"
                style={{
                  overflowY: "auto",
                  padding: "16px 20px",
                  background: "#f8fafc",
                }}
              >
                <div
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    background: "#ffffff",
                    border: "1px solid #cbd5e1",
                    borderRadius: "10px",
                    boxShadow: "0 1px 3px rgba(15, 23, 42, 0.06)",
                  }}
                >
                  <MaterialsPanel
                    projectName={workspace.project.name}
                    walls={activeFloor.walls}
                    rooms={activeFloor.rooms}
                    displayUnitSystem={workspace.project.displayUnitSystem}
                  />
                </div>
              </div>
            )}
          </main>

          <InspectorPanel
            project={workspace.project}
            scenarioName={activeScenario.name}
            floor={activeFloor}
            unitSystem={unitSystem}
            selectedEntity={selectedEntity}
            attachedGlbByObjectId={attachedGlbByObjectId}
            onAttachGlb={handleAttachGlb}
            onClearGlb={handleClearGlb}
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
              handleClearGlb(objectId);
              handleChangeFloor({
                ...activeFloor,
                objects: activeFloor.objects.filter((o) => o.id !== objectId),
              });
              setSelectedEntity(null);
            }}
            onUpdateProvenance={handleUpdateProvenance}
            readOnly={isReadOnlyScenario}
          />
          </div>
          <ScenarioDiffDrawer
            open={diffOpen}
            scenario={activeScenario}
            baseScenarioName={comparisonBaseScenario?.name ?? null}
            diff={displayedDiff}
            loading={diffLoading}
            errorMessage={diffError}
            collisionSummary={collisionSummary}
            showGhostOverlay={showGhostOverlay}
            unitSystem={unitSystem}
            busy={busy || scenarioBusy}
            onToggleGhostOverlay={setShowGhostOverlay}
            onApproveDraft={handleApproveDraft}
            onDiscardDraft={handleDiscardDraft}
            onClose={() => setDiffOpen(false)}
          />
          <AssistantDrawer
            key={workspace.project.id}
            open={assistantOpen}
            projectId={workspace.project.id}
            sendChat={api.sendAssistantChat}
            onInspectScenarioDiff={handleInspectScenarioDiff}
            onClose={() => setAssistantOpen(false)}
          />
        </>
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
