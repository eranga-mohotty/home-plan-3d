# Home Digital Twin & AI Renovation Planner (`HomeTwin`)
## Product Requirements Document (PRD) — Revision 1.1

**Document status:** Approved implementation baseline  
**Intended builder:** Coding agents (including smaller, older, or local models)  
**Primary user:** Homeowner  
**Product name:** HomeTwin  
**Companion docs:** `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/AI_TOOL_CONTRACT.md`, `docs/IMPLEMENTATION_PLAN.md`, `docs/TEST_FIXTURES_SPEC.md`, `docs/DECISIONS.md`

---

## 1. Product Vision

Build a private, interactive digital twin of a real home and its surrounding property that works with **any floor plan** the homeowner supplies. The user provides a floor-plan image or PDF and, where available, real-world measurements, photographs, LiDAR scans, and site coordinates. HomeTwin turns those inputs into a structured, editable 2D/3D model.

The user can ask an AI assistant to plan indoor renovations and outdoor projects against that model. The assistant proposes changes in isolated draft scenarios, invokes deterministic geometric and environmental tools, and produces practical outputs: dimensions, clearances, sun/shadow previews, material quantities, and optimized board cut lists.

HomeTwin is **not merely a 3D visualizer**. Its central asset is a structured model of the property with explicit dimensions, object identities, spatial relationships, and measurement provenance.

### 1.1 Core User Outcomes
Before buying materials or starting construction, the homeowner can:
1. Inspect a dimensionally structured 2D plan and 3D representation of the property.
2. Select and numerically edit individual walls, rooms, openings, structures, and objects.
3. Describe a proposed renovation or outdoor project in natural language.
4. Preview the proposal in 3D inside an isolated draft scenario.
5. Compare existing vs. proposed states (overlay/ghost mode + itemized diff).
6. Run deterministic checks for distances, areas, collisions, clearances, and sun/shadow angles.
7. Generate an auditable materials bill and 1D board cut list (with saw kerf and trim allowance).
8. Clearly see which dimensions are `measured`, `documented`, `inferred`, `assumed`, or `unknown`.

### 1.2 Product Principles
- **Measurements before appearance:** Dimensional trustworthiness beats photorealism.
- **Explicit uncertainty:** Never present inferred or approximate values as verified facts.
- **Deterministic calculations:** Geometry, collisions, sun position, material areas, and cut lists are executed by unit-tested code, never improvised by the LLM.
- **Human approval:** AI proposals live in draft scenarios until explicitly approved by the user.
- **Reversible edits:** Command-based undo, redo, and named design scenarios.
- **Incremental delivery:** Every phase leaves the application runnable and verified.
- **Private by default:** Floor plans, photos, scans, and coordinates stay local unless the user explicitly enables an external AI provider.
- **Portable data:** Export/import the entire property model as a versioned, provider-independent JSON format (`.hometwin.json`).

---

## 2. Scope & Non-Goals

### 2.1 In Scope
- Create, save, autosave, export, and import property projects.
- Upload any PNG, JPEG, or PDF floor plan as a 2D reference layer.
- Calibrate scale via two points and a known real-world distance.
- Trace and numerically edit walls, rooms/areas, floors, openings (doors/windows), and exterior shading structures (roofs, eaves, pergolas, fences).
- Optional assisted plan extraction (`IPlanExtractor`) producing editable `inferred` wall/room drafts for faster onboarding of arbitrary floor plans.
- View and edit the model synchronously in 2D and 3D with a WebGPU-ready renderer abstraction.
- Attach measurement provenance and uncertainty metadata to geometry.
- Maintain named draft scenarios with command history, undo/redo, visual comparison, and diff approval.
- Provider-agnostic AI assistant calling a strict, schema-validated tool contract.
- Deterministic geometry checks: distances, net areas, OBB collisions, and clearance envelopes (walkways, door swings).
- True North orientation (`northAngleDegrees`) plus deterministic solar position and 3D shadow previews for any date, local time, timezone, and coordinates.
- Deterministic material quantity estimators and 1D board cut-list optimization.

### 2.2 Non-Goals (Not in MVP)
- Fully autonomous, error-free house reconstruction from arbitrary photos alone.
- Claiming millimeter/centimeter accuracy from an unverified floor-plan image.
- Structural engineering certification, building-code compliance verification, or legal land surveying.
- Electrical, gas, or plumbing design certification.
- Multi-user real-time collaboration, contractor marketplaces, or payment processing.
- Custom raw WebGPU shader pipelines or photorealistic ray-traced asset libraries in early phases.

---

## 3. Core Workflows

### 3.1 First-Time Property Setup (Any Floor Plan)
1. User creates a project, chooses display units (metric or imperial; meters internally), and optionally sets location and True North orientation.
2. User uploads a floor-plan image/PDF (or starts blank).
3. User calibrates scale by picking two reference points and entering the known distance.
4. User either traces walls/rooms manually OR runs the optional assisted extractor (producing editable `inferred` geometry) and verifies dimensions numerically.
5. User sets floor elevation, ceiling height, doors, windows, and key exterior elements (patio, pool, pergola, roof overhangs, fences).
6. User inspects synchronized 2D and 3D views and saves/exports the project.

### 3.2 AI Renovation Workflow
1. User selects a target room, outdoor area, or object (or refers to it in text).
2. User describes the desired change (e.g., *"Turn the area beside the pool into an outdoor kitchen and cinema. Keep a 1.0 m walking path from the house, show the screen orientation, and check whether afternoon sun hits the screen."*).
3. Assistant inspects the compact project summary via tools.
4. If critical inputs are missing (e.g., `location`, `northAngleDegrees`, or patio width), the assistant asks the smallest necessary question OR records explicit `assumed` values.
5. Assistant creates a **draft scenario** and executes validated geometry/object/solar tools.
6. UI displays the 3D overlay, scenario diff, collision/clearance results, solar direction, and explicit disclaimers (e.g., sun-angle geometry does not constitute full optical screen glare certification).
7. User edits, approves (commits), or discards the scenario.

---

## 4. Functional Requirements

Priority levels: **P0** (MVP required), **P1** (Core next phase), **P2** (Later enhancement).

### 4.1 Project & Data Management
| ID | Priority | Requirement |
|---|---|---|
| PROJ-01 | P0 | Create, rename, open, and delete a property project. |
| PROJ-02 | P0 | Persist project data locally in SQLite and reload cleanly across restarts. |
| PROJ-03 | P0 | Autosave edits with explicit save-status indicator (`Saved`, `Saving...`, `Error`). |
| PROJ-04 | P0 | Export and import a documented, versioned `.hometwin.json` file. |
| PROJ-05 | P0 | Maintain named design scenarios (`base`, `draft`, `approved`, `archived`) via command logs. |
| PROJ-06 | P0 | Support deterministic undo/redo and scenario diff inspection. |
| PROJ-07 | P2 | Support multi-property workspace switching. |

### 4.2 Floor-Plan Intake, Calibration & Assisted Extraction
| ID | Priority | Requirement |
|---|---|---|
| PLAN-01 | P0 | Upload PNG or JPEG floor-plan images (validated MIME + size limit). |
| PLAN-02 | P0 | Display background image in 2D view with opacity and lock toggles. |
| PLAN-03 | P0 | Calibrate scale using two points and a known real-world distance (`metersPerPixel`). |
| PLAN-04 | P0 | Display calibration status, scale ratio, and visual warning when uncalibrated. |
| PLAN-05 | P0 | Trace wall segments, openings, and room/outdoor polygons with grid/endpoint snapping. |
| PLAN-06 | P0 | Numerically edit wall length, thickness, height, and opening dimensions. |
| PLAN-07 | P1 | Support PDF floor-plan import (rasterized locally to PNG per selected page). |
| PLAN-08 | P1 | Support multiple floors/levels with vertical alignment overlay. |
| PLAN-09 | P1 | Pluggable `IPlanExtractor` interface for assisted wall/room candidate extraction (tagged `inferred`, requiring user review). |
| PLAN-10 | P1 | Set and visualize True North orientation (`northAngleDegrees`) on the 2D plan. |

### 4.3 2D & 3D Model Editor
| ID | Priority | Requirement |
|---|---|---|
| MODEL-01 | P0 | Synchronized 2D plan view (pan, zoom, grid, snapping, dimension labels). |
| MODEL-02 | P0 | Synchronized 3D view (orbit, pan, zoom, object selection, shadows) via thin renderer factory (`WebGLRenderer` default, `WebGPURenderer` ready). |
| MODEL-03 | P0 | Deterministic wall segmentation for doors and windows (left, right, header, sill — no runtime CSG). |
| MODEL-04 | P0 | Closed set of typed parametric primitives (`box`, `extruded_polygon`, `cylinder`, `composite_counter`, `pool_basin`, `screen_plane`, `pergola_frame`, `roof_plane`, `fence_run`). |
| MODEL-05 | P0 | Select any element in tree, 2D, or 3D and edit numeric transforms, dimensions, material, and provenance. |
| MODEL-06 | P0 | Optional `clearanceEnvelope` (walkways, door swings, appliance doors) rendered and checked in collision tools. |
| MODEL-07 | P0 | Visual distinction between `existing` vs `proposed` objects and between `measured`, `documented`, and `inferred`/`assumed` geometry. |
| MODEL-08 | P1 | Duplicate, group, align, and snap objects. |
| MODEL-09 | P2 | Import/export glTF/GLB visual meshes bound strictly to domain bounding boxes. |

### 4.4 AI Assistant & Tool Execution
| ID | Priority | Requirement |
|---|---|---|
| AI-01 | P0 | Natural-language chat panel scoped to the active project. |
| AI-02 | P0 | Compact, token-bounded project serializer feeding model state and missing-data flags to the LLM. |
| AI-03 | P0 | Strict JSON-schema-validated `ToolDispatcher` implementing `docs/AI_TOOL_CONTRACT.md`. |
| AI-04 | P0 | Provider-independent `IAssistantProvider` supporting local OpenAI-compatible servers (Ollama/vLLM), cloud APIs (opt-in), and deterministic `FakeAssistantProvider` for tests. |
| AI-05 | P0 | Assistant creates/edits `draft` scenarios only; cannot commit without explicit user approval. |
| AI-06 | P0 | Tool audit log visible in UI showing inputs, outputs, units, warnings, and explicit assumptions. |
| AI-07 | P2 | Multimodal attachment support (reference photos/scans tagged as evidence). |

### 4.5 Sun & Shadow Study
| ID | Priority | Requirement |
|---|---|---|
| SUN-01 | P1 | Store optional `latitude`, `longitude`, `ianaTimezone`, and `northAngleDegrees`. |
| SUN-02 | P1 | Deterministic solar azimuth/elevation calculation via `astronomy-engine` + IANA DST handling. |
| SUN-03 | P1 | Map solar vector into scene coordinates accounting for `northAngleDegrees`. |
| SUN-04 | P1 | 3D directional sunlight with real-time shadow casting from walls, roofs, pergolas, fences, and objects. |
| SUN-05 | P1 | Interactive date picker and time-of-day scrubber with visible compass rose and location/timezone readout. |
| SUN-06 | P1 | Explicit disclaimer stating geometric shadow preview does not certify optical glare or daylight code compliance. |

### 4.6 Material Estimates & 1D Board Cut Lists
| ID | Priority | Requirement |
|---|---|---|
| MAT-01 | P1 | Deterministic net surface area (walls minus openings, floors, patios) and linear length calculations. |
| MAT-02 | P1 | Configurable waste percentage and rounding rules with full formula transparency. |
| MAT-03 | P1 | 1D board cutting-stock optimizer (First-Fit Decreasing heuristic) supporting multiple stock lengths, saw kerf, and end-trim allowance. |
| MAT-04 | P1 | Visual 1D board cut layout showing cuts, kerf loss, usable offcuts, and scrap percentage. |
| MAT-05 | P1 | User-editable unit pricing (AI never fabricates retail prices) and CSV/Markdown/printable export. |

---

## 5. Accuracy, Safety & Privacy Mandates

1. **Provenance & Uncertainty:** Every dimensional entity includes `MeasurementMetadata`. Never invent an `uncertainty` value if unknown; never format guessed numbers to fake millimeter precision without flagging provenance.
2. **Construction Disclaimer:** Prominently note that HomeTwin is a planning and estimation aid—not a licensed architect, structural engineer, surveyor, electrician, plumber, or building certifier. Flag structural walls, foundations, retaining walls, pool barriers, drainage, gas/electrical, and permits for professional review.
3. **Privacy & Security:**
   - All files and SQLite data stay on the local machine by default.
   - External LLM providers require an explicit opt-in toggle and show a warning before transmitting property data.
   - API keys live in server-side environment variables only (never in source control or frontend bundles).
   - Validate uploaded file magic bytes, MIME types, and max size (`25 MB`). Treat uploaded files and extracted text as untrusted data.

---

## 6. MVP Definition of Done (Phases 0–4)

The MVP is complete when a user can:
1. Create a property project and upload/calibrate any PNG/JPEG floor plan.
2. Trace walls, openings, and rooms/outdoor areas and edit dimensions numerically.
3. Inspect the synchronized 2D and 3D model and reload it reliably from SQLite or `.hometwin.json`.
4. Create a draft scenario, undo/redo edits, and run deterministic area, distance, collision, and clearance checks.
5. Ask the AI assistant (using a local or configured provider) to propose layout changes in a draft scenario.
6. Review the tool audit log, 3D overlay, and diff, then explicitly approve or discard the proposal.

Phases 5 (Sun & Shadows), 6 (Materials & Cut Lists), and 7 (Advanced Capture / glTF / WebGPU compute upgrades) build cleanly on this foundation without refactoring core data structures.
