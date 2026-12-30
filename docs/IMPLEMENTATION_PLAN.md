# HomeTwin — Step-by-Step Implementation Plan (`docs/IMPLEMENTATION_PLAN.md`)

Execute tasks **strictly in order**, one Task ID per step.
Do not proceed to the next task until the current task's **Verify** gate passes cleanly.

---

## Phase 0 — Repository Scaffold & 3D Proof of Concept
**Goal:** Runnable workspace, locked coordinate math, and a 3D room driven purely by JSON data.

### P0.1 — Monorepo Scaffold & Tooling
- **Create:**
  - Root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.eslintrc` / `eslint.config.js`, `.gitignore`, `README.md`.
  - Skeleton packages: `packages/shared-schemas`, `packages/geometry-core`, `apps/backend`, `apps/frontend`.
- **Rules:** Pin dependencies per `AGENTS.md`. Do NOT create empty placeholder feature folders yet.
- **Verify:** `pnpm install && pnpm build && pnpm lint && pnpm test` all exit 0.

### P0.2 — Shared Schemas & Core Geometry Proof
- **Create:**
  - `packages/shared-schemas/src/geometry.ts` (`Point2D`, `Point3D`, `Dimensions3D`, `MeasurementMetadata`, `Wall`, `Opening`, `RoomArea`).
  - `packages/geometry-core/src/units.ts` (`degToRad`, `radToDeg`, `metersToFeet`, `feetToMeters`, `EPSILON`).
  - `packages/geometry-core/src/polygon.ts` (`wallLength`, `wallAngleRad`, `polygonArea`, `polygonPerimeter`).
  - Unit tests matching `docs/TEST_FIXTURES_SPEC.md` Sections 1 & 2.
- **Verify:** `pnpm test` passes all geometry assertions within `1e-6`.

### P0.3 — Thin Renderer Factory & JSON-Driven 3D Room Proof
- **Create:**
  - `apps/frontend/src/three/createRenderer.ts` (`WebGLRenderer` default + optional `WebGPURenderer` fallback; no `PCFSoftShadowMap`, no `THREE.Clock`, no custom GLSL shaders).
  - `apps/frontend/src/three/RoomPreview.tsx` rendering walls and floor from `samples/rect-room.hometwin.json` with live numeric controls for room width, depth, and ceiling height.
  - Minimal Fastify health endpoint `GET /api/health` in `apps/backend/src/server.ts`.
- **Verify:** `pnpm dev` launches both backend and frontend; 3D room renders with zero console errors; editing dimensions updates geometry live; `pnpm build && pnpm test` pass.

---

## Phase 1 — Core Data Model, SQLite Persistence & 2D/3D Workspace
**Goal:** Full project CRUD, wall opening segmentation, synchronized 2D/3D editor, and portable JSON import/export.

### P1.1 — Full Domain Schemas & Invariant Validators
- **Create:** Complete Zod schemas in `packages/shared-schemas` matching `docs/DATA_MODEL.md` (`Project`, `Floor`, `RoomArea`, `Wall`, `Opening`, `SceneObject`, `ClearanceEnvelope`, `Scenario`, `ScenarioOperation`, `ProjectExportEnvelope`).
- **Verify:** Unit tests validate both `samples/rect-room.hometwin.json` and `samples/pool-patio.hometwin.json` and reject invalid wall lengths, out-of-bounds openings, and negative dimensions.

### P1.2 — Wall Segmentation Builder (Doors & Windows)
- **Create:** `packages/geometry-core/src/wall-segments.ts` implementing the deterministic sweep algorithm from `docs/ARCHITECTURE.md` Section 4.2.
- **Verify:** Unit tests pass all assertions in `docs/TEST_FIXTURES_SPEC.md` Section 3 (segments, dimensions, net wall area).

### P1.3 — SQLite Persistence & Project REST API
- **Create:**
  - `apps/backend/src/infrastructure/db/` (SQLite connection, initial migration, `ProjectRepository`, `ScenarioRepository`).
  - `apps/backend/src/api/projects.routes.ts`:
    - `GET /api/projects`, `POST /api/projects`, `GET /api/projects/:id`, `PATCH /api/projects/:id`, `DELETE /api/projects/:id`
    - `GET /api/projects/:id/export`, `POST /api/projects/import`
- **Verify:** Backend integration tests create a project, reload from a fresh DB instance, export `.hometwin.json`, re-import under a new ID, and assert deep equality.

### P1.4 — 2D SVG/Canvas Plan Editor
- **Create:** `apps/frontend/src/features/editor-2d/` with pan, zoom, metric grid, grid/endpoint snapping, wall drawing tool, room polygon rendering, opening markers, and metric/imperial dimension labels.
- **Verify:** Frontend Vitest + RTL tests confirm selecting a wall and editing length numerically updates the structured model accurately.

### P1.5 — Synchronized 3D Viewport, Workspace Shell & Autosave
- **Create:**
  - Main workspace layout: top bar (project title, save status, unit toggle, 2D/3D switcher), left hierarchy tree, center viewport, right numeric property & provenance inspector.
  - `apps/frontend/src/three/WallMesh.tsx` (consumes `buildWallSegments`) and `ObjectMesh.tsx` (renders all `GeometryType` primitives including `pergola_frame`, `pool_basin`, `roof_plane`, `fence_run`, `screen_plane`).
  - Debounced autosave (`PATCH`) with visible save indicator.
- **Verify:** Playwright E2E #1: create project -> add 4 walls + 1 door + 1 object -> reload browser -> verify geometry persists in both 2D and 3D.

---

## Phase 2 — Floor-Plan Intake, Calibration & Assisted Tracing
**Goal:** Turn any uploaded floor plan into a calibrated, traceable 2D/3D model.

### P2.1 — Local Asset Upload API & Security Validation
- **Create:** `apps/backend/src/infrastructure/storage/AssetStorage.ts` and `POST /api/projects/:id/floor-plans` accepting PNG/JPEG (with magic-byte validation and 25 MB cap) and optional PDF-to-PNG local rasterization hook.
- **Verify:** Integration tests reject spoofed MIME types, unsupported extensions, and oversized payloads.

### P2.2 — Two-Point Scale Calibration Engine & UI
- **Create:**
  - `packages/geometry-core/src/calibration.ts` (`computeCalibration`, `pixelToWorld`, `worldToPixel`).
  - Calibration overlay in 2D editor: pick Point A, pick Point B, enter known distance (`m`, `cm`, `mm`, `ft`, `in`), display computed `metersPerPixel` and uncalibrated banner when `calibration === null`.
- **Verify:** Unit tests pass `docs/TEST_FIXTURES_SPEC.md` Section 1; UI test completes calibration and dismisses uncalibrated warning.

### P2.3 — Tracing Workflow, True North & Provenance Styling
- **Create:** Background plan opacity slider, lock toggle, True North compass handle (`northAngleDegrees`), wall tracing over background plan, and distinct visual styling for `measured` (solid), `documented` (dashed), and `inferred`/`assumed` (amber outline).
- **Verify:** Playwright E2E #2: upload sample PNG plan -> calibrate two points -> trace room -> edit wall length numerically -> verify 3D extrusion matches.

### P2.4 — Assisted Plan Extraction Interface (`IPlanExtractor`)
- **Create:**
  - `apps/backend/src/infrastructure/plan-extractor/IPlanExtractor.ts` returning candidate walls, openings, and rooms strictly tagged `sourceType: "inferred"`.
  - `StubPlanExtractor` for deterministic CI tests + optional local line/contour extractor or opt-in vision adapter.
  - Review modal in 2D editor where user accepts, adjusts, or rejects extracted candidates before adding them to the floor.
- **Verify:** Integration & UI tests prove extracted geometry never overwrites existing walls without user confirmation.

---

## Phase 3 — Scenarios, Command History & Deterministic Geometry Engine
**Goal:** Non-destructive design alternatives, undo/redo, and spatial collision/clearance verification.

### P3.1 — Command Engine & Undo/Redo Stack
- **Create:** `packages/geometry-core/src/commands.ts` implementing `applyOperation`, `invertOperation`, and pure state transitions for all `ScenarioOperation` types.
- **Verify:** Unit tests verify `apply -> undo -> redo` produces identical JSON snapshots across all operation types.

### P3.2 — Scenario Branching, Diff & Atomic Approval API
- **Create:**
  - `ScenarioService` and REST endpoints: `POST /api/projects/:id/scenarios`, `POST /api/projects/:id/scenarios/:sid/operations`, `GET .../diff`, `POST .../approve`, `POST .../discard`.
  - Guardrail: reject mutations to non-`draft` scenarios with `ERR_SCENARIO_READONLY`.
- **Verify:** Integration tests confirm modifying a draft leaves the `base` scenario untouched until approved, and approving archives the prior base.

### P3.3 — 2D/3D OBB Collision & Clearance Engine
- **Create:** `packages/geometry-core/src/collision.ts` implementing 2D SAT + vertical interval overlap for object-vs-object, object-vs-wall, and clearance-envelope checks, plus `measureDistance` and net area helpers.
- **Verify:** Unit tests pass all cases in `docs/TEST_FIXTURES_SPEC.md` Section 4 (rotated overlaps, touching tolerances, walkway clearance violations).

### P3.4 — Scenario Comparison UI
- **Create:** Scenario dropdown, existing-vs-proposed ghost overlay in 2D/3D (existing muted translucent, proposed accent color), diff summary drawer, undo/redo buttons, and explicit Approve / Discard buttons.
- **Verify:** Playwright E2E #3 (create draft -> add object -> inspect diff -> discard) and E2E #4 (approve -> reload -> verify committed).

---

## Phase 4 — Provider-Agnostic AI Assistant & Tool Dispatcher
**Goal:** Safe, auditable natural-language renovation planning powered by validated tools.

### P4.1 — Compact Context Serializer
- **Create:** `apps/backend/src/application/ContextSerializer.ts` serializing active project rooms, bounding boxes, object inventory, provenance flags, and `missingCriticalFields` into a bounded JSON summary (zero raw images or secrets).
- **Verify:** Unit tests assert bounded output size and accurate missing-field detection (e.g., missing `location`).

### P4.2 — Schema-Validated `ToolDispatcher`
- **Create:** `apps/backend/src/application/ToolDispatcher.ts` registering all Phase 0–3 tools from `docs/AI_TOOL_CONTRACT.md` (`get_project_summary` through `validate_scenario`).
- **Verify:** Unit tests confirm every tool validates inputs, returns standard `ToolResult` with units, and rejects mutations on `base` scenarios.

### P4.3 — `IAssistantProvider` & Privacy Gate
- **Create:**
  - `FakeAssistantProvider` (deterministic scripted tool calls for automated tests).
  - `OpenAICompatibleProvider` (works out of the box with local Ollama / vLLM / LM Studio or OpenAI).
  - Optional opt-in cloud adapters (`GeminiProvider`, `AnthropicProvider`) gated behind `allowRemoteAi === true`.
  - Multi-turn agent loop (`POST /api/projects/:id/assistant/chat`) with max tool-turn cap (`<= 8` iterations).
- **Verify:** Integration tests run a full multi-turn renovation request with `FakeAssistantProvider` (zero network calls) and verify privacy gate blocks remote calls when disabled.

### P4.4 — Assistant Sidebar UI & Tool Audit Log
- **Create:** Chat drawer displaying conversation history, collapsible tool-call cards (tool name, inputs, outputs, warnings, errors), explicit assumptions badge list, and one-click "Inspect Scenario Diff" link.
- **Verify:** Playwright E2E #5 (using `FakeAssistantProvider`): submit renovation prompt -> assistant creates draft -> user reviews tool log and 3D overlay -> approves proposal.

---

## Phase 5 — Sun Position & Shadow Study
**Goal:** Accurate solar geometry driven by coordinates, IANA timezone, and `northAngleDegrees`.

### P5.1 — Deterministic Solar Engine (`astronomy-engine`)
- **Create:** `packages/geometry-core/src/solar.ts` computing `azimuthDeg`, `elevationDeg`, `isDaylight`, and plan-aligned `sunVector3D` using `astronomy-engine` and IANA timezone conversion.
- **Verify:** Unit tests match `docs/TEST_FIXTURES_SPEC.md` Section 5 (northern/southern hemispheres, solstices, DST transition, `northAngleDegrees` rotation) within `±0.5°`.

### P5.2 — 3D Sun Rig, Shadow Maps & Time Scrubber UI
- **Create:**
  - `apps/frontend/src/three/SunRig.tsx` positioning directional shadow light from `sunVector3D` (using `PCFShadowMap`), casting shadows from walls, roofs, pergolas, fences, and objects.
  - Sun Study panel: date picker, 05:00–20:00 time scrubber, compass rose, coordinates/timezone display, and mandatory geometric-preview disclaimer.
- **Verify:** Frontend test verifies scrubbing time updates directional light coordinates deterministically; disclaimer renders visibly.

### P5.3 — Register Solar Tools in `ToolDispatcher`
- **Create:** Wire `calculate_sun_position` and `calculate_shadow_preview` (including simple ray-box shadow check for target objects like outdoor cinema screens) into `ToolDispatcher`.
- **Verify:** Unit & integration tests verify `pool-patio.hometwin.json` afternoon sun test and `ERR_MISSING_LOCATION` error when location is unset.

---

## Phase 6 — Material Estimates & 1D Board Cut Lists
**Goal:** Transparent quantity takeoffs and deterministic board cutting plans.

### P6.1 — Surface & Linear Quantity Engine
- **Create:** `packages/geometry-core/src/materials.ts` calculating net wall area (gross minus openings), room floor area, perimeter lengths, waste percentage, rounding, and human-readable formula breakdowns.
- **Verify:** Unit tests verify exact net area and waste calculations.

### P6.2 — 1D Cutting-Stock Optimizer (Best-Fit Decreasing)
- **Create:** `packages/geometry-core/src/cut-list.ts` implementing `optimizeBoardCutList` with kerf, end-trim, and multiple stock lengths.
- **Verify:** Unit tests pass every case in `docs/TEST_FIXTURES_SPEC.md` Section 6 (exact fit, kerf, trim, multi-stock, `ERR_CUT_EXCEEDS_STOCK`).

### P6.3 — Materials & Cut-List UI, Pricing & Report Export
- **Create:**
  - Materials & Cut-List tab with SVG visual board diagrams, editable user unit prices (never AI-fabricated), assumption notes, and CSV + printable HTML/Markdown export.
  - Wire `estimate_material_quantity` and `optimise_board_cut_list` into `ToolDispatcher`.
- **Verify:** Playwright E2E #6: generate deck cut list -> verify board breakdown -> export CSV.

---

## Phase 7 — Advanced Capture, Rich glTF Assets & Optional WebGPU Upgrades
**Goal:** Enhance visual richness and capture inputs without compromising the structured domain model.

### P7.1 — glTF/GLB Asset Library Bound to Domain Dimensions
- Load optional `.glb` visual assets scaled strictly to `SceneObject.dimensions` while keeping measurement and collision bounds tied to domain geometry.

### P7.2 — LiDAR / Point-Cloud / Photo Reference Alignment
- Import `.ply`/`.obj`/photo references as toggleable alignment layers requiring explicit user verification before modifying structural geometry.

### P7.3 — WebGPU Performance Mode (`WebGPURenderer`)
- Enable opt-in `preferWebGPU: true` in `createRenderer.ts` (Three.js `three/webgpu` with WebGL2 fallback) for dense point clouds, instanced foliage, or compute-shader patio sun-exposure heatmaps.
