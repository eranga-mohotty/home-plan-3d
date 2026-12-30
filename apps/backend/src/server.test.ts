import { SCHEMA_VERSION } from "@hometwin/shared-schemas";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "./server.js";

describe("GET /api/health", () => {
  const servers: Array<ReturnType<typeof buildServer>> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop();
      if (server) {
        await server.close();
      }
    }
  });

  it("returns 200 with service health metadata and an ISO timestamp", async () => {
    const server = buildServer();
    servers.push(server);

    const response = await server.inject({
      method: "GET",
      url: "/api/health",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");

    const body = response.json<{
      status: string;
      service: string;
      schemaVersion: string;
      timestamp: string;
    }>();

    expect(body.status).toBe("ok");
    expect(body.service).toBe("@hometwin/backend");
    expect(body.schemaVersion).toBe(SCHEMA_VERSION);
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
  });
});
