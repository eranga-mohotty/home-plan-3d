import {
  applyOperation,
  checkObjectCollisions,
  computeCalibration,
  computeFloorNetArea,
  computeSnapshotDiff,
  GeometryError,
} from "@hometwin/geometry-core";
import {
  FloorPlanMimeTypeSchema,
  FloorPlanReferenceSchema,
  ModelSnapshotSchema,
  NonEmptyStringSchema,
  ProjectExportEnvelopeSchema,
  ProjectSchema,
  RoomAreaSchema,
  SCHEMA_VERSION,
  ScenarioOperationSchema,
  ScenarioSchema,
  ToolCallLogEntrySchema,
  WallSchema,
  type ApprovalResult,
  type CalibrationLine,
  type FloorPlanMimeType,
  type FloorPlanReference,
  type MeasurementMetadata,
  type ModelSnapshot,
  type Project,
  type ProjectExportEnvelope,
  type RoomArea,
  type Scenario,
  type ScenarioDiff,
  type ScenarioOperation,
  type SceneObject,
  type ToolCallLogEntry,
  type Wall,
} from "@hometwin/shared-schemas";
import rawFarmhouse from "../../../../samples/american-farmhouse-extended.hometwin.json";
import rawPoolPatio from "../../../../samples/pool-patio.hometwin.json";
import rawRectRoom from "../../../../samples/rect-room.hometwin.json";
import {
  ApiError,
  type ApiClient,
  type AssistantChatRequest,
  type AssistantChatResponse,
  type CalibrateFloorPlanInput,
  type CreateProjectInput,
  type CreateScenarioDraftInput,
  type DiscardScenarioResult,
  type FloorPlanExtractionResult,
  type HealthResponse,
  type ImportedProjectResult,
  type ProjectSummary,
  type UpdateProjectInput,
  type UpdateScenarioInput,
  type UploadFloorPlanInput,
} from "./api";

const STORE_KEY = "hometwin.browser-demo.v2";
const BLOB_PREFIX = "hometwin.browser-demo.v2.blob:";
const MAX_FLOOR_PLAN_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_DIMENSION_PX = 16_384;
const DEFAULT_CEILING_HEIGHT_METERS = 2.7;
const DEFAULT_FLOOR_PLAN_OPACITY = 0.65;
const STUB_EXTRACTOR_NAME = "browser-demo-plan-extractor";
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

interface DemoStoreState {
  projects: Project[];
  descriptions: Record<string, string | null>;
  scenarios: Scenario[];
  floorPlans: Record<string, FloorPlanReference[]>;
}

interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

class MemoryStorage implements StorageAdapter {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function resolveStorage(provided?: Storage): StorageAdapter {
  if (provided) return provided;
  try {
    const candidate = globalThis.localStorage;
    if (!candidate) return new MemoryStorage();
    const probeKey = `${STORE_KEY}.__probe__`;
    candidate.setItem(probeKey, "1");
    candidate.removeItem(probeKey);
    return candidate;
  } catch {
    return new MemoryStorage();
  }
}

function apiErr(status: number, code: string, message: string, details?: unknown): ApiError {
  return new ApiError({ status, code, message, ...(details !== undefined ? { details } : {}) });
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException("Request aborted", "AbortError");
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function parseOrThrow<T>(
  label: string,
  parseFn: () => { success: true; data: T } | { success: false; error: { issues: unknown } },
): T {
  const result = parseFn();
  if (!result.success) {
    throw apiErr(400, "ERR_VALIDATION", `Invalid ${label}`, result.error.issues);
  }
  return result.data;
}

function mapGeometryError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (error instanceof GeometryError) {
    const status = (error.code as string) === "ERR_NOT_FOUND" ? 404 : 400;
    throw apiErr(status, error.code, error.message);
  }
  throw error;
}

function createSeededState(): DemoStoreState {
  const farmhouse = ProjectExportEnvelopeSchema.parse(rawFarmhouse);
  const pool = ProjectExportEnvelopeSchema.parse(rawPoolPatio);
  const rect = ProjectExportEnvelopeSchema.parse(rawRectRoom);
  return {
    projects: [clone(farmhouse.project), clone(pool.project), clone(rect.project)],
    descriptions: {
      [farmhouse.project.id]: farmhouse.scenarios[0]?.description ?? null,
      [pool.project.id]: pool.scenarios[0]?.description ?? null,
      [rect.project.id]: rect.scenarios[0]?.description ?? null,
    },
    scenarios: [...clone(farmhouse.scenarios), ...clone(pool.scenarios), ...clone(rect.scenarios)],
    floorPlans: {
      [farmhouse.project.id]: clone(farmhouse.scenarios[0]?.snapshot.floorPlans ?? []),
      [pool.project.id]: clone(pool.scenarios[0]?.snapshot.floorPlans ?? []),
      [rect.project.id]: clone(rect.scenarios[0]?.snapshot.floorPlans ?? []),
    },
  };
}

function toProjectSummary(project: Project, description: string | null): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    description,
    unitSystem: project.displayUnitSystem,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function getOrCreateId(map: Map<string, string>, oldId: string): string {
  const existing = map.get(oldId);
  if (existing) return existing;
  const fresh = crypto.randomUUID();
  map.set(oldId, fresh);
  return fresh;
}

interface IdMaps {
  projectId: string;
  scenarios: Map<string, string>;
  floors: Map<string, string>;
  rooms: Map<string, string>;
  walls: Map<string, string>;
  openings: Map<string, string>;
  objects: Map<string, string>;
  floorPlans: Map<string, string>;
}

function remapWall(wall: Wall, maps: IdMaps): Wall {
  const id = getOrCreateId(maps.walls, wall.id);
  return {
    ...wall,
    id,
    floorId: getOrCreateId(maps.floors, wall.floorId),
    openings: wall.openings.map((opening) => ({
      ...opening,
      id: getOrCreateId(maps.openings, opening.id),
      wallId: id,
    })),
  };
}

function remapRoom(room: RoomArea, maps: IdMaps): RoomArea {
  return {
    ...room,
    id: getOrCreateId(maps.rooms, room.id),
    floorId: getOrCreateId(maps.floors, room.floorId),
  };
}

function remapObject(obj: SceneObject, maps: IdMaps): SceneObject {
  return {
    ...obj,
    id: getOrCreateId(maps.objects, obj.id),
    floorId: getOrCreateId(maps.floors, obj.floorId),
    parentAreaId: obj.parentAreaId !== null ? getOrCreateId(maps.rooms, obj.parentAreaId) : null,
  };
}

function remapFloorPlan(plan: FloorPlanReference, maps: IdMaps): FloorPlanReference {
  return {
    ...plan,
    id: getOrCreateId(maps.floorPlans, plan.id),
    floorId: getOrCreateId(maps.floors, plan.floorId),
  };
}

function remapOperation(op: ScenarioOperation, maps: IdMaps): ScenarioOperation {
  switch (op.type) {
    case "ADD_WALL":
      return { type: "ADD_WALL", wall: remapWall(op.wall, maps) };
    case "UPDATE_WALL":
      return {
        type: "UPDATE_WALL",
        wallId: getOrCreateId(maps.walls, op.wallId),
        patch: {
          ...op.patch,
          ...(op.patch.floorId !== undefined ? { floorId: getOrCreateId(maps.floors, op.patch.floorId) } : {}),
          ...(op.patch.openings !== undefined
            ? {
                openings: op.patch.openings.map((o) => ({
                  ...o,
                  id: getOrCreateId(maps.openings, o.id),
                  wallId: getOrCreateId(maps.walls, o.wallId),
                })),
              }
            : {}),
        },
      };
    case "DELETE_WALL":
      return { type: "DELETE_WALL", wallId: getOrCreateId(maps.walls, op.wallId) };
    case "ADD_ROOM":
      return { type: "ADD_ROOM", room: remapRoom(op.room, maps) };
    case "UPDATE_ROOM":
      return {
        type: "UPDATE_ROOM",
        roomId: getOrCreateId(maps.rooms, op.roomId),
        patch: {
          ...op.patch,
          ...(op.patch.floorId !== undefined ? { floorId: getOrCreateId(maps.floors, op.patch.floorId) } : {}),
        },
      };
    case "DELETE_ROOM":
      return { type: "DELETE_ROOM", roomId: getOrCreateId(maps.rooms, op.roomId) };
    case "ADD_OBJECT":
      return { type: "ADD_OBJECT", object: remapObject(op.object, maps) };
    case "UPDATE_OBJECT":
      return {
        type: "UPDATE_OBJECT",
        objectId: getOrCreateId(maps.objects, op.objectId),
        patch: {
          ...op.patch,
          ...(op.patch.floorId !== undefined ? { floorId: getOrCreateId(maps.floors, op.patch.floorId) } : {}),
          ...(op.patch.parentAreaId !== undefined
            ? {
                parentAreaId:
                  op.patch.parentAreaId !== null ? getOrCreateId(maps.rooms, op.patch.parentAreaId) : null,
              }
            : {}),
        },
      };
    case "MOVE_OBJECT":
      return { type: "MOVE_OBJECT", objectId: getOrCreateId(maps.objects, op.objectId), position: op.position };
    case "ROTATE_OBJECT":
      return { type: "ROTATE_OBJECT", objectId: getOrCreateId(maps.objects, op.objectId), rotationDeg: op.rotationDeg };
    case "DELETE_OBJECT":
      return { type: "DELETE_OBJECT", objectId: getOrCreateId(maps.objects, op.objectId) };
  }
}

function remapEnvelopeIds(envelope: ProjectExportEnvelope): ProjectExportEnvelope {
  const maps: IdMaps = {
    projectId: crypto.randomUUID(),
    scenarios: new Map(envelope.scenarios.map((s) => [s.id, crypto.randomUUID()])),
    floors: new Map(),
    rooms: new Map(),
    walls: new Map(),
    openings: new Map(),
    objects: new Map(),
    floorPlans: new Map(),
  };
  const timestamp = nowIso();
  const scenarios = envelope.scenarios.map((scenario) => ({
    ...scenario,
    id: getOrCreateId(maps.scenarios, scenario.id),
    projectId: maps.projectId,
    baseScenarioId: scenario.baseScenarioId !== null ? getOrCreateId(maps.scenarios, scenario.baseScenarioId) : null,
    snapshot: {
      floors: scenario.snapshot.floors.map((floor) => ({ ...floor, id: getOrCreateId(maps.floors, floor.id) })),
      rooms: scenario.snapshot.rooms.map((room) => remapRoom(room, maps)),
      walls: scenario.snapshot.walls.map((wall) => remapWall(wall, maps)),
      objects: scenario.snapshot.objects.map((obj) => remapObject(obj, maps)),
      floorPlans: scenario.snapshot.floorPlans.map((plan) => remapFloorPlan(plan, maps)),
    },
    operations: scenario.operations.map((op) => remapOperation(op, maps)),
    updatedAt: timestamp,
  }));
  const project: Project = {
    ...envelope.project,
    id: maps.projectId,
    baseScenarioId: getOrCreateId(maps.scenarios, envelope.project.baseScenarioId),
    activeScenarioId: getOrCreateId(maps.scenarios, envelope.project.activeScenarioId),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  return ProjectExportEnvelopeSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    exportedAt: timestamp,
    project,
    scenarios,
  });
}

function decodeBase64(raw: string): { cleanBase64: string; bytes: Uint8Array } {
  const stripped = raw.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (stripped.length === 0 || stripped.length % 4 !== 0 || !BASE64_REGEX.test(stripped)) {
    throw apiErr(400, "ERR_VALIDATION", "Invalid base64 encoding in dataBase64");
  }
  let binary: string;
  try {
    binary = atob(stripped);
  } catch {
    throw apiErr(400, "ERR_VALIDATION", "Invalid base64 encoding in dataBase64");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { cleanBase64: stripped, bytes };
}

function parsePngDimensions(bytes: Uint8Array): { widthPx: number; heightPx: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.byteLength < 24) return null;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return null;
  }
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const widthPx = view.getUint32(16, false);
  const heightPx = view.getUint32(20, false);
  return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null;
}

function parseJpegDimensions(bytes: Uint8Array): { widthPx: number; heightPx: number } | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 3 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return null;
    const marker = bytes[offset];
    offset += 1;
    if (marker === undefined || marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 1 >= bytes.byteLength) return null;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (segmentLength < 7) return null;
      const heightPx = view.getUint16(offset + 3, false);
      const widthPx = view.getUint16(offset + 5, false);
      return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null;
    }
    offset += segmentLength;
  }
  return null;
}

function validateFloorPlanImage(
  mimeType: FloorPlanMimeType,
  dataBase64: string,
): { dataUrl: string; widthPx: number; heightPx: number } {
  const { cleanBase64, bytes } = decodeBase64(dataBase64);
  if (bytes.byteLength === 0) throw apiErr(400, "ERR_VALIDATION", "Floor plan image is empty");
  if (bytes.byteLength > MAX_FLOOR_PLAN_BYTES) {
    throw apiErr(413, "ERR_PAYLOAD_TOO_LARGE", "Floor plan exceeds the 25 MB maximum file size.");
  }
  const dims = mimeType === "image/png" ? parsePngDimensions(bytes) : parseJpegDimensions(bytes);
  if (!dims || dims.widthPx > MAX_IMAGE_DIMENSION_PX || dims.heightPx > MAX_IMAGE_DIMENSION_PX) {
    throw apiErr(415, "ERR_UNSUPPORTED_FORMAT", `File bytes are not a valid ${mimeType} image.`);
  }
  return { dataUrl: `data:${mimeType};base64,${cleanBase64}`, widthPx: dims.widthPx, heightPx: dims.heightPx };
}

function buildInferredMeta(notes: string, updatedAt: string): MeasurementMetadata {
  return {
    sourceType: "inferred",
    sourceReference: `${STUB_EXTRACTOR_NAME} synthetic 4m x 3m template`,
    uncertaintyMeters: 0.25,
    notes,
    verifiedByUser: false,
    updatedAt,
  };
}

function buildExtractionResult(asset: FloorPlanReference): FloorPlanExtractionResult {
  const updatedAt = nowIso();
  const prefix = `demo-${asset.floorId}`;
  const wallNorthId = `${prefix}-wall-north`;
  const wallSouthId = `${prefix}-wall-south`;
  const walls: Wall[] = [
    WallSchema.parse({
      id: wallNorthId,
      floorId: asset.floorId,
      startPoint: { x: 0, z: 0 },
      endPoint: { x: 4, z: 0 },
      thickness: 0.2,
      height: DEFAULT_CEILING_HEIGHT_METERS,
      isExterior: true,
      isLoadBearing: true,
      openings: [{
        id: `${prefix}-window-1`,
        wallId: wallNorthId,
        type: "window",
        offsetAlongWall: 1.25,
        width: 1.5,
        height: 1.2,
        sillHeight: 0.9,
        swingDirection: "none",
        measurement: buildInferredMeta("Placeholder window candidate; confirm dimensions before accepting.", updatedAt),
      }],
      measurement: buildInferredMeta("Placeholder exterior wall candidate (4.0m).", updatedAt),
    }),
    WallSchema.parse({
      id: `${prefix}-wall-east`,
      floorId: asset.floorId,
      startPoint: { x: 4, z: 0 },
      endPoint: { x: 4, z: 3 },
      thickness: 0.15,
      height: DEFAULT_CEILING_HEIGHT_METERS,
      isExterior: false,
      openings: [],
      measurement: buildInferredMeta("Placeholder interior wall candidate (3.0m).", updatedAt),
    }),
    WallSchema.parse({
      id: wallSouthId,
      floorId: asset.floorId,
      startPoint: { x: 4, z: 3 },
      endPoint: { x: 0, z: 3 },
      thickness: 0.15,
      height: DEFAULT_CEILING_HEIGHT_METERS,
      isExterior: false,
      openings: [{
        id: `${prefix}-door-1`,
        wallId: wallSouthId,
        type: "door",
        offsetAlongWall: 0.5,
        width: 0.9,
        height: 2.1,
        sillHeight: 0,
        swingDirection: "inward_left",
        measurement: buildInferredMeta("Placeholder door candidate; confirm swing and width before accepting.", updatedAt),
      }],
      measurement: buildInferredMeta("Placeholder interior wall candidate (4.0m).", updatedAt),
    }),
    WallSchema.parse({
      id: `${prefix}-wall-west`,
      floorId: asset.floorId,
      startPoint: { x: 0, z: 3 },
      endPoint: { x: 0, z: 0 },
      thickness: 0.2,
      height: DEFAULT_CEILING_HEIGHT_METERS,
      isExterior: true,
      isLoadBearing: true,
      openings: [],
      measurement: buildInferredMeta("Placeholder exterior wall candidate (3.0m).", updatedAt),
    }),
  ];
  const rooms: RoomArea[] = [
    RoomAreaSchema.parse({
      id: `${prefix}-room-1`,
      floorId: asset.floorId,
      name: "Inferred Room (Demo)",
      category: "other",
      isOutdoor: false,
      boundary: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 3 }, { x: 0, z: 3 }],
      measurement: buildInferredMeta("Placeholder 4.0m x 3.0m room polygon candidate.", updatedAt),
    }),
  ];
  const warnings = [
    "Browser demo extractor returns a deterministic 4m x 3m template and does not inspect image pixels.",
    ...(asset.calibration === null
      ? ["No scale calibration provided; candidate dimensions are uncalibrated estimates."]
      : []),
  ];
  return {
    extractorName: STUB_EXTRACTOR_NAME,
    candidates: {
      walls,
      rooms,
      warnings,
      confidenceNotes: [
        "All candidates are low-confidence synthetic placeholders tagged as inferred.",
        "Explicit user verification is required before adding candidates to the floor.",
      ],
    },
  };
}

function choosePergolaPosition(snapshot: ModelSnapshot, floorId: string): { x: number; y: number; z: number } {
  const floor = snapshot.floors.find((f) => f.id === floorId) ?? snapshot.floors[0];
  const elevation = floor?.elevation ?? 0;
  const patio = snapshot.rooms.find((r) => r.floorId === floorId && r.category === "patio");
  if (patio && patio.boundary.length > 0) {
    const xs = patio.boundary.map((p) => p.x);
    const zs = patio.boundary.map((p) => p.z);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: elevation, z: Math.max(...zs) + 2.2 };
  }
  const walls = snapshot.walls.filter((w) => w.floorId === floorId);
  if (walls.length > 0) {
    const xs = walls.flatMap((w) => [w.startPoint.x, w.endPoint.x]);
    const zs = walls.flatMap((w) => [w.startPoint.z, w.endPoint.z]);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: elevation, z: Math.max(...zs) + 2.4 };
  }
  return { x: 2.0, y: elevation, z: 2.0 };
}

function makeToolLogEntry(
  toolName: string,
  args: Record<string, unknown>,
  data: unknown,
  warnings: string[] = [],
): ToolCallLogEntry {
  return ToolCallLogEntrySchema.parse({
    id: crypto.randomUUID(),
    toolName,
    arguments: args,
    result: { ok: true, toolName, data, warnings, errors: [] },
    timestamp: nowIso(),
  });
}

function isStoredState(value: unknown): value is DemoStoreState {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    Array.isArray(rec.projects) &&
    Array.isArray(rec.scenarios) &&
    typeof rec.descriptions === "object" &&
    rec.descriptions !== null &&
    typeof rec.floorPlans === "object" &&
    rec.floorPlans !== null
  );
}

export function createLocalDemoApiClient(storage?: Storage): ApiClient {
  const adapter = resolveStorage(storage);
  const memoryBlobs = new Map<string, string>();
  let state: DemoStoreState | null = null;

  function loadState(): DemoStoreState {
    if (state) return state;
    const raw = adapter.getItem(STORE_KEY);
    if (raw !== null) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isStoredState(parsed)) {
          state = parsed;
          return state;
        }
      } catch {
        // Fall through to re-seed corrupted browser storage.
      }
    }
    state = createSeededState();
    saveState();
    return state;
  }

  function saveState(): void {
    if (!state) return;
    try {
      adapter.setItem(STORE_KEY, JSON.stringify(state));
    } catch {
      // Keep running in memory if storage quota is exceeded or blocked.
    }
  }

  const blobKey = (projectId: string, assetId: string): string => `${BLOB_PREFIX}${projectId}:${assetId}`;

  function saveBlob(projectId: string, assetId: string, dataUrl: string): void {
    const key = blobKey(projectId, assetId);
    memoryBlobs.set(key, dataUrl);
    try {
      adapter.setItem(key, dataUrl);
    } catch {
      // Retain in-memory blob for the active session when quota is full.
    }
  }

  function readBlob(projectId: string, assetId: string): string {
    const key = blobKey(projectId, assetId);
    return memoryBlobs.get(key) ?? adapter.getItem(key) ?? "";
  }

  function deleteBlob(projectId: string, assetId: string): void {
    const key = blobKey(projectId, assetId);
    memoryBlobs.delete(key);
    try {
      adapter.removeItem(key);
    } catch {
      // Ignore storage removal errors.
    }
  }

  function requireProject(projectId: string): Project {
    const project = loadState().projects.find((p) => p.id === projectId);
    if (!project) throw apiErr(404, "ERR_NOT_FOUND", `Project "${projectId}" not found.`);
    return project;
  }

  function requireScenario(projectId: string, scenarioId: string): Scenario {
    requireProject(projectId);
    const scenario = loadState().scenarios.find((s) => s.projectId === projectId && s.id === scenarioId);
    if (!scenario) throw apiErr(404, "ERR_NOT_FOUND", `Scenario "${scenarioId}" not found.`);
    return scenario;
  }

  function requireFloorPlan(projectId: string, assetId: string): FloorPlanReference {
    requireProject(projectId);
    const list = loadState().floorPlans[projectId] ?? [];
    const asset = list.find((a) => a.id === assetId);
    if (!asset) throw apiErr(404, "ERR_NOT_FOUND", `Floor plan "${assetId}" not found.`);
    return asset;
  }

  function findBaselineScenario(project: Project, target: Scenario): Scenario {
    const store = loadState();
    if (target.baseScenarioId) {
      const byRef = store.scenarios.find((s) => s.projectId === project.id && s.id === target.baseScenarioId);
      if (byRef) return byRef;
    }
    return (
      store.scenarios.find((s) => s.projectId === project.id && s.id === project.baseScenarioId) ??
      store.scenarios.find((s) => s.projectId === project.id && (s.status === "base" || s.status === "approved")) ??
      target
    );
  }

  return {
    async getHealth(signal?: AbortSignal): Promise<HealthResponse> {
      assertNotAborted(signal);
      return {
        status: "ok",
        service: "hometwin-browser-demo",
        schemaVersion: SCHEMA_VERSION,
        timestamp: nowIso(),
      };
    },

    async listProjects(signal?: AbortSignal): Promise<ProjectSummary[]> {
      assertNotAborted(signal);
      const store = loadState();
      return [...store.projects]
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .map((project) => toProjectSummary(project, store.descriptions[project.id] ?? null));
    },

    async getProject(id: string, signal?: AbortSignal): Promise<Project> {
      assertNotAborted(signal);
      return clone(requireProject(id));
    },

    async createProject(input: CreateProjectInput, signal?: AbortSignal): Promise<Project> {
      assertNotAborted(signal);
      const store = loadState();
      const timestamp = nowIso();
      const id = input.id ?? crypto.randomUUID();
      if (store.projects.some((p) => p.id === id)) {
        throw apiErr(409, "ERR_CONFLICT", `Project "${id}" already exists.`);
      }
      const baseScenarioId = input.baseScenarioId ?? crypto.randomUUID();
      const activeScenarioId = input.activeScenarioId ?? baseScenarioId;
      const project = parseOrThrow("project", () =>
        ProjectSchema.safeParse({
          id,
          name: input.name,
          displayUnitSystem: input.displayUnitSystem ?? "metric",
          northAngleDegrees: input.northAngleDegrees ?? 0,
          location: input.location ?? null,
          baseScenarioId,
          activeScenarioId,
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      );
      const baseScenario = ScenarioSchema.parse({
        id: baseScenarioId,
        projectId: project.id,
        name: "Base",
        baseScenarioId: null,
        status: "base",
        snapshot: {
          floors: [{ id: crypto.randomUUID(), name: "Ground Floor", levelIndex: 0, elevation: 0, ceilingHeight: DEFAULT_CEILING_HEIGHT_METERS }],
          rooms: [],
          walls: [],
          objects: [],
          floorPlans: [],
        },
        operations: [],
        assumptions: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      store.projects = [project, ...store.projects];
      store.descriptions[project.id] = input.description ?? null;
      store.scenarios = [...store.scenarios, baseScenario];
      store.floorPlans[project.id] = [];
      saveState();
      return clone(project);
    },

    async updateProject(id: string, patch: UpdateProjectInput, signal?: AbortSignal): Promise<Project> {
      assertNotAborted(signal);
      const store = loadState();
      const existing = requireProject(id);
      const { description, ...projectPatch } = patch;
      const next = parseOrThrow("project update", () =>
        ProjectSchema.safeParse({ ...existing, ...projectPatch, id: existing.id, updatedAt: nowIso() }),
      );
      store.projects = store.projects.map((p) => (p.id === id ? next : p));
      if (description !== undefined) store.descriptions[id] = description;
      saveState();
      return clone(next);
    },

    async deleteProject(id: string, signal?: AbortSignal): Promise<void> {
      assertNotAborted(signal);
      const store = loadState();
      requireProject(id);
      for (const asset of store.floorPlans[id] ?? []) deleteBlob(id, asset.id);
      store.projects = store.projects.filter((p) => p.id !== id);
      store.scenarios = store.scenarios.filter((s) => s.projectId !== id);
      Reflect.deleteProperty(store.descriptions, id);
      Reflect.deleteProperty(store.floorPlans, id);
      saveState();
    },

    async exportProject(id: string, signal?: AbortSignal): Promise<ProjectExportEnvelope> {
      assertNotAborted(signal);
      const project = requireProject(id);
      const scenarios = loadState().scenarios.filter((s) => s.projectId === id);
      return clone(
        ProjectExportEnvelopeSchema.parse({
          schemaVersion: SCHEMA_VERSION,
          exportedAt: nowIso(),
          project,
          scenarios,
        }),
      );
    },

    async importProject(envelope: ProjectExportEnvelope, signal?: AbortSignal): Promise<ImportedProjectResult> {
      assertNotAborted(signal);
      const validated = parseOrThrow("project export envelope", () =>
        ProjectExportEnvelopeSchema.safeParse(envelope),
      );
      const remapped = remapEnvelopeIds(validated);
      const store = loadState();
      store.projects = [remapped.project, ...store.projects];
      store.descriptions[remapped.project.id] = remapped.scenarios[0]?.description ?? null;
      store.scenarios = [...store.scenarios, ...remapped.scenarios];
      store.floorPlans[remapped.project.id] = clone(remapped.scenarios[0]?.snapshot.floorPlans ?? []);
      saveState();
      return { project: clone(remapped.project), scenarios: clone(remapped.scenarios) };
    },

    async listScenarios(projectId: string, signal?: AbortSignal): Promise<Scenario[]> {
      assertNotAborted(signal);
      requireProject(projectId);
      return clone(loadState().scenarios.filter((s) => s.projectId === projectId));
    },

    async getScenario(projectId: string, scenarioId: string, signal?: AbortSignal): Promise<Scenario> {
      assertNotAborted(signal);
      return clone(requireScenario(projectId, scenarioId));
    },

    async updateScenario(
      projectId: string,
      scenarioId: string,
      patch: UpdateScenarioInput,
      signal?: AbortSignal,
    ): Promise<Scenario> {
      assertNotAborted(signal);
      const store = loadState();
      const target = requireScenario(projectId, scenarioId);
      if (target.status === "archived" || target.status === "approved") {
        throw apiErr(409, "ERR_SCENARIO_READONLY", `Scenario "${target.name}" (${target.status}) is read-only.`);
      }
      const snapshot =
        patch.snapshot !== undefined
          ? parseOrThrow("model snapshot", () => ModelSnapshotSchema.safeParse(patch.snapshot))
          : target.snapshot;
      const updated = parseOrThrow("scenario update", () =>
        ScenarioSchema.safeParse({
          ...target,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.assumptions !== undefined ? { assumptions: patch.assumptions } : {}),
          snapshot,
          updatedAt: nowIso(),
        }),
      );
      store.scenarios = store.scenarios.map((s) => (s.id === scenarioId ? updated : s));
      saveState();
      return clone(updated);
    },

    async createScenarioDraft(
      projectId: string,
      input: CreateScenarioDraftInput,
      signal?: AbortSignal,
    ): Promise<Scenario> {
      assertNotAborted(signal);
      const store = loadState();
      const project = requireProject(projectId);
      const name = parseOrThrow("draft name", () => NonEmptyStringSchema.safeParse(input.name));
      const sourceId = input.baseScenarioId ?? project.activeScenarioId;
      const source = requireScenario(projectId, sourceId);
      const timestamp = nowIso();
      const draft = parseOrThrow("draft scenario", () =>
        ScenarioSchema.safeParse({
          id: crypto.randomUUID(),
          projectId,
          name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          baseScenarioId: source.id,
          status: "draft",
          snapshot: clone(source.snapshot),
          operations: [],
          assumptions: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      );
      store.scenarios = [...store.scenarios, draft];
      saveState();
      return clone(draft);
    },

    async applyScenarioOperation(
      projectId: string,
      scenarioId: string,
      operation: ScenarioOperation,
      signal?: AbortSignal,
    ): Promise<Scenario> {
      assertNotAborted(signal);
      const store = loadState();
      const target = requireScenario(projectId, scenarioId);
      if (target.status !== "draft") {
        throw apiErr(
          409,
          "ERR_SCENARIO_READONLY",
          `Cannot apply operations to non-draft scenario "${target.name}" (${target.status}).`,
        );
      }
      const validatedOp = parseOrThrow("scenario operation", () => ScenarioOperationSchema.safeParse(operation));
      let nextSnapshot: ModelSnapshot;
      try {
        nextSnapshot = applyOperation(target.snapshot, validatedOp);
      } catch (error) {
        mapGeometryError(error);
      }
      const checkedSnapshot = parseOrThrow("model snapshot", () => ModelSnapshotSchema.safeParse(nextSnapshot));
      const updated: Scenario = {
        ...target,
        snapshot: checkedSnapshot,
        operations: [...target.operations, clone(validatedOp)],
        updatedAt: nowIso(),
      };
      store.scenarios = store.scenarios.map((s) => (s.id === scenarioId ? updated : s));
      saveState();
      return clone(updated);
    },

    async getScenarioDiff(projectId: string, scenarioId: string, signal?: AbortSignal): Promise<ScenarioDiff> {
      assertNotAborted(signal);
      const project = requireProject(projectId);
      const target = requireScenario(projectId, scenarioId);
      const baseline = findBaselineScenario(project, target);
      return clone(computeSnapshotDiff(baseline.snapshot, target.snapshot));
    },

    async approveScenario(projectId: string, scenarioId: string, signal?: AbortSignal): Promise<ApprovalResult> {
      assertNotAborted(signal);
      const store = loadState();
      const project = requireProject(projectId);
      const target = requireScenario(projectId, scenarioId);
      if (target.status !== "draft") {
        throw apiErr(409, "ERR_SCENARIO_READONLY", `Only draft scenarios can be approved (got "${target.status}").`);
      }
      const prior = store.scenarios.find(
        (s) => s.projectId === projectId && s.id !== scenarioId && (s.status === "base" || s.status === "approved"),
      );
      const approvedAt = nowIso();
      store.scenarios = store.scenarios.map((s) => {
        if (s.projectId !== projectId) return s;
        if (s.id === scenarioId) return { ...s, status: "approved", updatedAt: approvedAt };
        if (s.status === "base" || s.status === "approved") return { ...s, status: "archived", updatedAt: approvedAt };
        return s;
      });
      store.projects = store.projects.map((p) =>
        p.id === project.id
          ? { ...p, baseScenarioId: scenarioId, activeScenarioId: scenarioId, updatedAt: approvedAt }
          : p,
      );
      saveState();
      return {
        approvedScenarioId: scenarioId,
        archivedScenarioId: prior?.id ?? scenarioId,
        status: "approved",
        approvedAt,
      };
    },

    async discardScenario(
      projectId: string,
      scenarioId: string,
      signal?: AbortSignal,
    ): Promise<DiscardScenarioResult> {
      assertNotAborted(signal);
      const store = loadState();
      const project = requireProject(projectId);
      const target = requireScenario(projectId, scenarioId);
      if (target.status !== "draft") {
        throw apiErr(409, "ERR_SCENARIO_READONLY", `Only draft scenarios can be discarded (got "${target.status}").`);
      }
      const fallback = findBaselineScenario(project, target);
      const activeScenarioId = fallback.id !== scenarioId ? fallback.id : project.baseScenarioId;
      const timestamp = nowIso();
      store.scenarios = store.scenarios.map((s) =>
        s.id === scenarioId ? { ...s, status: "archived", updatedAt: timestamp } : s,
      );
      store.projects = store.projects.map((p) =>
        p.id === projectId ? { ...p, activeScenarioId, updatedAt: timestamp } : p,
      );
      saveState();
      return { discardedScenarioId: scenarioId, status: "archived", activeScenarioId };
    },

    getFloorPlanFileUrl(projectId: string, assetId: string): string {
      return readBlob(projectId, assetId);
    },

    async listFloorPlans(projectId: string, signal?: AbortSignal): Promise<FloorPlanReference[]> {
      assertNotAborted(signal);
      requireProject(projectId);
      return clone(loadState().floorPlans[projectId] ?? []);
    },

    async uploadFloorPlan(
      projectId: string,
      input: UploadFloorPlanInput,
      signal?: AbortSignal,
    ): Promise<FloorPlanReference> {
      assertNotAborted(signal);
      const store = loadState();
      requireProject(projectId);
      const mimeType = parseOrThrow("mimeType", () => FloorPlanMimeTypeSchema.safeParse(input.mimeType));
      const { dataUrl, widthPx, heightPx } = validateFloorPlanImage(mimeType, input.dataBase64);
      const id = crypto.randomUUID();
      const ext = mimeType === "image/png" ? "png" : "jpg";
      const asset = parseOrThrow("floor plan reference", () =>
        FloorPlanReferenceSchema.safeParse({
          id,
          floorId: input.floorId,
          fileName: input.fileName,
          mimeType,
          widthPx,
          heightPx,
          storageKey: `demo/${projectId}/${id}.${ext}`,
          opacity: DEFAULT_FLOOR_PLAN_OPACITY,
          locked: false,
          calibration: null,
        }),
      );
      saveBlob(projectId, id, dataUrl);
      store.floorPlans[projectId] = [...(store.floorPlans[projectId] ?? []), asset];
      saveState();
      return clone(asset);
    },

    async calibrateFloorPlan(
      projectId: string,
      assetId: string,
      input: CalibrateFloorPlanInput,
      signal?: AbortSignal,
    ): Promise<FloorPlanReference> {
      assertNotAborted(signal);
      const store = loadState();
      const existing = requireFloorPlan(projectId, assetId);
      let calibrationResult;
      try {
        calibrationResult = computeCalibration(input.pixelA, input.pixelB, input.knownDistanceMeters);
      } catch (error) {
        mapGeometryError(error);
      }
      const calibration: CalibrationLine = {
        pixelA: calibrationResult.pixelA,
        pixelB: calibrationResult.pixelB,
        knownDistanceMeters: calibrationResult.knownDistanceMeters,
        metersPerPixel: calibrationResult.metersPerPixel,
        originPixel: input.originPixel ?? { u: 0, v: 0 },
        calibratedAt: nowIso(),
      };
      const updated = parseOrThrow("calibrated floor plan", () =>
        FloorPlanReferenceSchema.safeParse({ ...existing, calibration }),
      );
      store.floorPlans[projectId] = (store.floorPlans[projectId] ?? []).map((a) =>
        a.id === assetId ? updated : a,
      );
      saveState();
      return clone(updated);
    },

    async extractFloorPlanCandidates(
      projectId: string,
      assetId: string,
      signal?: AbortSignal,
    ): Promise<FloorPlanExtractionResult> {
      assertNotAborted(signal);
      const asset = requireFloorPlan(projectId, assetId);
      return buildExtractionResult(asset);
    },

    async deleteFloorPlan(projectId: string, assetId: string, signal?: AbortSignal): Promise<void> {
      assertNotAborted(signal);
      const store = loadState();
      requireFloorPlan(projectId, assetId);
      deleteBlob(projectId, assetId);
      store.floorPlans[projectId] = (store.floorPlans[projectId] ?? []).filter((a) => a.id !== assetId);
      saveState();
    },

    async sendAssistantChat(
      projectId: string,
      input: AssistantChatRequest,
      signal?: AbortSignal,
    ): Promise<AssistantChatResponse> {
      assertNotAborted(signal);
      const provider = input.provider ?? "fake";
      if (provider !== "fake" && !input.allowRemoteAi) {
        throw apiErr(
          403,
          "ERR_PRIVACY_BLOCKED",
          "Remote AI is disabled. Enable 'Allow Remote AI' or use Local Demo (Fake).",
        );
      }
      if (provider !== "fake") {
        throw apiErr(
          400,
          "ERR_UNSUPPORTED",
          "Live remote AI providers (Gemini/OpenAI/Anthropic) require the local Node backend so API keys stay off the public frontend. Use Local Demo here, or run `GEMINI_API_KEY=... pnpm dev` locally.",
        );
      }

      const store = loadState();
      const project = requireProject(projectId);
      const baseline =
        store.scenarios.find((s) => s.projectId === projectId && s.id === project.baseScenarioId) ??
        store.scenarios.find((s) => s.projectId === projectId && (s.status === "base" || s.status === "approved")) ??
        store.scenarios.find((s) => s.projectId === projectId);
      if (!baseline) throw apiErr(404, "ERR_NOT_FOUND", `Project "${projectId}" has no scenarios.`);

      const floor = baseline.snapshot.floors[0];
      if (!floor) throw apiErr(400, "ERR_INVALID_GEOMETRY", "Active baseline has no floors.");

      const timestamp = nowIso();
      const netAreaSqM = computeFloorNetArea(baseline.snapshot.rooms);
      const assumptions = [
        "Assumed 3.6 m × 2.8 m × 2.6 m teak timber pergola footprint placed clear of existing structures.",
        "Demo mode generated a deterministic proposal locally in your browser (zero backend or API calls).",
      ];
      const position = choosePergolaPosition(baseline.snapshot, floor.id);
      const pergola: SceneObject = {
        id: crypto.randomUUID(),
        floorId: floor.id,
        parentAreaId: null,
        name: "Proposed Patio Pergola",
        category: "pergola",
        geometryType: "pergola_frame",
        position,
        rotationDeg: 0,
        dimensions: { width: 3.6, height: 2.6, depth: 2.8 },
        castsShadow: true,
        material: "teak_timber",
        colorHex: "#8B5E3C",
        status: "proposed",
        measurement: {
          sourceType: "assumed",
          sourceReference: "browser-demo-fake deterministic renovation proposal",
          notes: assumptions[0],
          verifiedByUser: false,
          updatedAt: timestamp,
        },
      };
      const addOp: ScenarioOperation = { type: "ADD_OBJECT", object: pergola };
      const draftSnapshot = applyOperation(baseline.snapshot, addOp);
      const draft: Scenario = ScenarioSchema.parse({
        id: crypto.randomUUID(),
        projectId,
        name: "AI Proposal — Patio Pergola",
        description: `Browser demo proposal generated for: ${input.message}`,
        baseScenarioId: baseline.id,
        status: "draft",
        snapshot: draftSnapshot,
        operations: [addOp],
        assumptions,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      store.scenarios = [...store.scenarios, draft];
      saveState();

      const floorObjects = draftSnapshot.objects.filter((o) => o.floorId === floor.id);
      const floorWalls = draftSnapshot.walls.filter((w) => w.floorId === floor.id);
      const collisions = checkObjectCollisions(floorObjects, floorWalls, floor.elevation);
      const totalIssues = collisions.solidCollisions.length + collisions.clearanceViolations.length;
      const collisionWarnings = [
        ...collisions.solidCollisions.map((c) => c.detail),
        ...collisions.clearanceViolations.map((c) => c.detail),
      ];
      const toolCallLog: ToolCallLogEntry[] = [
        makeToolLogEntry("get_project_summary", { projectId }, {
          baselineScenarioId: baseline.id,
          floorCount: baseline.snapshot.floors.length,
          roomCount: baseline.snapshot.rooms.length,
          wallCount: baseline.snapshot.walls.length,
          objectCount: baseline.snapshot.objects.length,
          netAreaSqMeters: Number(netAreaSqM.toFixed(2)),
        }),
        makeToolLogEntry("create_scenario_draft", { name: draft.name, baseScenarioId: baseline.id }, {
          scenarioId: draft.id,
          status: draft.status,
        }),
        makeToolLogEntry("apply_operations", { scenarioId: draft.id, operations: [addOp] }, {
          appliedCount: 1,
          objectId: pergola.id,
          geometryType: pergola.geometryType,
          status: pergola.status,
          sourceType: pergola.measurement.sourceType,
        }),
        makeToolLogEntry(
          "check_collisions",
          { scenarioId: draft.id, floorId: floor.id },
          {
            solidCollisionCount: collisions.solidCollisions.length,
            clearanceViolationCount: collisions.clearanceViolations.length,
            totalIssues,
          },
          collisionWarnings,
        ),
      ];

      return {
        reply:
          `Created draft "${draft.name}" with a proposed 3.6 m × 2.8 m pergola ` +
          `at (${position.x.toFixed(1)}, ${position.z.toFixed(1)}) m (tagged assumed / unverified). ` +
          `Collision check found ${collisions.solidCollisions.length} solid overlap(s) and ` +
          `${collisions.clearanceViolations.length} clearance warning(s).`,
        toolCallLog,
        createdDraftScenarioId: draft.id,
        assumptions,
        turnsUsed: 4,
        providerName: "browser-demo-fake",
        isRemote: false,
      };
    },
  };
}
