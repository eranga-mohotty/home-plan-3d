# HomeTwin — Architecture Decision Records (`docs/DECISIONS.md`)

Decisions recorded here are **locked** unless explicitly revisited by the project owner. Coding agents must follow these ADRs instead of re-debating technology choices across sessions.

---

## ADR-001: Unified TypeScript Monorepo for Greenfield Builds
- **Status:** Accepted
- **Context:** Early PRD drafts suggested React/TS frontend + ASP.NET Core/C# backend. When targeting smaller, older, or local coding models, maintaining dual-language DTOs, validation schemas, and geometry math across C# and TypeScript creates high drift and token overhead.
- **Decision:** Use a unified TypeScript `pnpm` monorepo (`shared-schemas` + `geometry-core` + Fastify/SQLite/Kysely backend + React/Vite/R3F frontend) with MIT-licensed runtime dependencies.
- **Consequences:** Single Zod schema source of truth, zero duplicated geometry math (both backend AI tools and frontend 2D/3D editors import `packages/geometry-core`), and fast local setup with Node + pnpm.

## ADR-002: Three.js Standard PBR + Thin Renderer Factory (WebGPU-Ready) Instead of Raw WebGPU API
- **Status:** Accepted
- **Context:** WebGPU is supported across major browsers, and Three.js `r188` ships a mature `WebGPURenderer`. However, raw WebGPU (WGSL pipelines, bind groups, swap chains) and bleeding-edge TSL custom shaders are error-prone for older/local coding models.
- **Decision:** Use Three.js / React Three Fiber with standard PBR materials (`MeshStandardMaterial`, `MeshPhysicalMaterial`) and isolate renderer instantiation in `apps/frontend/src/three/createRenderer.ts`. Default to `WebGLRenderer` in Phases 0–6; support opt-in `WebGPURenderer` (`three/webgpu` with WebGL2 fallback) and reserve GPU compute shaders for Phase 7 (point clouds / solar heatmaps). Ban `ShaderMaterial`, `PCFSoftShadowMap` (removed in r186), and `THREE.Clock`.
- **Consequences:** Maximum reliability for smaller coding agents today with a zero-rewrite path to WebGPU acceleration later.

## ADR-003: Deterministic Wall Segmentation Instead of 3D CSG Booleans
- **Status:** Accepted
- **Context:** Punching doors and windows using runtime 3D CSG boolean libraries introduces fragile triangle topology, z-fighting, and crashes on coplanar faces.
- **Decision:** Split walls deterministically along their local X axis into box primitives (full segments, headers, sills) inside `packages/geometry-core/src/wall-segments.ts`.
- **Consequences:** Fast, exact, watertight geometry and exact net wall surface areas directly from the same builder.

## ADR-004: Right-Handed Y-Up Coordinate System (`+X` Right, `+Y` Up, `+Z` Down)
- **Status:** Accepted
- **Context:** Mixing 2D screen coordinates (`+Y` down) with 3D world coordinates (`+Y` up, `-Z` forward) causes mirrored rooms and flipped rotations.
- **Decision:** Store 2D plan points as `{ x, z }` in meters (`+X` right, `+Z` down), mapping directly to 3D `{ x, y, z }` with `+Y` up. Store `northAngleDegrees` on `Project` to rotate solar azimuth into plan coordinates cleanly.
- **Consequences:** Zero mirroring between 2D SVG/Canvas and 3D Three.js views.

## ADR-005: Command Pattern (`ScenarioOperation`) for Undo/Redo, Diffs & AI Edits
- **Status:** Accepted
- **Context:** Supporting undo/redo, draft scenarios, visual diffs, and AI tool calls via separate ad-hoc mutation paths causes state corruption.
- **Decision:** Route every model mutation through typed `ScenarioOperation` commands with pure `applyOperation` / `invertOperation` functions.
- **Consequences:** Unified auditability, trivial undo/redo, and guaranteed draft isolation for AI tool calls.

## ADR-006: `astronomy-engine` (MIT) + IANA Timezones for Solar Geometry
- **Status:** Accepted
- **Context:** Solar calculations must handle northern/southern hemispheres, leap years, and daylight-saving transitions accurately without external paid APIs or non-permissive licenses.
- **Decision:** Use zero-dependency, MIT-licensed `astronomy-engine` (accurate to ±1 arcminute against VSOP87/NOVAS) paired with native `Intl.DateTimeFormat` IANA timezone resolution.
- **Consequences:** Offline, deterministic, cross-platform solar accuracy with verifiable golden tests.

## ADR-007: Pluggable `IPlanExtractor` for Arbitrary Floor-Plan Onboarding
- **Status:** Accepted
- **Context:** Pure manual tracing works for one house, but handling arbitrary user floor plans benefits from assisted extraction without trusting unverified AI geometry blindly.
- **Decision:** Define an `IPlanExtractor` interface that outputs candidate walls, openings, and room labels strictly tagged `sourceType: "inferred"` into a user review step inside the 2D editor.
- **Consequences:** Faster onboarding for any floor plan while preserving the "measurements before appearance" provenance principle.
