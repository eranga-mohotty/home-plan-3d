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

## Documentation

Read `AGENTS.md` and `docs/PROGRESS.md` at the start of every session.
