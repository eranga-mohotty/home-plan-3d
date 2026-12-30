import { expect, type Page, test } from "@playwright/test";

interface ProjectCreateResponse {
  id: string;
  name: string;
  activeScenarioId: string;
}

interface ScenarioSnapshotDto {
  rooms?: unknown[];
  walls?: unknown[];
  objects?: Array<{ id?: string; name?: string; status?: string }>;
}

interface ScenarioResponse {
  id: string;
  name: string;
  status: "base" | "draft" | "approved" | "archived";
  baseScenarioId: string | null;
  snapshot?: ScenarioSnapshotDto;
}

interface ScenarioDiffResponse {
  added: unknown[];
  removed: unknown[];
  modified: unknown[];
}

interface DiscardScenarioResponse {
  discardedScenarioId: string;
  status: "archived";
  activeScenarioId: string;
}

interface ApprovalResponse {
  approvedScenarioId: string;
  archivedScenarioId: string;
  status: "approved";
  approvedAt: string;
}

const PROJECTS_CREATE_RE = /\/api\/projects$/;
const PROJECT_PATCH_RE = /\/api\/projects\/[^/]+$/;
const SCENARIOS_LIST_RE = /\/api\/projects\/[^/]+\/scenarios$/;

interface Diagnostics {
  pageErrors: string[];
  consoleErrors: string[];
  consoleWarnings: string[];
}

function attachDiagnostics(page: Page): Diagnostics {
  const diagnostics: Diagnostics = {
    pageErrors: [],
    consoleErrors: [],
    consoleWarnings: [],
  };

  page.on("pageerror", (error) => {
    diagnostics.pageErrors.push(error.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const url = msg.location().url;
      diagnostics.consoleErrors.push(url ? `${msg.text()} (${url})` : msg.text());
    } else if (msg.type() === "warning") {
      diagnostics.consoleWarnings.push(msg.text());
    }
  });

  return diagnostics;
}

function assertCleanDiagnostics(diagnostics: Diagnostics): void {
  if (diagnostics.consoleWarnings.length > 0) {
    test.info().annotations.push({
      type: "console-warning",
      description: diagnostics.consoleWarnings.join(" | "),
    });
    console.warn("Console warnings observed:", diagnostics.consoleWarnings);
  }

  expect(
    diagnostics.pageErrors,
    `Unexpected page errors: ${diagnostics.pageErrors.join(" | ")}`,
  ).toEqual([]);
  expect(
    diagnostics.consoleErrors,
    `Unexpected console errors: ${diagnostics.consoleErrors.join(" | ")}`,
  ).toEqual([]);
}

async function assert3DCanvasHealthy(page: Page): Promise<void> {
  await expect(page.locator(".ht-webgl-fallback")).toHaveCount(0);
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThan(0);
  expect(box?.height ?? 0).toBeGreaterThan(0);
}

async function createIsolatedProject(
  page: Page,
  projectName: string,
): Promise<{ projectId: string; baseScenarioId: string }> {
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
    page.getByRole("region", { name: "Objects" }).getByRole("heading", { name: "Objects (0)" }),
  ).toBeVisible();

  return { projectId: project.id, baseScenarioId: project.activeScenarioId };
}

async function addFourWallRoom(page: Page): Promise<void> {
  const wallsSection = page.getByRole("region", { name: "Walls" });
  const planSvg = page.getByRole("group", { name: "2D floor plan editor" });

  await page.getByRole("button", { name: "Add 4-Wall Room" }).click();
  await expect(wallsSection.getByRole("heading", { name: "Walls (4)" })).toBeVisible();
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
}

async function createDraftScenario(
  page: Page,
  projectId: string,
  draftName: string,
): Promise<ScenarioResponse> {
  const scenariosPath = `/api/projects/${projectId}/scenarios`;
  const draftPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === scenariosPath,
  );

  await page.getByRole("button", { name: "New Draft" }).click();
  await page.getByRole("textbox", { name: "Draft name" }).fill(draftName);
  await page.getByRole("button", { name: "Create Draft" }).click();

  const draftRes = await draftPromise;
  expect(draftRes.status()).toBe(201);
  const draft = (await draftRes.json()) as ScenarioResponse;
  expect(draft.status).toBe("draft");
  expect(draft.name).toBe(draftName);
  expect(draft.snapshot?.walls ?? []).toHaveLength(4);
  expect(draft.snapshot?.objects ?? []).toHaveLength(0);

  await expect(page.getByTestId("scenario-status-badge")).toHaveText("Draft");
  await expect(page.getByRole("combobox", { name: "Active scenario" })).toHaveValue(draft.id);

  return draft;
}

function waitForDraftObjectCount(
  page: Page,
  projectId: string,
  draftId: string,
  expectedObjects: number,
) {
  const opsPath = `/api/projects/${projectId}/scenarios/${draftId}/operations`;
  return page.waitForResponse(async (response) => {
    if (
      response.request().method() !== "POST" ||
      new URL(response.url()).pathname !== opsPath ||
      response.status() !== 200
    ) {
      return false;
    }
    const body = (await response.json()) as ScenarioResponse;
    return (body.snapshot?.objects?.length ?? -1) === expectedObjects;
  });
}

test("Phase 3 E2E #3: create draft, add object with ghost overlay, inspect diff, and discard draft without altering base", async ({
  page,
}) => {
  const diagnostics = attachDiagnostics(page);
  await page.goto("/");

  const { projectId, baseScenarioId } = await createIsolatedProject(
    page,
    "Phase 3 E2E Discard Project",
  );
  await addFourWallRoom(page);

  const draft = await createDraftScenario(page, projectId, "Draft Discard Test");

  const planSvg = page.getByRole("group", { name: "2D floor plan editor" });
  const objectsSection = page.getByRole("region", { name: "Objects" });
  const addOpPromise = waitForDraftObjectCount(page, projectId, draft.id, 1);

  await page.getByRole("button", { name: "Add Object" }).click();
  const addOpRes = await addOpPromise;
  expect(addOpRes.status()).toBe(200);
  await expect(page.locator(".ht-save-badge")).toHaveText("Saved");
  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);

  // Verify proposed ghost overlay appears in 2D SVG for the draft object.
  const ghostLayer = planSvg.getByTestId("ghost-layer-proposed");
  await expect(ghostLayer).toBeVisible();
  await expect(ghostLayer.locator("rect")).toHaveCount(1);

  // Open Compare / Diff drawer and verify 1 added object.
  const diffPath = `/api/projects/${projectId}/scenarios/${draft.id}/diff`;
  const diffPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === diffPath,
  );
  await page.getByRole("button", { name: "Compare / Diff" }).click();

  const diffRes = await diffPromise;
  expect(diffRes.status()).toBe(200);
  const diffBody = (await diffRes.json()) as ScenarioDiffResponse;
  expect(diffBody.added).toHaveLength(1);
  expect(diffBody.removed).toHaveLength(0);
  expect(diffBody.modified).toHaveLength(0);

  const diffDrawer = page.getByRole("dialog", { name: "Scenario Diff" });
  await expect(diffDrawer).toBeVisible();
  const addedSection = diffDrawer.getByRole("region", { name: "Added objects" });
  await expect(addedSection.getByRole("heading", { name: "Added (1)" })).toBeVisible();
  await expect(addedSection).toContainText("Object 1");
  await expect(
    diffDrawer.getByRole("region", { name: "Removed objects" }).getByRole("heading", {
      name: "Removed (0)",
    }),
  ).toBeVisible();

  // Discard draft and confirm return to clean base scenario with 0 objects.
  const discardPath = `/api/projects/${projectId}/scenarios/${draft.id}/discard`;
  const scenariosPath = `/api/projects/${projectId}/scenarios`;
  const discardPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === discardPath,
  );
  const reloadScenariosPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === scenariosPath,
  );
  await diffDrawer.getByRole("button", { name: "Discard Draft" }).click();

  const discardRes = await discardPromise;
  expect(discardRes.status()).toBe(200);
  const discardBody = (await discardRes.json()) as DiscardScenarioResponse;
  expect(discardBody.discardedScenarioId).toBe(draft.id);
  expect(discardBody.status).toBe("archived");
  expect(discardBody.activeScenarioId).toBe(baseScenarioId);

  const reloadedScenariosRes = await reloadScenariosPromise;
  expect(reloadedScenariosRes.status()).toBe(200);

  await expect(diffDrawer).toHaveCount(0);
  await expect(page.getByTestId("scenario-status-badge")).toHaveText("Base");
  const scenarioSelect = page.getByRole("combobox", { name: "Active scenario" });
  await expect(scenarioSelect).toHaveValue(baseScenarioId);
  await expect(
    scenarioSelect.locator(`optgroup[label="Archived"] option[value="${draft.id}"]`),
  ).toContainText("Draft Discard Test (Archived)");
  await expect(objectsSection.getByRole("heading", { name: "Objects (0)" })).toBeVisible();
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(0);
  await expect(planSvg.getByTestId("ghost-layer-proposed")).toHaveCount(0);
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);

  const persistedBaseRes = await page.request.get(
    `/api/projects/${projectId}/scenarios/${baseScenarioId}`,
  );
  expect(persistedBaseRes.status()).toBe(200);
  const persistedBase = (await persistedBaseRes.json()) as ScenarioResponse;
  expect(persistedBase.snapshot?.walls ?? []).toHaveLength(4);
  expect(persistedBase.snapshot?.objects ?? []).toHaveLength(0);

  assertCleanDiagnostics(diagnostics);
});

test("Phase 3 E2E #4: create draft, undo/redo object, inspect diff, approve draft, and verify read-only persistence after reload", async ({
  page,
}) => {
  const diagnostics = attachDiagnostics(page);
  await page.goto("/");

  const { projectId, baseScenarioId } = await createIsolatedProject(
    page,
    "Phase 3 E2E Approve Project",
  );
  await addFourWallRoom(page);

  const draft = await createDraftScenario(page, projectId, "Draft Approve Test");

  const planSvg = page.getByRole("group", { name: "2D floor plan editor" });
  const wallsSection = page.getByRole("region", { name: "Walls" });
  const objectsSection = page.getByRole("region", { name: "Objects" });
  const addObjectBtn = page.getByRole("button", { name: "Add Object" });
  const undoBtn = page.getByRole("button", { name: "Undo", exact: true });
  const redoBtn = page.getByRole("button", { name: "Redo", exact: true });

  // Add object in draft.
  const addOpPromise = waitForDraftObjectCount(page, projectId, draft.id, 1);
  await addObjectBtn.click();
  expect((await addOpPromise).status()).toBe(200);
  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await expect(planSvg.getByTestId("ghost-layer-proposed")).toBeVisible();

  // Undo removes the object.
  const undoOpPromise = waitForDraftObjectCount(page, projectId, draft.id, 0);
  await undoBtn.click();
  expect((await undoOpPromise).status()).toBe(200);
  await expect(objectsSection.getByRole("heading", { name: "Objects (0)" })).toBeVisible();
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(0);
  await expect(planSvg.getByTestId("ghost-layer-proposed")).toHaveCount(0);
  await expect(redoBtn).toBeEnabled();

  // Redo restores the object.
  const redoOpPromise = waitForDraftObjectCount(page, projectId, draft.id, 1);
  await redoBtn.click();
  expect((await redoOpPromise).status()).toBe(200);
  await expect(page.locator(".ht-save-badge")).toHaveText("Saved");
  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await expect(planSvg.getByTestId("ghost-layer-proposed")).toBeVisible();

  // Open Compare / Diff drawer and verify 1 added object.
  const diffPath = `/api/projects/${projectId}/scenarios/${draft.id}/diff`;
  const diffPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === diffPath,
  );
  await page.getByRole("button", { name: "Compare / Diff" }).click();

  const diffRes = await diffPromise;
  expect(diffRes.status()).toBe(200);
  const diffBody = (await diffRes.json()) as ScenarioDiffResponse;
  expect(diffBody.added).toHaveLength(1);

  const diffDrawer = page.getByRole("dialog", { name: "Scenario Diff" });
  await expect(diffDrawer).toBeVisible();
  await expect(
    diffDrawer.getByRole("region", { name: "Added objects" }).getByRole("heading", {
      name: "Added (1)",
    }),
  ).toBeVisible();

  // Approve draft and verify read-only Approved state.
  const approvePath = `/api/projects/${projectId}/scenarios/${draft.id}/approve`;
  const scenariosPath = `/api/projects/${projectId}/scenarios`;
  const approvePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === approvePath,
  );
  const reloadScenariosPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === scenariosPath,
  );
  await diffDrawer.getByRole("button", { name: "Approve Draft" }).click();

  const approveRes = await approvePromise;
  expect(approveRes.status()).toBe(200);
  const approveBody = (await approveRes.json()) as ApprovalResponse;
  expect(approveBody.approvedScenarioId).toBe(draft.id);
  expect(approveBody.archivedScenarioId).toBe(baseScenarioId);
  expect(approveBody.status).toBe("approved");

  expect((await reloadScenariosPromise).status()).toBe(200);

  await expect(diffDrawer).toHaveCount(0);
  await expect(page.getByTestId("scenario-status-badge")).toHaveText("Approved");
  await expect(page.getByTestId("scenario-readonly-notice")).toContainText(
    "Approved baseline (Read-only)",
  );
  await expect(addObjectBtn).toBeDisabled();
  await expect(page.getByRole("button", { name: "Add 4-Wall Room" })).toBeDisabled();
  await expect(wallsSection.getByRole("heading", { name: "Walls (4)" })).toBeVisible();
  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(planSvg.getByTestId("ghost-layer-proposed")).toHaveCount(0);

  // Reload browser and confirm approved scenario persists from SQLite with base archived.
  await page.reload();
  await expect(page.getByText("API Online")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Loading workspace..." })).toHaveCount(0);

  const projectSelect = page.getByRole("combobox", { name: "Active project" });
  await expect(projectSelect).toBeVisible();
  if ((await projectSelect.inputValue()) !== projectId) {
    await projectSelect.selectOption(projectId);
  }
  await expect(projectSelect).toHaveValue(projectId);

  await expect(page.getByTestId("scenario-status-badge")).toHaveText("Approved");
  await expect(page.getByTestId("scenario-readonly-notice")).toContainText(
    "Approved baseline (Read-only)",
  );
  await expect(addObjectBtn).toBeDisabled();

  const scenarioSelect = page.getByRole("combobox", { name: "Active scenario" });
  await expect(scenarioSelect).toHaveValue(draft.id);
  await expect(
    scenarioSelect.locator(`optgroup[label="Base / Approved"] option[value="${draft.id}"]`),
  ).toContainText("Draft Approve Test (Approved)");
  await expect(
    scenarioSelect.locator(`optgroup[label="Archived"] option[value="${baseScenarioId}"]`),
  ).toContainText("(Archived)");

  await expect(wallsSection.getByRole("heading", { name: "Walls (4)" })).toBeVisible();
  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await assert3DCanvasHealthy(page);

  assertCleanDiagnostics(diagnostics);
});
