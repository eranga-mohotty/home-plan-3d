# HomeTwin — Coding Agent Operating Manual (`AGENTS.md`)

Read this file **at the start of every session** before inspecting or editing code.
This repository is designed so smaller, older, or local coding models can build HomeTwin reliably without inventing architecture, breaking geometry invariants, or skipping tests.

---

## 1. Session Startup Checklist (Mandatory)

Before writing a single line of code:
1. Read `docs/PROGRESS.md` to find the **single next uncompleted task ID** (e.g. `P0.1`).
2. Read the task specification in `docs/IMPLEMENTATION_PLAN.md`.
3. Read the relevant sections of `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, and (for Phase 4+) `docs/AI_TOOL_CONTRACT.md`.
4. Run `git status` and confirm the working tree is clean (or understand existing WIP).
5. State:
   - Target Task ID
   - Exact files you will create or modify
   - Verification command(s) you will run
6. Execute **ONLY** that single task ID. Do not work ahead into future phases.

---

## 2. Locked Technology Stack & Pinned Baselines

Do NOT swap frameworks, ORMs, test runners, or renderers without an approved ADR in `docs/DECISIONS.md`.

| Layer | Technology | Target Version Baseline | License |
|---|---|---|---|
| Monorepo / Runtime | Node.js LTS + `pnpm` workspaces + TypeScript (strict) | Node `>=22`, TS `^5.8` | MIT |
| Shared Schemas | `zod` | `^3.24` or `^4.x` (pin once in P0.1) | MIT |
| Geometry Core | Pure TypeScript (`packages/geometry-core`, zero DOM/Three/DB deps) | internal | MIT |
| Frontend | React + Vite + React Three Fiber + Three.js | `react@^19`, `vite@^6`, `@react-three/fiber@^9.8.2`, `three@^0.188.0` | MIT |
| 2D Plan Editor | SVG / HTML5 Canvas (React-controlled, metric world transforms) | native | MIT |
| Backend | Fastify + SQLite (`better-sqlite3`) + Kysely (typed SQL) | `fastify@^5`, `better-sqlite3@^12`, `kysely@^0.28` | MIT |
| Solar Engine | `astronomy-engine` + native `Intl.DateTimeFormat` IANA timezones | `astronomy-engine@^2.1.19` | MIT |
| Unit / Integration Tests | Vitest + React Testing Library | `vitest@^4` | MIT |
| E2E Tests | Playwright | `@playwright/test@^1.50` | Apache-2.0 (dev only) |

> **Note on existing repositories:** If a pre-existing repository already uses ASP.NET Core / C# (as originally suggested as an option in early drafts), stop in `P0.1` and confirm with the user before replacing it. For greenfield builds, use this unified TypeScript monorepo (see `docs/DECISIONS.md` ADR-001).

---

## 3. Hard Guardrails (Never Violate)

### 3.1 Architecture & Math Separation
- **NO geometry math in React components or Fastify route handlers.** All distances, areas, wall segmentation, calibrations, OBB collisions, sun vectors, and cut lists MUST live in `packages/geometry-core`.
- **NO business rule duplication** across frontend and backend. Both import `packages/shared-schemas` and `packages/geometry-core`.
- **Single source of truth:** Never store opaque rendered meshes as the house model. Render 2D and 3D views strictly from structured domain JSON.

### 3.2 Units & Coordinates
- **Meters everywhere internally.** Never store feet, inches, centimeters, millimeters, or raw pixels in geometry fields. Convert to display units only at the UI boundary.
- **Right-handed Y-up coordinate system** (see `docs/ARCHITECTURE.md` Section 3):
  - `+X` = Plan Right (East when `northAngleDegrees = 0`)
  - `+Y` = Vertical Up (elevation / height)
  - `+Z` = Plan Down (South when `northAngleDegrees = 0`)
- **Angles:** Store rotation angles in **degrees** in JSON DTOs (`rotationDeg`, `northAngleDegrees`) and convert to radians inside `geometry-core` via `degToRad()`. Never silently mix radians and degrees.

### 3.3 Three.js & WebGPU Safety Rules (Critical for Older Models)
- **Do NOT write raw WebGPU API boilerplate or custom WGSL/GLSL shaders** (`ShaderMaterial`, `RawShaderMaterial`, `onBeforeCompile`) in Phases 0–6.
- Use standard Three.js PBR materials (`MeshStandardMaterial`, `MeshPhysicalMaterial`, `MeshBasicMaterial`) and standard lights/shadow maps.
- Isolate renderer creation inside ONE file: `apps/frontend/src/three/createRenderer.ts`. Support `WebGLRenderer` by default and allow opting into `WebGPURenderer` (`three/webgpu`) with automatic WebGL2 fallback without changing scene components.
- **Three.js r186+ API traps to avoid:**
  - Do **NOT** use `THREE.PCFSoftShadowMap` (removed in r186; use `THREE.PCFShadowMap`).
  - Do **NOT** use `THREE.Clock` (deprecated in r183; use `THREE.Timer` or R3F's `delta`).
  - Do **NOT** mix imports from `'three'` and `'three/webgpu'` in the same scene component.
- **Wall Openings:** Never use 3D boolean CSG libraries to punch doors/windows. Always use the deterministic wall-segmentation builder in `packages/geometry-core`.

### 3.4 Trust, Provenance & AI Safety
- Every measurement carries `MeasurementMetadata` (`sourceType`: `measured | documented | inferred | assumed | unknown`). Never upgrade `inferred` or `assumed` to `measured` automatically.
- **AI tools NEVER mutate the base/committed project.** All AI mutations execute against a `draft` scenario via validated commands. Only an explicit user action commits a draft.
- **Local-first privacy:** Never send uploaded floor plans, photos, scans, or coordinates to any remote API unless the user explicitly enables a remote provider in settings. Never log raw file bytes, API keys, or exact coordinates.
- **No fake UI:** Never add placeholder buttons that pretend to run LiDAR reconstruction, code compliance certification, or live pricing lookups.

### 3.5 Code Hygiene & Testing
- Keep functions small and single-purpose (target `< 60` lines per function, `< 300` lines per file).
- Use explicit TypeScript types (`strict: true`, no `any`, no `@ts-ignore`).
- **Never weaken tests, skip assertions, or disable lint rules** to make a build pass.
- Every bug fix or geometry function must have a deterministic unit test in Vitest.

---

## 4. Standard Workspace Commands

Once scaffolded in `P0.1`, maintain these exact root `package.json` scripts:

```bash
pnpm install          # Install workspace dependencies
pnpm dev              # Run backend + frontend locally
pnpm build            # Typecheck + build all packages and apps
pnpm lint             # Run ESLint / TypeScript checks across workspace
pnpm test             # Run all Vitest unit + integration tests
pnpm test:e2e         # Run Playwright end-to-end tests
```

---

## 5. Task Completion & Handoff Protocol

Before declaring any task ID complete:
1. Run `pnpm build`, `pnpm lint`, and `pnpm test` (plus `pnpm test:e2e` for UI milestones).
2. Inspect `git diff` to verify no unrelated files were modified and no secrets were added.
3. Update `docs/PROGRESS.md` with:
   - Task ID marked `[x]`
   - Files created/modified
   - Exact commands run and pass/fail results
   - Any discovered edge cases or follow-up notes
4. Report concisely: changed files, commands run, test results, known limitations, and the next queued Task ID.
