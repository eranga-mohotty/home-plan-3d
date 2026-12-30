import { deflateSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";

interface ProjectCreateResponse {
  id: string;
  name: string;
  activeScenarioId: string;
}

interface FloorPlanResponse {
  id: string;
  widthPx: number;
  heightPx: number;
  calibration: {
    knownDistanceMeters: number;
    metersPerPixel: number;
  } | null;
}

interface MeasurementDto {
  sourceType?: string;
  verifiedByUser?: boolean;
}

interface WallDto {
  id?: string;
  startPoint?: { x: number; z: number };
  endPoint?: { x: number; z: number };
  openings?: Array<{ id?: string; type?: string; measurement?: MeasurementDto }>;
  measurement?: MeasurementDto;
}

interface RoomDto {
  id?: string;
  name?: string;
  measurement?: MeasurementDto;
}

interface ScenarioSnapshotDto {
  rooms?: RoomDto[];
  walls?: WallDto[];
  objects?: unknown[];
}

interface ScenarioResponse {
  id: string;
  snapshot?: ScenarioSnapshotDto;
}

interface ExtractResponse {
  extractorName: string;
  candidates: {
    walls: WallDto[];
    rooms: RoomDto[];
  };
}

const PROJECTS_CREATE_RE = /\/api\/projects$/;
const PROJECT_PATCH_RE = /\/api\/projects\/[^/]+$/;
const SCENARIOS_LIST_RE = /\/api\/projects\/[^/]+\/scenarios$/;
const FLOOR_PLAN_UPLOAD_RE = /\/api\/projects\/[^/]+\/floor-plans$/;

function computeCrc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, "ascii");
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuffer, data]);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(computeCrc32(crcInput), 0);

  return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer]);
}

function createSolidPngBuffer(
  width: number,
  height: number,
  rgb: readonly [number, number, number],
): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // standard filtering
  ihdr[12] = 0; // non-interlaced

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(height * stride);
  const [r, g, b] = rgb;
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // filter type: None
    for (let x = 0; x < width; x += 1) {
      const pxOffset = rowOffset + 1 + x * 3;
      raw[pxOffset] = r;
      raw[pxOffset + 1] = g;
      raw[pxOffset + 2] = b;
    }
  }

  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", deflateSync(raw)),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function computeWallLengthMeters(wall: WallDto): number {
  const start = wall.startPoint;
  const end = wall.endPoint;
  if (!start || !end) return 0;
  return Math.hypot(end.x - start.x, end.z - start.z);
}

async function assert3DCanvasHealthy(page: Page): Promise<void> {
  await expect(page.locator(".ht-webgl-fallback")).toHaveCount(0);
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThan(0);
  expect(box?.height ?? 0).toBeGreaterThan(0);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await expect(page.locator(".ht-webgl-fallback")).toHaveCount(0);
}

async function createIsolatedProject(
  page: Page,
  projectName: string,
): Promise<{ projectId: string; scenarioId: string }> {
  await expect(page.getByText("API Online")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Loading workspace..." })).toHaveCount(0);

  const createPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      PROJECTS_CREATE_RE.test(new URL(response.url()).pathname),
  );
  const scenariosPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      SCENARIOS_LIST_RE.test(new URL(response.url()).pathname),
  );

  const welcomeHeading = page.getByRole("heading", { name: "Welcome to HomeTwin" });
  const isEmptyState = await welcomeHeading.isVisible();

  if (isEmptyState) {
    await page.getByRole("textbox", { name: "New project name" }).fill(projectName);
    await page.getByRole("button", { name: "Create Project" }).click();
  } else {
    await page.getByRole("button", { name: /new project/i }).click();
  }

  const createRes = await createPromise;
  expect(createRes.status()).toBe(201);
  const project = (await createRes.json()) as ProjectCreateResponse;

  const scenariosRes = await scenariosPromise;
  expect(scenariosRes.status()).toBe(200);
  const scenarios = (await scenariosRes.json()) as ScenarioResponse[];
  expect(scenarios.length).toBeGreaterThan(0);
  const scenarioId = project.activeScenarioId;

  if (!isEmptyState) {
    const renamePatchPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        PROJECT_PATCH_RE.test(new URL(response.url()).pathname) &&
        new URL(response.url()).pathname.endsWith(`/${project.id}`),
    );
    await page.getByLabel("Project name", { exact: true }).fill(projectName);
    const renameRes = await renamePatchPromise;
    expect(renameRes.status()).toBe(200);
    await expect(page.locator(".ht-save-badge")).toHaveText("Saved");
  }

  await expect(
    page.getByRole("region", { name: "Walls" }).getByRole("heading", { name: "Walls (0)" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Rooms" }).getByRole("heading", { name: "Rooms (0)" }),
  ).toBeVisible();

  return { projectId: project.id, scenarioId };
}

test("Phase 2 E2E: upload floor plan, calibrate 2-point scale, review & accept extracted candidates, resize wall, and verify 3D", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const consoleWarnings: string[] = [];

  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const url = msg.location().url;
      consoleErrors.push(url ? `${msg.text()} (${url})` : msg.text());
    } else if (msg.type() === "warning") {
      consoleWarnings.push(msg.text());
    }
  });

  await page.goto("/");

  const { projectId, scenarioId } = await createIsolatedProject(page, "Phase 2 E2E FloorPlan");
  const scenarioPatchPath = `/api/projects/${projectId}/scenarios/${scenarioId}`;
  const planSvg = page.getByRole("group", { name: "2D floor plan editor" });

  // 1. Upload a programmatically generated 400x300 PNG on the Floor Plan tab.
  const floorPlanTab = page.getByRole("tab", { name: /^Floor Plan/ });
  await floorPlanTab.click();

  const uploadPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      FLOOR_PLAN_UPLOAD_RE.test(new URL(response.url()).pathname),
  );
  const pngBuffer = createSolidPngBuffer(400, 300, [226, 232, 240]);
  await page.getByLabel("Upload floor plan (PNG or JPEG)").setInputFiles({
    name: "phase2-sample-plan.png",
    mimeType: "image/png",
    buffer: pngBuffer,
  });

  const uploadRes = await uploadPromise;
  expect(uploadRes.status()).toBe(201);
  const uploaded = (await uploadRes.json()) as FloorPlanResponse;
  expect(uploaded.widthPx).toBe(400);
  expect(uploaded.heightPx).toBe(300);
  expect(uploaded.calibration).toBeNull();
  const assetId = uploaded.id;

  // 2. Verify uncalibrated banner and overlay state appear.
  const uncalibratedBanner = page.getByTestId("uncalibrated-banner");
  const overlay = page.getByTestId("floor-plan-overlay");
  await expect(uncalibratedBanner).toBeVisible();
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveAttribute("data-calibrated", "false");
  await expect(overlay.locator("image")).toBeVisible();

  // 3. Complete 2-point calibration (note: placing Point A auto-advances pick target to B).
  await page.getByRole("button", { name: "Pick Point A" }).click();
  await expect(page.getByRole("button", { name: "Picking A..." })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const svgBox = await planSvg.boundingBox();
  expect(svgBox).not.toBeNull();
  const svgWidth = svgBox?.width ?? 0;
  const svgHeight = svgBox?.height ?? 0;
  expect(svgWidth).toBeGreaterThan(0);
  expect(svgHeight).toBeGreaterThan(0);

  await planSvg.click({
    position: { x: Math.round(svgWidth * 0.3), y: Math.round(svgHeight * 0.4) },
  });
  await expect(page.getByTestId("calibration-marker-a")).toBeVisible();
  await expect(page.getByRole("button", { name: "Picking B..." })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await planSvg.click({
    position: { x: Math.round(svgWidth * 0.7), y: Math.round(svgHeight * 0.6) },
  });
  await expect(page.getByTestId("calibration-marker-b")).toBeVisible();
  await expect(page.getByTestId("calibration-line")).toBeVisible();

  await page.getByLabel("Known distance").fill("5.0");
  await expect(page.getByLabel("Calibration distance unit")).toHaveValue("m");
  const scaleReadout = page.getByTestId("meters-per-pixel-readout");
  await expect(scaleReadout).toContainText(/Scale:\s+\d+\.\d+\s+m\/px/);

  const calibratePath = `/api/projects/${projectId}/floor-plans/${assetId}/calibration`;
  const calibratePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === calibratePath,
  );
  await page.getByRole("button", { name: "Save Calibration" }).click();

  const calibrateRes = await calibratePromise;
  expect(calibrateRes.status()).toBe(200);
  const calibrated = (await calibrateRes.json()) as FloorPlanResponse;
  expect(calibrated.calibration).not.toBeNull();
  expect(calibrated.calibration?.knownDistanceMeters).toBeCloseTo(5, 6);
  const expectedMpp = (calibrated.calibration?.metersPerPixel ?? 0).toFixed(6);
  expect(calibrated.calibration?.metersPerPixel ?? 0).toBeGreaterThan(0);

  await expect(page.getByTestId("calibrated-status")).toContainText(`${expectedMpp} m/px`);
  await expect(scaleReadout).toContainText(`${expectedMpp} m/px`);
  await expect(uncalibratedBanner).toHaveCount(0);
  await expect(overlay).toHaveAttribute("data-calibrated", "true");

  // 4. Extract candidates and confirm DB stays untouched until explicitly accepted.
  const extractPath = `/api/projects/${projectId}/floor-plans/${assetId}/extract`;
  const extractPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === extractPath,
  );
  await page.getByRole("button", { name: "Extract Candidates" }).click();

  const extractRes = await extractPromise;
  expect(extractRes.status()).toBe(200);
  const extracted = (await extractRes.json()) as ExtractResponse;
  expect(extracted.extractorName).toBe("stub-plan-extractor");
  expect(extracted.candidates.walls).toHaveLength(4);
  expect(extracted.candidates.rooms).toHaveLength(1);
  const extractedOpeningsCount = extracted.candidates.walls.reduce(
    (sum, wall) => sum + (wall.openings?.length ?? 0),
    0,
  );
  expect(extractedOpeningsCount).toBe(2);

  const dialog = page.getByRole("dialog", { name: "Review Extracted Candidates" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".ht-fp-badge-inferred")).toHaveCount(8);
  const addAcceptedBtn = dialog.getByRole("button", { name: "Add Accepted to Floor" });
  await expect(addAcceptedBtn).toBeDisabled();

  // Verify database scenario snapshot is untouched before confirmation.
  const preConfirmRes = await page.request.get(scenarioPatchPath);
  expect(preConfirmRes.status()).toBe(200);
  const preConfirmScenario = (await preConfirmRes.json()) as ScenarioResponse;
  expect(preConfirmScenario.snapshot?.walls ?? []).toHaveLength(0);
  expect(preConfirmScenario.snapshot?.rooms ?? []).toHaveLength(0);
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(0);
  await expect(planSvg.locator("[data-room-id]")).toHaveCount(0);

  await dialog.getByRole("button", { name: "Select All" }).click();
  await expect(addAcceptedBtn).toBeEnabled();

  const extractSavePromise = page.waitForResponse(async (response) => {
    if (
      response.request().method() !== "PATCH" ||
      new URL(response.url()).pathname !== scenarioPatchPath ||
      response.status() !== 200
    ) {
      return false;
    }
    const body = (await response.json()) as ScenarioResponse;
    const walls = body.snapshot?.walls ?? [];
    const rooms = body.snapshot?.rooms ?? [];
    return (
      walls.length === 4 &&
      rooms.length === 1 &&
      walls.every(
        (w) => w.measurement?.sourceType === "inferred" && w.measurement.verifiedByUser === false,
      ) &&
      rooms.every(
        (r) => r.measurement?.sourceType === "inferred" && r.measurement.verifiedByUser === false,
      )
    );
  });

  await addAcceptedBtn.click();
  await expect(dialog).toHaveCount(0);
  const extractSaveRes = await extractSavePromise;
  expect(extractSaveRes.status()).toBe(200);
  await expect(page.locator(".ht-save-badge")).toHaveText("Saved");

  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
  await expect(planSvg.locator('[data-wall-id][data-source-type="inferred"]')).toHaveCount(4);
  await expect(planSvg.locator("[data-room-id]")).toHaveCount(1);
  await expect(planSvg.locator("[data-opening-id]")).toHaveCount(2);

  await page.getByRole("tab", { name: "Model" }).click();
  const roomsSection = page.getByRole("region", { name: "Rooms" });
  const wallsSection = page.getByRole("region", { name: "Walls" });
  await expect(roomsSection.getByRole("heading", { name: "Rooms (1)" })).toBeVisible();
  await expect(roomsSection.locator("button.ht-hier-item")).toHaveCount(1);
  await expect(roomsSection).toContainText("Inferred Room (Stub)");
  await expect(wallsSection.getByRole("heading", { name: "Walls (4)" })).toBeVisible();
  await expect(wallsSection.locator("button.ht-hier-item")).toHaveCount(4);
  await expect(wallsSection.locator(".ht-prov-dot-inferred")).toHaveCount(4);

  // 5. Select first wall, edit its length numerically (4.0 -> 5.5), wait for autosave, verify 3D.
  const firstWallBtn = wallsSection.locator("button.ht-hier-item").first();
  await firstWallBtn.click();

  const inspectorLengthInput = page.getByLabel("Length (m)", { exact: true });
  await expect(inspectorLengthInput).toHaveValue("4");

  const resizeSavePromise = page.waitForResponse(async (response) => {
    if (
      response.request().method() !== "PATCH" ||
      new URL(response.url()).pathname !== scenarioPatchPath ||
      response.status() !== 200
    ) {
      return false;
    }
    const body = (await response.json()) as ScenarioResponse;
    const walls = body.snapshot?.walls ?? [];
    return walls.some((wall) => Math.abs(computeWallLengthMeters(wall) - 5.5) < 1e-3);
  });

  await inspectorLengthInput.fill("5.5");
  await page.getByRole("button", { name: "Apply Wall Size" }).click();

  const resizeSaveRes = await resizeSavePromise;
  expect(resizeSaveRes.status()).toBe(200);
  await expect(page.locator(".ht-save-badge")).toHaveText("Saved");
  await expect(firstWallBtn).toContainText("5.50 m");
  await expect(planSvg.locator(".ht-plan-dim-label").first()).toHaveText("5.50 m");

  const viewModeGroup = page.getByRole("group", { name: "View mode" });
  await viewModeGroup.getByRole("button", { name: "3D", exact: true }).click();
  await expect(planSvg).toHaveCount(0);
  await assert3DCanvasHealthy(page);

  if (consoleWarnings.length > 0) {
    test.info().annotations.push({
      type: "console-warning",
      description: consoleWarnings.join(" | "),
    });
    console.warn("Console warnings observed:", consoleWarnings);
  }

  expect(pageErrors, `Unexpected page errors: ${pageErrors.join(" | ")}`).toEqual([]);
  expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join(" | ")}`).toEqual([]);
});
