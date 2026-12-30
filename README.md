# HomeTwin

Local-first Home Digital Twin & AI Renovation Planner built as a unified TypeScript `pnpm` monorepo.

## Workspace Layout

- `packages/shared-schemas` — Zod schemas and shared TypeScript types (`zod`)
- `packages/geometry-core` — Pure deterministic geometry, solar, and cut-list engine (no DOM, Three.js, or DB)
- `apps/backend` — Fastify API + SQLite (`better-sqlite3`) + Kysely + local asset storage + AI `ToolDispatcher`
- `apps/frontend` — React + Vite + 2D SVG/Canvas editor + React Three Fiber / Three.js 3D viewer

## Pinned Baseline Notes

- `zod` is pinned to `^3.25.76` (within the `^3.24` or `^4.x` baseline in `AGENTS.md`).
- `typescript` is pinned to `^5.8.3` (`5.x`, avoiding TS 7 incompatibilities with ESLint tooling).
- `vite` is pinned to `^6.4.6`, `vitest` to `^4.1.12`, `better-sqlite3` to `^12.11.1`, `kysely` to `^0.28.21`.

## Commands

```bash
pnpm install      # Install workspace dependencies
pnpm dev          # Run backend + frontend locally
pnpm build        # Typecheck + build all packages and apps
pnpm lint         # Run ESLint and workspace typechecks
pnpm test         # Run all Vitest unit + integration tests
pnpm test:e2e     # Run Playwright end-to-end tests
```

## Live Demo

Try the browser-only static demo on GitHub Pages (zero backend or API keys required; projects persist locally in `localStorage`):

- https://eranga-mohotty.github.io/home-plan-3d/

## Sample Projects & Attribution

- **`samples/american-farmhouse-extended.hometwin.json`** *(default demo)* — Two-story architectural sample (`1st Floor` and `2nd Floor`: 17 rooms, 30 walls, 19 objects; imperial display units; Virginia Piedmont location for interactive Sun Study preview).
  - Reference drawing: `apps/frontend/public/samples/american-farmhouse-1st-floor.png` (cropped Sheet A1.0).
  - Attribution: Adapted from **American Farmhouse Extended** by **Jay Osborne / FreeFarmhouse** (https://www.freefarmhouse.com/, Sheet A1.0/A2.0/A3.0, 2021-12-25), licensed under **CC BY-SA 4.0**. Illustrative model converted from feet/inches to internal meters — not for structural or permit construction.
- **`samples/pool-patio.hometwin.json`** — Single-floor outdoor pool and patio sample (`Asia/Colombo`).
- **`samples/rect-room.hometwin.json`** — Minimal 4 m × 3 m rectangular room fixture.

## Optional Local AI (Gemini Free Tier)

Live AI providers run strictly through the local Node backend so API keys stay off the public frontend:

```bash
GEMINI_API_KEY=... GEMINI_MODEL=gemini-3.5-flash-lite pnpm dev
```

## Documentation

Read `AGENTS.md` and `docs/PROGRESS.md` at the start of every session.
