import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION } from "@hometwin/shared-schemas";
import Fastify, { type FastifyInstance } from "fastify";

const DEFAULT_PORT = 3001;
const DEFAULT_HOST = "127.0.0.1";

export interface HealthResponse {
  status: "ok";
  service: "@hometwin/backend";
  schemaVersion: string;
  timestamp: string;
}

export interface BuildServerOptions {
  logger?: boolean;
}

export function buildServer(options: BuildServerOptions = {}): FastifyInstance {
  const server = Fastify({ logger: options.logger ?? false });

  server.get<{ Reply: HealthResponse }>("/api/health", async () => ({
    status: "ok",
    service: "@hometwin/backend",
    schemaVersion: SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
  }));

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
  const server = buildServer({ logger: true });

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
