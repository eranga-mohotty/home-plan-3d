import { expect, type Page, test } from "@playwright/test";

interface ScenarioPatchResponseBody {
  snapshot?: {
    rooms?: unknown[];
    walls?: Array<{
      id?: string;
      openings?: Array<{
        id?: string;
        type?: string;
      }>;
    }>;
    objects?: unknown[];
  };
}

const SCENARIO_PATCH_URL_RE = /\/api\/projects\/[^/]+\/scenarios\/[^/]+$/;

async function assert3DCanvasHealthy(page: Page): Promise<void> {
  await expect(page.locator(".ht-webgl-fallback")).toHaveCount(0);
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThan(0);
  expect(box?.height ?? 0).toBeGreaterThan(0);
}

test("Phase 1 E2E: create project, add 4-wall room, door opening, object, autosave, reload, and verify 2D/3D persistence", async ({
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

  // Start from an empty database state and wait for backend health check.
  await expect(page.getByText("API Online")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Welcome to HomeTwin" })).toBeVisible();

  // Create a new project.
  const projectNameInput = page.getByRole("textbox", { name: "New project name" });
  await projectNameInput.fill("Phase 1 E2E Home");
  await page.getByRole("button", { name: "Create Project" }).click();

  await expect(page.getByRole("region", { name: "Walls" }).getByRole("heading", { name: "Walls (0)" })).toBeVisible();

  // Add a 4-wall room and verify hierarchy + 2D SVG counts.
  await page.getByRole("button", { name: "Add 4-Wall Room" }).click();

  const wallsSection = page.getByRole("region", { name: "Walls" });
  const objectsSection = page.getByRole("region", { name: "Objects" });
  const planSvg = page.getByRole("group", { name: "2D floor plan editor" });

  await expect(wallsSection.getByRole("heading", { name: "Walls (4)" })).toBeVisible();
  await expect(wallsSection.locator("button.ht-hier-item")).toHaveCount(4);
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);

  // Select the first wall and add a door opening via the Inspector.
  await wallsSection.locator("button.ht-hier-item").first().click();

  const openingsSection = page.getByRole("region", { name: "Wall openings" });
  await expect(openingsSection.getByRole("heading", { name: "Openings (0)" })).toBeVisible();
  await expect(openingsSection.getByLabel("Opening type")).toHaveValue("door");
  await openingsSection.getByRole("button", { name: "Add Opening" }).click();

  await expect(openingsSection.getByRole("heading", { name: "Openings (1)" })).toBeVisible();
  await expect(openingsSection.locator(".ht-opening-item strong")).toHaveText("door");
  await expect(openingsSection.getByRole("button", { name: "Delete door opening" })).toBeVisible();
  await expect(planSvg.locator("[data-opening-id]")).toHaveCount(1);
  await expect(planSvg.locator(".ht-plan-door-leaf")).toHaveCount(1);

  // Prepare to capture the final autosave PATCH containing 4 walls, 1 door, and 1 object.
  const finalAutosavePromise = page.waitForResponse(async (response) => {
    if (
      response.request().method() !== "PATCH" ||
      !SCENARIO_PATCH_URL_RE.test(new URL(response.url()).pathname)
    ) {
      return false;
    }
    if (response.status() !== 200) {
      return false;
    }
    const body = (await response.json()) as ScenarioPatchResponseBody;
    const walls = body.snapshot?.walls ?? [];
    const totalOpenings = walls.reduce(
      (sum, wall) => sum + (wall.openings?.length ?? 0),
      0,
    );
    const objectCount = body.snapshot?.objects?.length ?? 0;
    return walls.length === 4 && totalOpenings === 1 && objectCount === 1;
  });

  // Add an object and verify hierarchy + 2D SVG counts.
  await page.getByRole("button", { name: "Add Object" }).click();

  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(objectsSection.locator("button.ht-hier-item")).toHaveCount(1);
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);

  // Wait for autosave PATCH 200 and Saved badge.
  const saveResponse = await finalAutosavePromise;
  expect(saveResponse.status()).toBe(200);
  await expect(page.locator(".ht-save-badge")).toHaveText("Saved");

  // Verify 3D viewport renders without fallback or crash in initial Split mode.
  await assert3DCanvasHealthy(page);

  // Reload browser and verify full SQLite persistence in both 2D and 3D views.
  await page.reload();

  await expect(page.getByText("API Online")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Active project" })).toContainText(
    "Phase 1 E2E Home",
  );
  await expect(wallsSection.getByRole("heading", { name: "Walls (4)" })).toBeVisible();
  await expect(wallsSection.locator("button.ht-hier-item")).toHaveCount(4);
  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(objectsSection.locator("button.ht-hier-item")).toHaveCount(1);
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
  await expect(planSvg.locator("[data-opening-id]")).toHaveCount(1);
  await expect(planSvg.locator(".ht-plan-door-leaf")).toHaveCount(1);
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await assert3DCanvasHealthy(page);

  // Switch through 2D -> 3D -> Split view modes and confirm each view works cleanly.
  const viewModeGroup = page.getByRole("group", { name: "View mode" });

  await viewModeGroup.getByRole("button", { name: "2D", exact: true }).click();
  await expect(planSvg).toBeVisible();
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
  await expect(planSvg.locator("[data-opening-id]")).toHaveCount(1);
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await expect(page.locator("canvas")).toHaveCount(0);

  await viewModeGroup.getByRole("button", { name: "3D", exact: true }).click();
  await expect(planSvg).toHaveCount(0);
  await assert3DCanvasHealthy(page);

  await viewModeGroup.getByRole("button", { name: "Split", exact: true }).click();
  await expect(planSvg).toBeVisible();
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
  await expect(planSvg.locator("[data-opening-id]")).toHaveCount(1);
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await assert3DCanvasHealthy(page);

  // Confirm the door opening persisted in the Inspector when re-selecting the wall.
  await wallsSection.locator("button.ht-hier-item").first().click();
  await expect(openingsSection.getByRole("heading", { name: "Openings (1)" })).toBeVisible();
  await expect(openingsSection.locator(".ht-opening-item strong")).toHaveText("door");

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
