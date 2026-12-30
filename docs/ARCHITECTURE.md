# HomeTwin — Technical Architecture (`docs/ARCHITECTURE.md`)

This document locks down the system boundaries, coordinate mathematics, geometry algorithms, and rendering contracts so any coding agent can implement each phase deterministically.

---

## 1. Monorepo Directory Structure

```text
HomeTwin/
  AGENTS.md
  package.json                    # Root pnpm workspace scripts
  pnpm-workspace.yaml
  docs/
    PRD.md
    ARCHITECTURE.md
    DATA_MODEL.md
    AI_TOOL_CONTRACT.md
    IMPLEMENTATION_PLAN.md
    TEST_FIXTURES_SPEC.md
    DECISIONS.md
    PROGRESS.md
  samples/
    rect-room.hometwin.json
    pool-patio.hometwin.json
  packages/
    shared-schemas/               # Zod schemas + exported TS types (zero runtime side effects)
      src/
        project.ts
        geometry.ts
        scenario.ts
        tools.ts
        index.ts
    geometry-core/                # Pure deterministic math & builders (zero DOM, Three.js, or DB)
      src/
        units.ts
        calibration.ts
        polygon.ts
        wall-segments.ts
        collision.ts
        solar.ts
        materials.ts
        cut-list.ts
        commands.ts
        index.ts
  apps/
    backend/                      # Fastify API + SQLite/Kysely + Local storage + AI ToolDispatcher
      src/
        api/
        application/
        infrastructure/
          db/
          storage/
          ai/
          plan-extractor/
        server.ts
    frontend/                     # React + Vite + 2D SVG/Canvas Editor + R3F/Three.js 3D Viewer
      src/
        app/
        features/
          projects/
          floorplan/
          editor-2d/
          viewer-3d/
          scenarios/
          assistant/
          sun-study/
          materials/
        three/
          createRenderer.ts
          SceneRoot.tsx
          WallMesh.tsx
          ObjectMesh.tsx
          SunRig.tsx
        shared/
  tests/
    e2e/                          # Playwright flows
```

### Dependency Direction Rule (Strictly Enforced)
```text
shared-schemas  <──  geometry-core  <──  apps/backend
       ^                   ^
       └───────────────────┴──────────  apps/frontend
```
- `shared-schemas` imports ONLY `zod`.
- `geometry-core` imports ONLY `shared-schemas` and `astronomy-engine`. Never import `three`, `react`, `fastify`, or `fs`.
- `apps/frontend` NEVER imports from `apps/backend`. Communication happens strictly over typed HTTP JSON APIs.

---

## 2. Backend Layering (Modular Monolith)

Inside `apps/backend/src/`:
- **`api/`**: Fastify route registration, request parsing with `shared-schemas`, HTTP status mapping. No business math.
- **`application/`**: Use cases (`ProjectService`, `ScenarioService`, `ToolDispatcher`, `ContextSerializer`, `PlanIntakeService`). Calls `geometry-core` for all calculations.
- **`infrastructure/db/`**: SQLite (`better-sqlite3`) + `Kysely` repositories + SQL migrations. Swap-friendly behind repository interfaces.
- **`infrastructure/storage/`**: Local disk storage for uploaded floor plans under `./data/projects/<projectId>/assets/`. Enforces MIME magic-byte check and 25 MB limit.
- **`infrastructure/ai/`**: `IAssistantProvider` interface + adapters (`OpenAICompatibleProvider` for Ollama/vLLM/LM Studio/OpenAI, `GeminiProvider`, `AnthropicProvider`, `FakeAssistantProvider`).
- **`infrastructure/plan-extractor/`**: `IPlanExtractor` interface + `StubPlanExtractor` (for tests) + optional local CV or opt-in vision adapter.

---

## 3. Coordinate System & Handedness Contract

**Lock this in Phase 0 and NEVER change it.**

```text
   2D Plan View (Top-Down)                3D World View (Three.js Right-Handed Y-Up)

          -Z (Plan Up)                                +Y (Vertical Up)
               ^                                       ^
               |                                       |    -Z (Plan Up)
    -X <-------+-------> +X (Plan Right)               |   /
               |                                       |  /
               v                                       +--------> +X (Plan Right)
          +Z (Plan Down)                              /
                                                     v
                                                +Z (Plan Down)
```

### Exact Conventions
1. **Units:** All coordinates and dimensions are stored in **meters (`m`)**.
2. **2D-to-3D Mapping:** A 2D plan point `{ x, z }` maps directly to 3D `{ x, y: floor.elevation, z }`. Because `+Z` points downward in 2D SVG/Canvas screen space and toward the viewer in Three.js, there is **zero axis mirroring** between 2D and 3D!
3. **Wall Local Coordinates:**
   - Start point $A = (x_1, z_1)$, End point $B = (x_2, z_2)$.
   - Vector $\vec{d} = (x_2 - x_1, z_2 - z_1)$, Length $L = \sqrt{d_x^2 + d_z^2}$.
   - Angle in radians: $\theta = \text{atan2}(d_z, d_x)$.
   - Three.js Y-rotation for a box aligned along local `+X`: `rotation.y = -theta` (because in right-handed Y-up coordinates, positive rotation around `+Y` turns `+X` toward `-Z`).
   - **Unit-test this sign explicitly in Phase 0!**
4. **Object Position & Rotation:**
   - `position: { x, y, z }` represents the **bottom-center** of the object's bounding box in world meters (`y` = bottom elevation above project datum `0.0`).
   - `rotationDeg` is clockwise rotation in degrees when viewed from above (`+Y` looking down toward `-Y`), matching compass/plan intuition. In Three.js: `mesh.rotation.y = -degToRad(rotationDeg)`.
5. **True North Orientation (`northAngleDegrees`):**
   - `0°` means Plan Up (`-Z`) is True North (`+X` is East, `+Z` is South, `-X` is West).
   - `northAngleDegrees` is the clockwise angle (in degrees, `[0, 360)`) from Plan Up (`-Z`) to True North.
   - Example: If `northAngleDegrees = 90`, True North points toward Plan Right (`+X`).

---

## 4. Core Deterministic Algorithms (Implemented in `geometry-core`)

### 4.1 Floor-Plan Pixel-to-World Calibration
Given reference pixel points $P_1 = (u_1, v_1)$, $P_2 = (u_2, v_2)$, and known real-world distance $D_{\text{meters}} > 0$:
$$d_{\text{px}} = \sqrt{(u_2 - u_1)^2 + (v_2 - v_1)^2}$$
$$\text{metersPerPixel} = \frac{D_{\text{meters}}}{d_{\text{px}}}$$
Given an anchor pixel origin $(u_0, v_0)$ (default image center or first calibration point) mapped to world $(0, 0)$:
$$x = (u - u_0) \cdot \text{metersPerPixel}, \quad z = (v - v_0) \cdot \text{metersPerPixel}$$

### 4.2 Wall-Opening Segmentation (NO 3D CSG!)
Never use boolean mesh subtraction for doors or windows. For any wall of length $L$, thickness $T$, height $H$, and sorted non-overlapping openings $O_i = (\text{offsetAlongWall}, \text{width}, \text{sillHeight}, \text{height})$:
1. Validate: $0 \le \text{offset}_i$, $\text{offset}_i + \text{width}_i \le L$, $\text{sillHeight}_i \ge 0$, $\text{sillHeight}_i + \text{height}_i \le H$, and no two openings overlap along the wall.
2. Sweep `cursor = 0` to `L`:
   - Before each opening (if `offset_i > cursor + EPSILON`): emit a **full-height wall segment** from `cursor` to `offset_i` (height `0` to `H`).
   - Across the opening `[offset_i, offset_i + width_i]`:
     - If `sillHeight_i > EPSILON`: emit a **sill segment** (height `0` to `sillHeight_i`).
     - If `sillHeight_i + height_i < H - EPSILON`: emit a **header segment** (height `sillHeight_i + height_i` to `H`).
     - Emit an **opening frame metadata box** for the door/window visual and clearance check.
   - Advance `cursor = offset_i + width_i`.
3. After the last opening (if `cursor < L - EPSILON`): emit the **trailing full-height wall segment** from `cursor` to `L`.

This guarantees watertight, z-fighting-free box meshes that any model can implement and test in ~50 lines.

### 4.3 2D/3D Collision & Clearance Detection
- Convert each object (and optionally its `clearanceEnvelope`) into an Oriented Bounding Box (OBB) in the XZ plane plus a vertical Y interval `[yMin, yMax]`.
- Two boxes collide if and only if:
  1. Their vertical intervals overlap beyond `EPSILON` (`a.yMin < b.yMax - EPSILON && b.yMin < a.yMax - EPSILON`), AND
  2. Their 2D XZ footprints overlap using the **Separating Axis Theorem (SAT)** across the 4 edge normals (2 from box A, 2 from box B).
- Walls are represented as thin OBBs (`length × thickness × height`), so object-vs-wall collisions use the exact same SAT function!

### 4.4 Solar Direction to 3D World Vector
Given `astronomy-engine` horizontal coordinates:
- `azimuthDeg` ($Az$): clockwise from True North (`0°` = N, `90°` = E, `180°` = S, `270°` = W).
- `elevationDeg` ($El$): angle above the horizon (`> 0°` is daytime).
- Adjust azimuth into plan space:
  $$\phi = \text{degToRad}(Az + \text{northAngleDegrees})$$
  $$\alpha = \text{degToRad}(El)$$
- Unit vector pointing **from the scene toward the Sun**:
  $$s_x = \cos(\alpha) \cdot \sin(\phi)$$
  $$s_y = \sin(\alpha)$$
  $$s_z = -\cos(\alpha) \cdot \cos(\phi)$$
- Verification check: When `northAngleDegrees = 0`, `Az = 0°` (North), `El = 0°` -> `(0, 0, -1)` (Plan Up = North). When `Az = 90°` (East), `El = 0°` -> `(+1, 0, 0)` (Plan Right = East). When `El = 90°` (Zenith) -> `(0, +1, 0)` (Vertical Up).

### 4.5 1D Board Cut-List Optimizer (First-Fit Decreasing)
Given `requiredCuts[]`, `stockLengths[]` (ascending), `kerfMeters >= 0`, `endTrimMeters >= 0`:
1. Compute usable length of each stock size: `usable = stockLength - 2 * endTrimMeters`.
2. If any required cut exceeds `max(usable)`, return `ERR_CUT_EXCEEDS_STOCK`.
3. Sort required cuts in descending order of length.
4. Maintain open stock boards; for each cut:
   - Required consumption on an already-started board = `cutLength + kerfMeters`.
   - Required consumption on a brand-new board = `cutLength` (kerf is between cuts, not after the final cut unless trimming).
   - Place into the existing open board that fits with minimum remaining waste (Best-Fit Decreasing) or first fit (First-Fit Decreasing — document exact rule; use **Best-Fit Decreasing** for tighter packing while remaining 100% deterministic).
   - If none fits, open the smallest stock length whose `usable >= cutLength`.
5. Return explicit breakdown per board plus aggregate totals and `algorithm: "BFD_heuristic"`.

---

## 5. Rendering & WebGPU Architecture (`createRenderer.ts`)

HomeTwin separates scene definition from GPU backend selection:

1. **Phases 0–6 (Default):** Standard React Three Fiber (`@react-three/fiber@^9.8.2`) + `three@^0.188.0` using standard PBR materials (`MeshStandardMaterial`, `MeshPhysicalMaterial`, `MeshBasicMaterial`) and `PCFShadowMap`.
2. **Thin Renderer Factory (`apps/frontend/src/three/createRenderer.ts`):**
   - Exposes `createThreeRenderer(canvas, { preferWebGPU: boolean })`.
   - When `preferWebGPU` is `false` (MVP default), returns `new THREE.WebGLRenderer({ canvas, antialias: true })`.
   - When `preferWebGPU` is `true` (opt-in experimental / Phase 7), checks `typeof navigator !== 'undefined' && 'gpu' in navigator`, dynamically imports `WebGPURenderer` from `'three/webgpu'`, awaits `renderer.init()`, and transparently falls back to `WebGLRenderer` if unavailable or initialization throws.
3. **Material Compatibility Rule:** Because all scenes use standard PBR materials and zero raw GLSL `ShaderMaterial`s, switching between `WebGLRenderer` and `WebGPURenderer` requires **zero changes** to wall, room, furniture, or shadow components.
4. **Phase 7 WebGPU Compute Upgrades:** Only in Phase 7 do we add optional WebGPU-accelerated overlays (dense LiDAR `.ply` point clouds, GPU-instanced trees/foliage, or grid solar-irradiance heatmaps).

---

## 6. Command Pattern for Undo/Redo, Scenarios & AI Tools

Every model mutation (whether triggered by the 2D editor, numeric inspector, or AI assistant) compiles to a typed `ScenarioOperation` (see `docs/DATA_MODEL.md`):
- Applying an operation is a pure function: `applyOperation(snapshot, op) -> { nextSnapshot, inverseOp }`.
- **Undo/Redo** simply pops/re-applies inverse operations on the active scenario's command stack.
- **Scenario Diff** computes `diffSnapshots(baseSnapshot, draftSnapshot)` deterministically by stable entity `id`.
- **Approval** atomically promotes the draft snapshot to become the new `base` snapshot and archives the old base snapshot for auditability.
