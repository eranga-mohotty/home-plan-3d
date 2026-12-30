import { expect, type Page, test } from "@playwright/test";

interface ProjectCreateResponse {
  id: string;
  name: string;
  activeScenarioId: string;
}

interface SceneObjectDto {
  id?: string;
  name?: string;
  category?: string;
  geometryType?: string;
  status?: string;
}

interface ScenarioSnapshotDto {
  rooms?: unknown[];
  walls?: unknown[];
  objects?: SceneObjectDto[];
}

interface ScenarioResponse {
  id: string;
  name: string;
  status: "base" | "draft" | "approved" | "archived";
  baseScenarioId: string | null;
  snapshot?: ScenarioSnapshotDto;
}

interface ToolCallLogEntryDto {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result: {
    ok: boolean;
    toolName: string;
    data?: unknown;
    warnings: string[];
    errors: Array<{ code: string; message: string; field?: string }>;
  };
}

interface AssistantChatResponseDto {
  reply: string;
  toolCallLog: ToolCallLogEntryDto[];
  createdDraftScenarioId: string | null;
  assumptions: string[];
  turnsUsed: number;
  providerName: string;
  isRemote: boolean;
}

interface ErrorResponseDto {
  error: {
    code: string;
    message: string;
  };
}

interface ScenarioDiffResponse {
  added: SceneObjectDto[];
  removed: SceneObjectDto[];
  modified: unknown[];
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
const EXPECTED_TOOL_NAMES = [
  "get_project_summary",
  "create_scenario_draft",
  "apply_scenario_operations",
  "validate_scenario",
] as const;

interface Diagnostics {
  pageErrors: string[];
  consoleErrors: string[];
  consoleWarnings: string[];
  expectedPrivacyErrors: string[];
  allowedPrivacyChatPath: string | null;
}

function attachDiagnostics(page: Page): Diagnostics {
  const diagnostics: Diagnostics = {
    pageErrors: [],
    consoleErrors: [],
    consoleWarnings: [],
    expectedPrivacyErrors: [],
    allowedPrivacyChatPath: null,
  };

  page.on("pageerror", (error) => {
    diagnostics.pageErrors.push(error.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      const url = msg.location().url;
      const isExpectedPrivacy403 =
        diagnostics.allowedPrivacyChatPath !== null &&
        diagnostics.expectedPrivacyErrors.length === 0 &&
        text.includes("403") &&
        url.includes(diagnostics.allowedPrivacyChatPath);
      if (isExpectedPrivacy403) {
        diagnostics.expectedPrivacyErrors.push(`${text} (${url})`);
        return;
      }
      diagnostics.consoleErrors.push(url ? `${text} (${url})` : text);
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
    (res) =>
      res.request().method() === "POST" &&
      PROJECTS_CREATE_RE.test(new URL(res.url()).pathname),
  );
  const scenariosPromise = page.waitForResponse(
    (res) =>
      res.request().method() === "GET" &&
      SCENARIOS_LIST_RE.test(new URL(res.url()).pathname),
  );

  const isEmptyState = await page.getByRole("heading", { name: "Welcome to HomeTwin" }).isVisible();
  if (isEmptyState) {
    await page.getByRole("textbox", { name: "New project name" }).fill(projectName);
    await page.getByRole("button", { name: "Create Project" }).click();
  } else {
    await page.getByRole("button", { name: /new project/i }).click();
  }

  const createRes = await createPromise;
  expect(createRes.status()).toBe(201);
  const project = (await createRes.json()) as ProjectCreateResponse;
  expect((await scenariosPromise).status()).toBe(200);

  if (!isEmptyState) {
    const renamePromise = page.waitForResponse(
      (res) =>
        res.request().method() === "PATCH" &&
        PROJECT_PATCH_RE.test(new URL(res.url()).pathname) &&
        new URL(res.url()).pathname.endsWith(`/${project.id}`),
    );
    await page.getByLabel("Project name", { exact: true }).fill(projectName);
    expect((await renamePromise).status()).toBe(200);
    await expect(page.locator(".ht-save-badge")).toHaveText("Saved");
  }

  await expect(
    page.getByRole("region", { name: "Walls" }).getByRole("heading", { name: "Walls (0)" }),
  ).toBeVisible();
  return { projectId: project.id, baseScenarioId: project.activeScenarioId };
}

async function addAndSaveFourWallRoom(
  page: Page,
  projectId: string,
  baseScenarioId: string,
): Promise<void> {
  const scenarioPath = `/api/projects/${projectId}/scenarios/${baseScenarioId}`;
  const savePromise = page.waitForResponse(async (res) => {
    if (
      res.request().method() !== "PATCH" ||
      new URL(res.url()).pathname !== scenarioPath ||
      res.status() !== 200
    ) {
      return false;
    }
    const body = (await res.json()) as ScenarioResponse;
    return (body.snapshot?.walls?.length ?? 0) === 4;
  });

  await page.getByRole("button", { name: "Add 4-Wall Room" }).click();
  expect((await savePromise).status()).toBe(200);
  await expect(page.locator(".ht-save-badge")).toHaveText("Saved");
  await expect(
    page.getByRole("region", { name: "Walls" }).getByRole("heading", { name: "Walls (4)" }),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "2D floor plan editor" }).locator("[data-wall-id]")).toHaveCount(4);
}

test("Phase 4 E2E #5: AI renovation prompt creates draft with audit log and overlay, approves, and persists across reload", async ({
  page,
}) => {
  const diagnostics = attachDiagnostics(page);
  await page.goto("/");

  const { projectId, baseScenarioId } = await createIsolatedProject(page, "Phase 4 E2E AI Project");
  await addAndSaveFourWallRoom(page, projectId, baseScenarioId);

  const chatPath = `/api/projects/${projectId}/assistant/chat`;
  const assistantToggle = page.getByRole("button", { name: "Assistant", exact: true });
  await assistantToggle.click();
  await expect(assistantToggle).toHaveAttribute("aria-pressed", "true");

  const assistant = page.getByRole("complementary", { name: "AI Assistant" });
  await expect(assistant).toBeVisible();
  const providerSelect = assistant.getByLabel("Provider");
  const allowRemoteCheckbox = assistant.getByLabel("Allow Remote AI");
  const promptInput = assistant.getByLabel("Assistant prompt");

  await expect(providerSelect).toHaveValue("fake");
  await expect(providerSelect.locator("option:checked")).toHaveText("Local Demo (Fake)");
  await expect(allowRemoteCheckbox).not.toBeChecked();

  // Verify live privacy gate blocks remote providers when opt-in is unchecked.
  await providerSelect.selectOption("gemini");
  await expect(providerSelect.locator("option:checked")).toHaveText("Gemini (Remote)");
  await expect(allowRemoteCheckbox).not.toBeChecked();
  await expect(assistant).toContainText("ERR_PRIVACY_BLOCKED");

  const promptText = "Add a shaded pergola over the patio";
  await promptInput.fill(promptText);
  diagnostics.allowedPrivacyChatPath = chatPath;
  const privacyBlockPromise = page.waitForResponse(
    (res) => res.request().method() === "POST" && new URL(res.url()).pathname === chatPath,
  );
  await assistant.getByRole("button", { name: "Send" }).click();

  const privacyRes = await privacyBlockPromise;
  expect(privacyRes.status()).toBe(403);
  const privacyBody = (await privacyRes.json()) as ErrorResponseDto;
  expect(privacyBody.error.code).toBe("ERR_PRIVACY_BLOCKED");

  const privacyAlert = assistant.getByRole("alert");
  await expect(privacyAlert).toBeVisible();
  await expect(privacyAlert).toContainText("ERR_PRIVACY_BLOCKED");
  await expect(promptInput).toHaveValue(promptText);
  diagnostics.allowedPrivacyChatPath = null;

  // Switch back to Local Demo (Fake) and run the renovation prompt.
  await providerSelect.selectOption("fake");
  await expect(allowRemoteCheckbox).not.toBeChecked();
  const chatPromise = page.waitForResponse(
    (res) => res.request().method() === "POST" && new URL(res.url()).pathname === chatPath,
  );
  await assistant.getByRole("button", { name: "Send" }).click();

  const chatRes = await chatPromise;
  expect(chatRes.status()).toBe(200);
  const chatBody = (await chatRes.json()) as AssistantChatResponseDto;
  expect(chatBody.isRemote).toBe(false);
  expect(chatBody.createdDraftScenarioId).toBeTruthy();
  expect(chatBody.assumptions.length).toBeGreaterThan(0);
  expect(chatBody.toolCallLog.map((entry) => entry.toolName)).toEqual([...EXPECTED_TOOL_NAMES]);
  const draftId = chatBody.createdDraftScenarioId as string;

  await expect(assistant.getByRole("alert")).toHaveCount(0);
  const assumptionsSection = assistant.getByRole("region", { name: "Assumptions" });
  await expect(assumptionsSection).toBeVisible();
  expect(await assumptionsSection.locator(".ht-asst-assumption-chip").count()).toBeGreaterThan(0);

  const auditSection = assistant.getByRole("region", { name: "Tool-call audit log" });
  await expect(auditSection).toBeVisible();
  const toolCards = auditSection.locator("details.ht-asst-tool-card");
  await expect(toolCards).toHaveCount(EXPECTED_TOOL_NAMES.length);
  for (const toolName of EXPECTED_TOOL_NAMES) {
    await expect(auditSection.locator("summary", { hasText: toolName })).toBeVisible();
  }

  // Expand apply_scenario_operations audit card and validate Inputs/Outputs JSON.
  const applySummary = auditSection.locator("summary", { hasText: "apply_scenario_operations" });
  const applyCard = applySummary.locator("xpath=ancestor::details[1]");
  await expect(applyCard).not.toHaveAttribute("open");
  await applySummary.click();
  await expect(applyCard).toHaveAttribute("open", "");
  await expect(applyCard).toContainText("Inputs");
  await expect(applyCard).toContainText("Outputs");
  const jsonBlocks = applyCard.locator("pre.ht-asst-json code");
  await expect(jsonBlocks).toHaveCount(2);
  const parsedInputs = JSON.parse((await jsonBlocks.nth(0).textContent()) ?? "null") as Record<string, unknown>;
  const parsedOutputs = JSON.parse((await jsonBlocks.nth(1).textContent()) ?? "null") as Record<string, unknown>;
  expect(JSON.stringify(parsedInputs)).toContain("pergola_frame");
  expect(parsedOutputs).toBeTruthy();

  // Inspect Scenario Diff -> draft selected, 1 added pergola object, ghost overlay, healthy 3D canvas.
  const scenariosPath = `/api/projects/${projectId}/scenarios`;
  const diffPath = `/api/projects/${projectId}/scenarios/${draftId}/diff`;
  const listScenariosPromise = page.waitForResponse(
    (res) => res.request().method() === "GET" && new URL(res.url()).pathname === scenariosPath,
  );
  const diffPromise = page.waitForResponse(
    (res) => res.request().method() === "GET" && new URL(res.url()).pathname === diffPath,
  );
  await assistant.getByRole("button", { name: "Inspect Scenario Diff" }).click();

  expect((await listScenariosPromise).status()).toBe(200);
  const diffRes = await diffPromise;
  expect(diffRes.status()).toBe(200);
  const diffBody = (await diffRes.json()) as ScenarioDiffResponse;
  expect(diffBody.added).toHaveLength(1);
  expect(diffBody.added[0]?.geometryType).toBe("pergola_frame");
  expect(diffBody.added[0]?.category).toBe("pergola");
  expect(diffBody.removed).toHaveLength(0);

  await expect(assistant).toHaveCount(0);
  const diffDrawer = page.getByRole("dialog", { name: "Scenario Diff" });
  await expect(diffDrawer).toBeVisible();
  await expect(page.getByTestId("scenario-status-badge")).toHaveText("Draft");
  await expect(page.getByRole("combobox", { name: "Active scenario" })).toHaveValue(draftId);
  const addedSection = diffDrawer.getByRole("region", { name: "Added objects" });
  await expect(addedSection.getByRole("heading", { name: "Added (1)" })).toBeVisible();
  await expect(addedSection).toContainText("Proposed Patio Pergola");
  await expect(addedSection).toContainText("pergola");

  const planSvg = page.getByRole("group", { name: "2D floor plan editor" });
  await expect(planSvg.getByTestId("ghost-layer-proposed")).toBeVisible();
  await expect(planSvg.getByTestId("ghost-layer-proposed").locator("rect")).toHaveCount(1);
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
  await assert3DCanvasHealthy(page);

  // Approve draft and verify read-only Approved state persists in SQLite after reload.
  const approvePath = `/api/projects/${projectId}/scenarios/${draftId}/approve`;
  const approvePromise = page.waitForResponse(
    (res) => res.request().method() === "POST" && new URL(res.url()).pathname === approvePath,
  );
  const reloadScenariosPromise = page.waitForResponse(
    (res) => res.request().method() === "GET" && new URL(res.url()).pathname === scenariosPath,
  );
  await diffDrawer.getByRole("button", { name: "Approve Draft" }).click();

  const approveRes = await approvePromise;
  expect(approveRes.status()).toBe(200);
  const approveBody = (await approveRes.json()) as ApprovalResponse;
  expect(approveBody.approvedScenarioId).toBe(draftId);
  expect(approveBody.archivedScenarioId).toBe(baseScenarioId);
  expect(approveBody.status).toBe("approved");
  expect((await reloadScenariosPromise).status()).toBe(200);

  await expect(diffDrawer).toHaveCount(0);
  await expect(page.getByTestId("scenario-status-badge")).toHaveText("Approved");
  await expect(page.getByTestId("scenario-readonly-notice")).toContainText("Approved baseline (Read-only)");
  await expect(planSvg.getByTestId("ghost-layer-proposed")).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("API Online")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Loading workspace..." })).toHaveCount(0);

  const projectSelect = page.getByRole("combobox", { name: "Active project" });
  if ((await projectSelect.inputValue()) !== projectId) {
    await projectSelect.selectOption(projectId);
  }
  await expect(projectSelect).toHaveValue(projectId);

  const scenarioSelect = page.getByRole("combobox", { name: "Active scenario" });
  await expect(page.getByTestId("scenario-status-badge")).toHaveText("Approved");
  await expect(scenarioSelect).toHaveValue(draftId);
  await expect(
    scenarioSelect.locator(`optgroup[label="Base / Approved"] option[value="${draftId}"]`),
  ).toContainText("(Approved)");
  await expect(
    scenarioSelect.locator(`optgroup[label="Archived"] option[value="${baseScenarioId}"]`),
  ).toContainText("(Archived)");

  const wallsSection = page.getByRole("region", { name: "Walls" });
  const objectsSection = page.getByRole("region", { name: "Objects" });
  await expect(wallsSection.getByRole("heading", { name: "Walls (4)" })).toBeVisible();
  await expect(objectsSection.getByRole("heading", { name: "Objects (1)" })).toBeVisible();
  await expect(objectsSection).toContainText("Proposed Patio Pergola");
  await expect(planSvg.locator("[data-wall-id]")).toHaveCount(4);
  await expect(planSvg.locator("[data-object-id]")).toHaveCount(1);
  await assert3DCanvasHealthy(page);

  const persistedRes = await page.request.get(`/api/projects/${projectId}/scenarios/${draftId}`);
  expect(persistedRes.status()).toBe(200);
  const persisted = (await persistedRes.json()) as ScenarioResponse;
  expect(persisted.status).toBe("approved");
  expect(persisted.snapshot?.walls ?? []).toHaveLength(4);
  expect(persisted.snapshot?.objects ?? []).toHaveLength(1);
  expect(persisted.snapshot?.objects?.[0]?.geometryType).toBe("pergola_frame");
  expect(persisted.snapshot?.objects?.[0]?.name).toBe("Proposed Patio Pergola");

  assertCleanDiagnostics(diagnostics);
});
