# HomeTwin — Implementation Progress Checkpoint (`docs/PROGRESS.md`)

**Active Phase:** Complete — Phases 0–7 Implemented & Verified  
**Next Queued Task:** *(none — all planned phases complete)*  
**Last Verified Commit:** `cbb8fb1` (`phase-6-complete`; Phase 7 pending tag `phase-7-complete`)

---

## Task Tracker

### Phase 0 — Repository Scaffold & 3D Proof of Concept
- [x] `P0.1` — Monorepo Scaffold & Tooling
- [x] `P0.2` — Shared Schemas & Core Geometry Proof
- [x] `P0.3` — Thin Renderer Factory & JSON-Driven 3D Room Proof

### Phase 1 — Core Data Model, Persistence & 2D/3D Workspace
- [x] `P1.1` — Full Domain Schemas & Invariant Validators
- [x] `P1.2` — Wall Segmentation Builder (Doors & Windows)
- [x] `P1.3` — SQLite Persistence & Project REST API
- [x] `P1.4` — 2D SVG/Canvas Plan Editor
- [x] `P1.5` — Synchronized 3D Viewport, Workspace Shell & Autosave

### Phase 2 — Floor-Plan Intake, Calibration & Assisted Tracing
- [x] `P2.1` — Local Asset Upload API & Security Validation
- [x] `P2.2` — Two-Point Scale Calibration Engine & UI
- [x] `P2.3` — Tracing Workflow, True North & Provenance Styling
- [x] `P2.4` — Assisted Plan Extraction Interface (`IPlanExtractor`)

### Phase 3 — Scenarios, Command History & Deterministic Geometry Engine
- [x] `P3.1` — Command Engine & Undo/Redo Stack
- [x] `P3.2` — Scenario Branching, Diff & Atomic Approval API
- [x] `P3.3` — 2D/3D OBB Collision & Clearance Engine
- [x] `P3.4` — Scenario Comparison UI

### Phase 4 — Provider-Agnostic AI Assistant & Tool Dispatcher
- [x] `P4.1` — Compact Context Serializer
- [x] `P4.2` — Schema-Validated `ToolDispatcher`
- [x] `P4.3` — `IAssistantProvider` & Privacy Gate
- [x] `P4.4` — Assistant Sidebar UI & Tool Audit Log

### Phase 5 — Sun Position & Shadow Study
- [x] `P5.1` — Deterministic Solar Engine (`astronomy-engine`)
- [x] `P5.2` — 3D Sun Rig, Shadow Maps & Time Scrubber UI
- [x] `P5.3` — Register Solar Tools in `ToolDispatcher`

### Phase 6 — Material Estimates & 1D Board Cut Lists
- [x] `P6.1` — Surface & Linear Quantity Engine
- [x] `P6.2` — 1D Cutting-Stock Optimizer (Best-Fit Decreasing)
- [x] `P6.3` — Materials & Cut-List UI, Pricing & Report Export

### Phase 7 — Advanced Capture, Rich glTF Assets & Optional WebGPU Upgrades
- [x] `P7.1` — glTF/GLB Asset Library Bound to Domain Dimensions
- [x] `P7.2` — LiDAR / Point-Cloud / Photo Reference Alignment
- [x] `P7.3` — WebGPU Performance Mode (`WebGPURenderer`)

---

## Session Log
*(Append an entry after every completed task ID)*

```markdown
### YYYY-MM-DD — Task P0.X
- **Files changed:** ...
- **Commands run:** `pnpm build`, `pnpm lint`, `pnpm test`
- **Results:** PASS / FAIL
- **Known issues / notes:** ...
```

### 2026-12-30 — Task P0.1
- **Files changed:** `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `eslint.config.js`, `vitest.config.ts`, `.gitignore`, `README.md`, `packages/shared-schemas/{package.json,tsconfig.json,src/index.ts,src/index.test.ts}`, `packages/geometry-core/{package.json,tsconfig.json,src/index.ts,src/index.test.ts}`, `apps/backend/{package.json,tsconfig.json,src/index.ts,src/index.test.ts}`, `apps/frontend/{package.json,tsconfig.json,vite.config.ts,index.html,src/appMeta.ts,src/appMeta.test.ts,src/App.tsx,src/main.tsx}`, `docs/PROGRESS.md`
- **Commands run:** `pnpm approve-builds better-sqlite3 esbuild && pnpm install && pnpm build && pnpm lint && pnpm test`
- **Results:** PASS — all 4 workspace builds succeeded, ESLint + recursive typecheck passed with zero warnings/errors, Vitest passed (4 test files, 4 tests).
- **Known issues / notes:** `zod` pinned to `^3.25.76` (classic v3 API), `typescript` pinned to `^5.8.3` (resolved `5.9.3`, avoiding TS 7 incompatibilities with ESLint plugins). `pnpm 12.21.0` required `allowBuilds` for `better-sqlite3` and `esbuild` and added `minimumReleaseAgeExclude: [tsx@4.23.18]` in `pnpm-workspace.yaml`. `eslint@9.39.5` shows a deprecation warning from npm (`eslint 10` is out, kept v9 for plugin compatibility). `prebuild-install@7.1.3` transitive deprecation warning from `better-sqlite3`. No empty feature folders created.

### 2026-12-30 — Task P0.2 & P0.3 (Phase 0 Complete)
- **Files changed:**
  - `packages/shared-schemas/src/{geometry.ts,geometry.test.ts,index.ts}`
  - `packages/geometry-core/src/{units.ts,units.test.ts,polygon.ts,polygon.test.ts,index.ts}`
  - `apps/backend/{package.json,src/server.ts,src/server.test.ts}`
  - `apps/frontend/{vite.config.ts,src/App.tsx,src/main.tsx,src/index.css,src/three/createRenderer.ts,src/three/roomPreviewModel.ts,src/three/roomPreviewModel.test.ts,src/three/RoomPreview.tsx}`
  - `docs/PROGRESS.md`
- **Commands run:** `pnpm build && pnpm lint && pnpm test`, plus backend live smoke check `curl -sf http://127.0.0.1:3199/api/health`
- **Results:** PASS — all 4 workspace builds succeeded (`three.webgpu` split into lazy chunk `771.84 kB`), ESLint + recursive typecheck passed with 0 errors/warnings, Vitest passed (`9/9` test files, `27/27` tests).
- **Known issues / notes:**
  - R3F `9.8.2` assigns `THREE.PCFSoftShadowMap` when `<Canvas shadows>` / `shadows={true}` / `shadows="soft"` is used; `RoomPreview.tsx` uses `<Canvas shadows="percentage">` to enforce `THREE.PCFShadowMap`.
  - Vite warns on bundle chunk > 500 kB due to Three.js + R3F; acceptable in Phase 0.
  - Visual browser verification against `pnpm dev` can be performed alongside Playwright E2E milestones in Phase 1 (headless WebGL fallback via `CanvasErrorBoundary` is in place).
  - GitHub push returned 403 because this conversation is not yet attached to a project with `eranga-mohotty/home-plan-3d`; local commits and tag `phase-0-complete` are ready to push once enabled.

### 2026-12-30 — Tasks P1.1–P1.5 (Phase 1 Complete)
- **Files changed:**
  - `packages/shared-schemas/src/{project.ts,scenario.ts,tools.ts,domain.test.ts,index.ts}`
  - `packages/geometry-core/src/{wall-segments.ts,wall-segments.test.ts,index.ts}`
  - `apps/backend/src/infrastructure/db/{schema.ts,database.ts,ProjectRepository.ts,ScenarioRepository.ts,index.ts}`
  - `apps/backend/src/api/{project-route-helpers.ts,projects.routes.ts,projects.routes.test.ts,scenarios.routes.ts,scenarios.routes.test.ts}` & `apps/backend/src/server.ts`
  - `apps/frontend/package.json`, `pnpm-lock.yaml`, `apps/frontend/index.html`, `apps/frontend/src/App.tsx`
  - `apps/frontend/src/features/editor-2d/{planEditorModel.ts,planEditorModel.test.ts,PlanEditor2D.tsx,PlanEditor2D.css,PlanEditor2D.test.tsx,index.ts}`
  - `apps/frontend/src/three/{sceneModel.ts,sceneModel.test.ts,WallMesh.tsx,ObjectMesh.tsx,SceneRoot.tsx,index.ts}`
  - `apps/frontend/src/shared/{api.ts,api.test.ts,workspaceModel.ts,workspaceModel.test.ts,useAutosave.ts,index.ts}`
  - `apps/frontend/src/app/{WorkspaceShell.tsx,WorkspaceShell.css,WorkspaceShell.test.tsx,HierarchyPanel.tsx,InspectorPanel.tsx}`
  - `playwright.config.ts`, `tests/e2e/phase1.spec.ts`, `docs/PROGRESS.md`
- **Commands run:** `pnpm build && pnpm lint && pnpm test`, `pnpm --filter @hometwin/frontend build && pnpm test:e2e`
- **Results:** PASS — all 4 workspaces built, ESLint + recursive typecheck passed (0 errors/warnings), Vitest passed (`19/19` test files, `90/90` tests), Playwright E2E #1 passed (`1/1`, 9.2s, 0 console errors, 0 page errors, live SQLite persistence + 2D SVG + 3D WebGL canvas under SwiftShader).
- **Known issues / notes:**
  - Added inline SVG favicon in `apps/frontend/index.html` after E2E #1 caught a `/favicon.ico` 404 console error.
  - `@react-three/fiber@9.8.2` internally instantiates `THREE.Clock` (3 benign deprecation warnings per run; zero `THREE.Clock` references in repo source).
  - `GeometryTypeSchema` has 9 variants including `composite_counter`; all 9 are rendered in `ObjectMesh.tsx`.
  - Phase 3.2 will harden `PATCH /api/projects/:id/scenarios/:sid` with `draft`/`ERR_SCENARIO_READONLY` guards and command operations.
  - `pnpm@12.21.0` forwards literal `--` to Vite; `playwright.config.ts` omits `--` before `--host 127.0.0.1`.
  - Phase 2 prep slices (`P2.1a` storage, `P2.2a` calibration, `P2.4a` plan-extractor) remain uncommitted in working tree pending Phase 2 completion.

### 2026-12-30 — Tasks P2.1–P2.4 (Phase 2 Complete)
- **Files changed:**
  - `packages/geometry-core/src/{calibration.ts,calibration.test.ts,index.ts}`
  - `apps/backend/src/infrastructure/storage/{AssetStorage.ts,AssetStorage.test.ts,index.ts}`
  - `apps/backend/src/infrastructure/plan-extractor/{IPlanExtractor.ts,StubPlanExtractor.ts,StubPlanExtractor.test.ts,index.ts}`
  - `apps/backend/src/infrastructure/db/{schema.ts,database.ts,AssetRepository.ts,index.ts}`
  - `apps/backend/src/api/{floorplans.routes.ts,floorplans.routes.test.ts}` & `apps/backend/src/server.ts`
  - `apps/frontend/src/shared/{api.ts,api.test.ts}`
  - `apps/frontend/src/features/floorplan/{floorPlanModel.ts,floorPlanModel.test.ts,FloorPlanOverlay.tsx,FloorPlanPanel.tsx,FloorPlanPanel.test.tsx,ExtractionReviewModal.tsx,FloorPlan.css,index.ts}`
  - `apps/frontend/src/features/editor-2d/PlanEditor2D.tsx`, `apps/frontend/src/app/{WorkspaceShell.tsx,WorkspaceShell.test.tsx}`
  - `tests/e2e/phase2.spec.ts`, `docs/PROGRESS.md`
- **Commands run:** `pnpm build && pnpm lint && pnpm test`, `pnpm test:e2e`, `pnpm exec eslint tests/e2e/`
- **Results:** PASS — all 4 workspaces built, ESLint + recursive typecheck passed (0 errors/warnings), Vitest passed (`25/25` test files, `133/133` tests), Playwright E2E #1 + #2 passed (`2/2` in 21.1s, 0 console errors, 0 page errors).
- **Known issues / notes:**
  - `locked` (not `isLocked`) used per canonical `FloorPlanReferenceSchema`.
  - Follow-up note: wire `assetStorage.deleteProjectAssets(id)` into `DELETE /api/projects/:id` for disk cleanup alongside SQLite FK cascade.
  - Floor-plan opacity/lock sliders persist in client session state (no PATCH endpoint yet for those two fields).
  - Pre-completed Phase 3/5/6 pure math files (`commands`, `collision`, `solar`, `materials`, `cut-list`) stay uncommitted for their respective phase commits.

### 2026-12-30 — Tasks P3.1–P3.4 (Phase 3 Complete)
- **Files changed:**
  - `packages/geometry-core/src/{commands.ts,commands.test.ts,collision.ts,collision.test.ts,index.ts}`
  - `apps/backend/src/application/{ScenarioService.ts,ScenarioService.test.ts}`
  - `apps/backend/src/api/{scenarios.routes.ts,scenarios.routes.test.ts}`
  - `apps/frontend/src/shared/{api.ts,api.test.ts}`
  - `apps/frontend/src/features/editor-2d/PlanEditor2D.tsx`
  - `apps/frontend/src/features/scenarios/{scenarioViewModel.ts,scenarioViewModel.test.ts,ScenarioBar.tsx,ScenarioBar.test.tsx,ScenarioDiffDrawer.tsx,Scenarios.css,index.ts}`
  - `apps/frontend/src/app/{HierarchyPanel.tsx,InspectorPanel.tsx,WorkspaceShell.tsx,WorkspaceShell.test.tsx}`
  - `tests/e2e/phase3.spec.ts`, `docs/PROGRESS.md`
- **Commands run:** `pnpm build && pnpm lint && pnpm test`, `pnpm test:e2e`, `pnpm exec eslint tests/e2e/`
- **Results:** PASS — all 4 workspaces built, ESLint + recursive typecheck clean (0 errors/warnings), Vitest passed (`35/35` test files, `231/231` tests), Playwright E2E #1–#4 passed (`4/4` in 39.4s, 0 console errors, 0 page errors).
- **Known issues / notes:**
  - `PATCH /api/projects/:id/scenarios/:sid` allows manual edits on `base`/`draft` (preserving Phase 1/2 flows) and rejects `approved`/`archived` with `409 ERR_SCENARIO_READONLY`; `POST .../operations`, `.../approve`, and `.../discard` strictly enforce `status === "draft"`.
  - Pre-completed Phase 4/5/6 slices (`ContextSerializer`, `infrastructure/ai`, `solar`, `materials`, `cut-list`, `TEST_FIXTURES_SPEC.md` Sydney row fix) remain uncommitted for their respective phase commits.

### 2026-12-30 — Tasks P4.1–P4.4 (Phase 4 Complete)
- **Files changed:**
  - `apps/backend/src/application/{ContextSerializer.ts,ContextSerializer.test.ts,ToolDispatcher.ts,ToolDispatcher.test.ts,AssistantService.ts}`
  - `apps/backend/src/infrastructure/ai/{IAssistantProvider.ts,FakeAssistantProvider.ts,OpenAICompatibleProvider.ts,CloudProviders.ts,aiProviders.test.ts,index.ts}`
  - `apps/backend/src/api/{assistant.routes.ts,assistant.routes.test.ts}` & `apps/backend/src/server.ts`
  - `apps/frontend/src/shared/{api.ts,api.test.ts}`
  - `apps/frontend/src/features/assistant/{AssistantDrawer.tsx,Assistant.css,AssistantDrawer.test.tsx,index.ts}`
  - `apps/frontend/src/app/{WorkspaceShell.tsx,WorkspaceShell.test.tsx}`
  - `tests/e2e/phase4.spec.ts`, `docs/PROGRESS.md`
- **Commands run:** `pnpm build && pnpm lint && pnpm test`, `pnpm test:e2e`, `pnpm exec eslint tests/e2e/`
- **Results:** PASS — all 4 workspaces built, ESLint + recursive typecheck clean (0 errors/warnings), Vitest passed (`38/38` test files, `252/252` tests), Playwright E2E #1–#5 passed (`5/5` in 50.8s, 0 unexpected console/page errors).
- **Known issues / notes:**
  - `ToolDispatcher` registers all 12 deterministic tools (including Phase 5 solar tools and Phase 6 material/cut-list tools, verified against `samples/pool-patio.hometwin.json`).
  - `FakeAssistantProvider.createDefaultRenovationScript` uses older tool names (`create_scenario`, `add_object`); `AssistantService` builds its own script aligned to `ToolDispatcher` (`create_scenario_draft`, `apply_scenario_operations`).
  - Privacy gate verified end-to-end in E2E #5 (`403 ERR_PRIVACY_BLOCKED` for remote provider with opt-in unchecked).
  - Pre-completed Phase 5/6 slices (`solar`, `SunRig`, `sun-study`, `materials`, `cut-list`, `TEST_FIXTURES_SPEC.md` Sydney row fix) remain uncommitted for Phases 5 & 6 commits.

### 2026-12-30 — Tasks P5.1–P5.3 (Phase 5 Complete)
- **Files changed:**
  - `docs/TEST_FIXTURES_SPEC.md` (amended Sydney `2026-12-21T13:00` AEDT azimuth to exact `351.2° ± 1°` ephemeris + noted `12:53` solar transit)
  - `packages/geometry-core/src/{solar.ts,solar.test.ts,index.ts}`
  - `apps/frontend/src/three/{SunRig.tsx,SceneRoot.tsx,index.ts}`
  - `apps/frontend/src/features/sun-study/{sunStudyModel.ts,sunStudyModel.test.ts,SunStudyPanel.tsx,SunStudyPanel.test.tsx,SunStudy.css,index.ts}`
  - `apps/frontend/src/app/{WorkspaceShell.tsx,WorkspaceShell.test.tsx}`
  - `docs/PROGRESS.md`
- **Commands run:** `pnpm build && pnpm lint && pnpm test`
- **Results:** PASS — all 4 workspaces built, ESLint + recursive typecheck clean (0 errors/warnings), Vitest passed (`42/42` test files, `275/275` tests — includes pre-built Phase 6 unit/UI tests).
- **Known issues / notes:**
  - Solar tools (`calculate_sun_position`, `calculate_shadow_preview`) were already registered and tested in `ToolDispatcher.ts` in Phase 4.
  - `SunRig` controls day/night ambient dimming cleanly when mounted inside `SceneRoot.sunSlot` (`PCFShadowMap` via `<Canvas shadows="percentage">`).
  - Pre-completed Phase 6 slices (`materials*`, `cut-list*`, `features/materials/`) remain uncommitted for Phase 6 commit.

### 2026-12-30 — Tasks P6.1–P6.3 (Phase 6 Complete)
- **Files changed:**
  - `packages/geometry-core/src/{materials.ts,materials.test.ts,cut-list.ts,cut-list.test.ts,index.ts}`
  - `apps/frontend/src/features/materials/{materialsViewModel.ts,materialsViewModel.test.ts,BoardCutDiagram.tsx,MaterialsPanel.tsx,MaterialsPanel.test.tsx,Materials.css,index.ts}`
  - `apps/frontend/src/app/{WorkspaceShell.tsx,WorkspaceShell.test.tsx}`
  - `tests/e2e/phase6.spec.ts`, `docs/PROGRESS.md`
- **Commands run:** `pnpm --filter @hometwin/frontend build && pnpm exec eslint apps/frontend/ && pnpm exec vitest run apps/frontend/`, `pnpm test:e2e`, `pnpm exec eslint tests/e2e/`
- **Results:** PASS — `apps/frontend` built, ESLint clean (0 errors/warnings), frontend Vitest passed (`17/17` test files, `88/88` tests — pre-Phase-7), Playwright E2E #1–#6 passed (`6/6` in 1.0m, 0 console errors, 0 page errors).
- **Known issues / notes:**
  - Material & cut-list AI tools (`estimate_material_quantity`, `optimise_board_cut_list`) were already wired and tested in `ToolDispatcher.ts` in Phase 4.
  - Zero fabricated prices: unit-price inputs default blank and display `"Enter unit price"` until explicitly entered.
  - Phase 7 core slices (`gltfAssetSupport*`, `features/alignment/`) remain uncommitted pending Phase 7 wiring & tag.

### 2026-12-30 — Tasks P7.1–P7.3 & Final Polish (Phase 7 Complete — All Phases 0–7 Done)
- **Files changed:**
  - `apps/frontend/src/three/{gltfAssetSupport.ts,gltfAssetSupport.test.ts,AlignmentOverlay.tsx,ObjectMesh.tsx,SceneRoot.tsx,index.ts}`
  - `apps/frontend/src/features/alignment/{pointCloudModel.ts,pointCloudModel.test.ts,AlignmentPanel.tsx,AlignmentPanel.test.tsx,Alignment.css,index.ts}`
  - `apps/frontend/src/app/{InspectorPanel.tsx,WorkspaceShell.tsx,WorkspaceShell.test.tsx}`
  - `apps/backend/src/api/{projects.routes.ts,projects.routes.test.ts}`, `apps/backend/src/server.ts`
  - `apps/backend/src/infrastructure/ai/{FakeAssistantProvider.ts,aiProviders.test.ts}`
  - `docs/PROGRESS.md`
- **Commands run:** `pnpm build && pnpm lint && pnpm test && pnpm test:e2e`
- **Results:** PASS — all 4 workspaces built, ESLint + recursive typecheck clean (0 errors/warnings), Vitest passed (**`45/45` test files, `299/299` tests**), Playwright E2E #1–#6 passed (**`6/6` in 57.8s**, 0 unexpected console/page errors).
- **Known issues / notes:**
  - Wired `assetStorage.deleteProjectAssets(id)` into `DELETE /api/projects/:id` so floor-plan assets are deleted from disk alongside SQLite FK cascade.
  - Aligned `FakeAssistantProvider.createDefaultRenovationScript` to registered `ToolDispatcher` names (`create_scenario_draft`, `apply_scenario_operations`, `validate_scenario`).
  - `AlignmentPanel` revokes local reference photo object URLs on unmount (point-cloud `Float32Array` layers persist across tab switches); `preferWebGPU` defaults `false` and lazy-loads `three/webgpu` with automatic WebGL2 fallback when toggled on.
  - Only benign warning across E2E runs is R3F `9.8.2`'s internal `THREE.Clock` deprecation notice (zero `THREE.Clock` references in repo source).


