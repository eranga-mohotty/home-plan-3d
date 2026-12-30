# HomeTwin — Canonical Data Model (`docs/DATA_MODEL.md`)

All TypeScript interfaces below must be backed by matching `zod` schemas in `packages/shared-schemas`.
Every numeric dimension and coordinate is in **meters (`m`)** unless the field name ends in `Deg` (degrees) or `Px` (pixels).

---

## 1. Core Value Types & Provenance

```ts
export type MeasurementSourceType =
  | "measured"    // Directly measured with laser/tape/trusted instrument
  | "documented"  // Read from architectural plan or manufacturer spec
  | "inferred"    // Extracted via CV/Vision or derived geometrically
  | "assumed"     // Temporary placeholder chosen by user or AI
  | "unknown";    // Missing / unverified

export interface MeasurementMetadata {
  sourceType: MeasurementSourceType;
  sourceReference?: string;      // e.g. "Laser measure 2026-12-30", "Plan Sheet A1"
  uncertaintyMeters?: number;    // Optional >= 0. Never fabricate if unknown.
  notes?: string;
  verifiedByUser: boolean;
  updatedAt: string;             // ISO-8601 UTC timestamp
}

export interface Point2D {
  x: number; // meters, +X = Plan Right
  z: number; // meters, +Z = Plan Down
}

export interface Point3D {
  x: number; // meters, +X = Plan Right
  y: number; // meters, +Y = Vertical Up
  z: number; // meters, +Z = Plan Down
}

export interface Dimensions3D {
  width: number;  // local X size in meters (> 0)
  height: number; // local Y size in meters (> 0)
  depth: number;  // local Z size in meters (> 0)
}

export interface GeoLocation {
  latitude: number;      // [-90, 90]
  longitude: number;     // [-180, 180]
  ianaTimezone: string;  // e.g. "Asia/Colombo", "America/Los_Angeles"
  label?: string;        // Optional human-friendly label (never auto-sent externally)
}
```

---

## 2. Floor-Plan Reference & Calibration

```ts
export interface CalibrationLine {
  pixelA: { u: number; v: number };
  pixelB: { u: number; v: number };
  knownDistanceMeters: number;  // > 0
  metersPerPixel: number;       // knownDistanceMeters / hypot(u2-u1, v2-v1)
  originPixel: { u: number; v: number }; // Pixel mapped to world (0, 0)
  calibratedAt: string;
}

export interface FloorPlanReference {
  id: string;
  floorId: string;
  fileName: string;
  mimeType: "image/png" | "image/jpeg";
  widthPx: number;
  heightPx: number;
  storageKey: string;           // Relative local path; never expose absolute OS paths in export
  opacity: number;              // [0, 1]
  locked: boolean;
  calibration: CalibrationLine | null; // null => uncalibrated warning banner
}
```

---

## 3. Structural & Spatial Entities

```ts
export type AreaCategory =
  | "living_room"
  | "bedroom"
  | "kitchen"
  | "bathroom"
  | "hallway"
  | "garage"
  | "patio"
  | "pool_area"
  | "garden"
  | "driveway"
  | "other";

export interface Floor {
  id: string;
  name: string;               // e.g. "Ground Floor"
  levelIndex: number;         // 0 = ground, 1 = first upper, -1 = basement
  elevation: number;          // meters relative to project datum (default 0.0)
  ceilingHeight: number;      // default wall height in meters (e.g. 2.7)
}

export interface RoomArea {
  id: string;
  floorId: string;
  name: string;
  category: AreaCategory;
  isOutdoor: boolean;
  boundary: Point2D[];        // Ordered simple polygon (>= 3 vertices, meters)
  measurement: MeasurementMetadata;
}

export type OpeningType = "door" | "window" | "archway" | "sliding_door";

export interface Opening {
  id: string;
  wallId: string;
  type: OpeningType;
  offsetAlongWall: number;    // meters from wall.startPoint to opening start (>= 0)
  width: number;              // meters (> 0)
  height: number;             // meters (> 0)
  sillHeight: number;         // meters from wall bottom (0 for doors)
  swingDirection?: "inward_left" | "inward_right" | "outward_left" | "outward_right" | "none";
  measurement: MeasurementMetadata;
}

export interface Wall {
  id: string;
  floorId: string;
  startPoint: Point2D;
  endPoint: Point2D;
  thickness: number;          // meters (default 0.15 interior, 0.23 exterior; > 0.02)
  height: number;             // meters (> 0.1)
  isExterior: boolean;
  isLoadBearing?: boolean;    // Flags professional review warning if altered
  material?: string;          // e.g. "painted_plaster", "brick", "concrete"
  openings: Opening[];
  measurement: MeasurementMetadata;
}
```

---

## 4. Scene Objects, Shading Structures & Clearance Envelopes

```ts
export type ObjectCategory =
  | "furniture"
  | "appliance"
  | "outdoor_kitchen"
  | "cinema_screen"
  | "pool"
  | "patio_surface"
  | "pergola"
  | "roof"
  | "fence"
  | "plant_tree"
  | "fixture"
  | "walkway"
  | "other";

export type GeometryType =
  | "box"
  | "cylinder"
  | "extruded_polygon"
  | "composite_counter"
  | "pool_basin"
  | "screen_plane"
  | "pergola_frame"
  | "roof_plane"
  | "fence_run";

export type EntityStatus = "existing" | "proposed";

export interface ClearanceEnvelope {
  frontMeters: number;  // Local +Z clearance (e.g. door/cabinet opening, viewing distance)
  backMeters: number;   // Local -Z clearance
  leftMeters: number;   // Local -X clearance
  rightMeters: number;  // Local +X clearance
  topMeters: number;    // Vertical headroom clearance
  reason: string;       // e.g. "Minimum 0.9m pedestrian walkway"
}

export interface SceneObject {
  id: string;
  floorId: string;
  parentAreaId: string | null;
  name: string;
  category: ObjectCategory;
  geometryType: GeometryType;
  position: Point3D;          // Bottom-center in world meters
  rotationDeg: number;        // Clockwise from Plan Up (-Z), in degrees [0, 360)
  dimensions: Dimensions3D;   // meters
  polygon2D?: Point2D[];      // Used when geometryType === "extruded_polygon"
  castsShadow: boolean;       // true for walls, roofs, pergolas, fences, solid furniture
  material?: string;
  colorHex?: string;          // Optional display tint (e.g. "#D9CFC1")
  status: EntityStatus;
  clearance?: ClearanceEnvelope;
  measurement: MeasurementMetadata;
}
```

---

## 5. Project Snapshot, Scenarios & Command Log

```ts
export interface ModelSnapshot {
  floors: Floor[];
  rooms: RoomArea[];
  walls: Wall[];
  objects: SceneObject[];
  floorPlans: FloorPlanReference[];
}

export type ScenarioStatus = "base" | "draft" | "approved" | "archived";

export type ScenarioOperation =
  | { type: "ADD_WALL"; wall: Wall }
  | { type: "UPDATE_WALL"; wallId: string; patch: Partial<Omit<Wall, "id">> }
  | { type: "DELETE_WALL"; wallId: string }
  | { type: "ADD_ROOM"; room: RoomArea }
  | { type: "UPDATE_ROOM"; roomId: string; patch: Partial<Omit<RoomArea, "id">> }
  | { type: "DELETE_ROOM"; roomId: string }
  | { type: "ADD_OBJECT"; object: SceneObject }
  | { type: "UPDATE_OBJECT"; objectId: string; patch: Partial<Omit<SceneObject, "id">> }
  | { type: "MOVE_OBJECT"; objectId: string; position: Point3D }
  | { type: "ROTATE_OBJECT"; objectId: string; rotationDeg: number }
  | { type: "DELETE_OBJECT"; objectId: string };

export interface Scenario {
  id: string;
  projectId: string;
  name: string;
  description?: string;
  baseScenarioId: string | null;
  status: ScenarioStatus;
  snapshot: ModelSnapshot;
  operations: ScenarioOperation[]; // Ordered audit/command log
  assumptions: string[];           // Explicit AI or user assumptions
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  name: string;
  displayUnitSystem: "metric" | "imperial";
  northAngleDegrees: number;       // [0, 360), default 0 (Plan Up = True North)
  location: GeoLocation | null;
  baseScenarioId: string;
  activeScenarioId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectExportEnvelope {
  schemaVersion: "1.0.0";
  exportedAt: string;
  project: Project;
  scenarios: Scenario[];
}
```

---

## 6. SQLite Persistence Schema

Use normalized top-level tables with indexed foreign keys and JSON columns for structured snapshots/operations (kept behind repository interfaces so Postgres or another store can replace SQLite later):

```sql
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  display_unit_system TEXT NOT NULL CHECK (display_unit_system IN ('metric', 'imperial')),
  north_angle_degrees REAL NOT NULL DEFAULT 0,
  location_json TEXT,
  base_scenario_id TEXT NOT NULL,
  active_scenario_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE scenarios (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  base_scenario_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('base', 'draft', 'approved', 'archived')),
  snapshot_json TEXT NOT NULL,
  operations_json TEXT NOT NULL,
  assumptions_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_scenarios_project_id ON scenarios(project_id);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

---

## 7. Validation Invariants (Enforced by `shared-schemas`)

1. `EPSILON = 1e-6` meters.
2. Wall length MUST be `>= 0.05` meters; wall thickness MUST be in `[0.02, 2.0]` meters; wall height MUST be in `[0.2, 20.0]` meters.
3. Opening bounds MUST satisfy:
   - `opening.offsetAlongWall >= 0`
   - `opening.offsetAlongWall + opening.width <= wallLength + EPSILON`
   - `opening.sillHeight >= 0`
   - `opening.sillHeight + opening.height <= wall.height + EPSILON`
   - Openings on the same wall MUST NOT overlap along the wall axis.
4. `RoomArea.boundary` MUST contain at least 3 points and have non-zero area (`>= 0.01 m²`).
5. `SceneObject.dimensions` (`width`, `height`, `depth`) MUST all be strictly `> 0.001` meters.
6. `northAngleDegrees` and `rotationDeg` are normalized to `[0, 360)`.
7. `GeoLocation.latitude` in `[-90, 90]`, `longitude` in `[-180, 180]`, and `ianaTimezone` must be accepted by `Intl.DateTimeFormat(undefined, { timeZone })`.
