import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION } from "@hometwin/shared-schemas";
import Fastify, { type FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { assistantRoutes } from "./api/assistant.routes.js";
import { floorplanRoutes } from "./api/floorplans.routes.js";
import { projectRoutes } from "./api/projects.routes.js";
import { scenarioRoutes } from "./api/scenarios.routes.js";
import type { IAssistantProvider } from "./infrastructure/ai/index.js";
import {
  initDatabase,
  type HomeTwinDatabase,
} from "./infrastructure/db/index.js";
import type { IPlanExtractor } from "./infrastructure/plan-extractor/index.js";
import { AssetStorage } from "./infrastructure/storage/index.js";

const DEFAULT_PORT = 3001;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_DB_RELATIVE_PATH = "data/hometwin.sqlite";

export interface HealthResponse {
  status: "ok";
  service: "@hometwin/backend";
  schemaVersion: string;
  timestamp: string;
}

export interface BuildServerOptions {
  logger?: boolean;
  dbPath?: string;
  /** Externally managed Kysely instance; caller is responsible for closing it. */
  db?: Kysely<HomeTwinDatabase>;
  /** Root directory for local floor-plan asset storage (defaults next to dbPath or ./data). */
  storageRootDir?: string;
  /** Optional injected AssetStorage instance. Pass storageRootDir to match when using custom extractors. */
  assetStorage?: AssetStorage;
  /** Optional injected plan extractor (defaults to StubPlanExtractor). */
  planExtractor?: IPlanExtractor;
  /** Optional injected AI assistant provider (defaults to deterministic renovation fake). */
  assistantProvider?: IAssistantProvider;
}

export function buildServer(options: BuildServerOptions = {}): FastifyInstance {
  const server = Fastify({ logger: options.logger ?? false });

  const ownedConnection = options.db
    ? null
    : initDatabase(options.dbPath ?? ":memory:");
  const db = options.db ?? ownedConnection?.db;
  if (!db) {
    throw new Error("Failed to initialize database connection");
  }

  if (ownedConnection) {
    server.addHook("onClose", async () => {
      await ownedConnection.close();
    });
  }

  const storageRootDir =
    options.storageRootDir !== undefined
      ? resolve(options.storageRootDir)
      : options.dbPath && options.dbPath !== ":memory:"
        ? dirname(resolve(options.dbPath))
        : resolve(process.cwd(), "data");
  const assetStorage =
    options.assetStorage ?? new AssetStorage({ rootDir: storageRootDir });

  server.get<{ Reply: HealthResponse }>("/api/health", async () => ({
    status: "ok",
    service: "@hometwin/backend",
    schemaVersion: SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
  }));

  server.register(projectRoutes, { db, assetStorage });
  server.register(scenarioRoutes, { db });
  server.register(floorplanRoutes, {
    db,
    assetStorage,
    storageRootDir,
    ...(options.planExtractor !== undefined
      ? { planExtractor: options.planExtractor }
      : {}),
  });
  server.register(assistantRoutes, {
    db,
    ...(options.assistantProvider !== undefined
      ? { assistantProvider: options.assistantProvider }
      : {}),
  });

  return server;
}

function parsePort(rawPort: string | undefined): number {
  const trimmed = rawPort?.trim();
  if (!trimmed) {
    return DEFAULT_PORT;
  }

  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT environment variable: ${rawPort}`);
  }

  return parsed;
}

function isEntryPoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }

  return resolve(entryArg) === fileURLToPath(import.meta.url);
}

async function start(): Promise<void> {
  const port = parsePort(process.env.PORT);
  const host = process.env.HOST?.trim() || DEFAULT_HOST;
  const dbPath =
    process.env.DB_PATH?.trim() ||
    resolve(process.cwd(), DEFAULT_DB_RELATIVE_PATH);
  const server = buildServer({ logger: true, dbPath });

  try {
    await server.listen({ port, host });
  } catch (error) {
    server.log.error(error);
    process.exitCode = 1;
  }
}

if (isEntryPoint()) {
  start().catch((error: unknown) => {
    console.error("Failed to start @hometwin/backend:", error);
    process.exitCode = 1;
  });
}
