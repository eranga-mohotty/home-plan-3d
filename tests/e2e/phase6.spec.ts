import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

interface ProjectCreateResponse {
  id: string;
  name: string;
  activeScenarioId: string;
}

interface ScenarioResponse {
  id: string;
  snapshot?: {
    walls?: unknown[];
    rooms?: unknown[];
  };
}

interface Diagnostics {
  pageErrors: string[];
  consoleErrors: string[];
  consoleWarnings: string[];
}

const PROJECTS_CREATE_RE = /\/api\/projects$/;
const PROJECT_PATCH_RE = /\/api\/projects\/[^/]+$/;
const SCENARIOS_LIST_RE = /\/api\/projects\/[^/]+\/scenarios$/;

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
    return (body.snapshot?.walls?.length ?? 0) === 4 && (body.snapshot?.rooms?.length ?? 0) === 1;
  });

  await page.getByRole("button", { name: "Add 4-Wall Room" }).click();
  expect((await savePromise).status()).toBe(200);
  await expect(page.locator(".ht-save-badge")).toHaveText("Saved");
  await expect(
    page.getByRole("region", { name: "Walls" }).getByRole("heading", { name: "Walls (4)" }),
  ).toBeVisible();
}

async function assertMultiStockDiagrams(materialsPanel: ReturnType<Page["getByRole"]>): Promise<void> {
  const summary = materialsPanel.getByTestId("cut-list-summary");
  await expect(summary).toContainText("Boards");
  await expect(summary).toContainText("2");
  await expect(summary).toContainText("6.00 m");
  await expect(summary).toContainText("10.0%");

  await expect(materialsPanel.locator('svg[role="img"]')).toHaveCount(2);
  await expect(materialsPanel.locator('[data-segment-kind="cut"]')).toHaveCount(3);

  const board0 = materialsPanel.getByTestId("board-diagram-0");
  await expect(board0).toContainText("Board #1 — 3.60 m");
  await expect(board0.locator('svg[role="img"]')).toHaveAttribute("data-stock-length", "3.6");
  await expect(board0.locator('svg[role="img"]')).toHaveAttribute("data-board-index", "0");
  await expect(board0.locator('[data-segment-kind="cut"]')).toHaveCount(1);
  await expect(board0.locator('[data-segment-kind="left_trim"]')).toHaveCount(1);
  await expect(board0.locator('[data-segment-kind="right_trim"]')).toHaveCount(1);
  await expect(board0.locator('[data-segment-kind="offcut"]')).toHaveCount(1);
  await expect(board0).toContainText("Ledger: 3.200 m @ 0.010 m");

  const board1 = materialsPanel.getByTestId("board-diagram-1");
  await expect(board1).toContainText("Board #2 — 2.40 m");
  await expect(board1.locator('svg[role="img"]')).toHaveAttribute("data-stock-length", "2.4");
  await expect(board1.locator('svg[role="img"]')).toHaveAttribute("data-board-index", "1");
  await expect(board1.locator('[data-segment-kind="cut"]')).toHaveCount(2);
  await expect(board1.locator('[data-segment-kind="kerf"]')).toHaveCount(1);
  await expect(board1.locator('[data-segment-kind="left_trim"]')).toHaveCount(1);
  await expect(board1.locator('[data-segment-kind="right_trim"]')).toHaveCount(1);
  await expect(board1.locator('[data-segment-kind="offcut"]')).toHaveCount(1);
  await expect(board1).toContainText("Joist: 1.100 m @ 0.010 m");
  await expect(board1).toContainText("Joist: 1.100 m @ 1.113 m");
}

test("Phase 6 E2E #6: generates deck cut list with SVG diagrams, applies user-entered pricing, and exports CSV", async ({
  page,
}) => {
  const diagnostics = attachDiagnostics(page);
  await page.goto("/");

  const { projectId, baseScenarioId } = await createIsolatedProject(
    page,
    "Phase 6 E2E Materials Project",
  );
  await addAndSaveFourWallRoom(page, projectId, baseScenarioId);

  const materialsToggle = page.getByRole("button", { name: "Materials", exact: true });
  await materialsToggle.click();
  await expect(materialsToggle).toHaveAttribute("aria-pressed", "true");

  const materialsPanel = page.getByRole("region", { name: "Materials and Cut List" });
  await expect(materialsPanel).toBeVisible();
  await expect(materialsPanel.getByTestId("price-estimate-disclaimer")).toContainText(
    "User-entered estimate — not a live supplier quote",
  );

  // Quantities tab: verify 4x3m room (2.7m ceiling) metrics and zero fabricated prices.
  await expect(materialsPanel.getByRole("tab", { name: "Quantities" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const paintCard = materialsPanel.getByTestId("quantity-wall-paint");
  const floorCard = materialsPanel.getByTestId("quantity-floor-area");
  const perimeterCard = materialsPanel.getByTestId("quantity-perimeter");

  await expect(paintCard).toContainText("Wall Paint (net area)");
  await expect(paintCard).toContainText("37.80 m² · 7.56 L");
  await expect(paintCard.getByLabel("Unit price / L")).toHaveValue("");
  await expect(materialsPanel.getByTestId("cost-paint")).toHaveText("Enter unit price");

  await expect(floorCard).toContainText("Floor Area");
  await expect(floorCard).toContainText("12.00 m²");
  await expect(floorCard.getByLabel("Unit price / m²")).toHaveValue("");
  await expect(materialsPanel.getByTestId("cost-flooring")).toHaveText("Enter unit price");

  await expect(perimeterCard).toContainText("Perimeter Trim");
  await expect(perimeterCard).toContainText("14.00 m");
  await expect(perimeterCard.getByLabel("Unit price / m")).toHaveValue("");
  await expect(materialsPanel.getByTestId("cost-perimeter")).toHaveText("Enter unit price");

  const totalCostBox = materialsPanel.getByTestId("materials-total-cost");
  await expect(totalCostBox).toContainText("Enter unit price");

  // Board Cut List tab: TEST_FIXTURES_SPEC §6 Case 4 (stock [2.4, 3.6, 4.8], kerf 0.003, trim 0.01).
  const cutListTab = materialsPanel.getByRole("tab", { name: "Board Cut List" });
  await cutListTab.click();
  await expect(cutListTab).toHaveAttribute("aria-selected", "true");

  await materialsPanel.getByLabel("Stock lengths (m, comma-separated)").fill("2.4, 3.6, 4.8");
  await materialsPanel.getByLabel("Kerf (m)").fill("0.003");
  await materialsPanel.getByLabel("End trim / side (m)").fill("0.01");

  const cutRows = materialsPanel.locator(".ht-mat-cut-row");
  await cutRows.nth(0).getByLabel("Label 1").fill("Ledger");
  await cutRows.nth(0).getByLabel("Length (m)").fill("3.2");
  await cutRows.nth(0).getByLabel("Qty").fill("1");

  await materialsPanel.getByRole("button", { name: "Add Cut Row" }).click();
  await cutRows.nth(1).getByLabel("Label 2").fill("Joist");
  await cutRows.nth(1).getByLabel("Length (m)").fill("1.1");
  await cutRows.nth(1).getByLabel("Qty").fill("2");

  await assertMultiStockDiagrams(materialsPanel);

  // Oversized cut shows explicit ERR_CUT_EXCEEDS_STOCK; removing it restores the valid plan.
  await materialsPanel.getByRole("button", { name: "Add Cut Row" }).click();
  await cutRows.nth(2).getByLabel("Label 3").fill("Too Long");
  await cutRows.nth(2).getByLabel("Length (m)").fill("5.0");
  await cutRows.nth(2).getByLabel("Qty").fill("1");

  await expect(materialsPanel.getByTestId("cut-list-error")).toContainText("ERR_CUT_EXCEEDS_STOCK");
  await expect(materialsPanel.locator('svg[role="img"]')).toHaveCount(0);

  await materialsPanel.getByRole("button", { name: "Remove cut row 3" }).click();
  await expect(materialsPanel.getByTestId("cut-list-error")).toHaveCount(0);
  await assertMultiStockDiagrams(materialsPanel);

  // Blank board price stays unpriced; entering a user unit price updates board & partial total.
  const boardPriceInput = materialsPanel.getByLabel("Unit price / board");
  await expect(boardPriceInput).toHaveValue("");
  await expect(materialsPanel.getByTestId("cost-boards")).toHaveText("Enter unit price");
  await expect(totalCostBox).toContainText("Enter unit price");

  await boardPriceInput.fill("24.50");
  await expect(materialsPanel.getByTestId("cost-boards")).toHaveText("49.00");
  await expect(totalCostBox).toContainText("Estimated Total (partial)");
  await expect(totalCostBox).toContainText("49.00");

  // Export CSV and verify header, priced summary, and board cut rows.
  const downloadPromise = page.waitForEvent("download");
  await materialsPanel.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("phase-6-e2e-materials-project-materials.csv");

  const downloadPath = await download.path();
  expect(downloadPath).not.toBeNull();
  if (!downloadPath) throw new Error("Expected downloaded CSV path to exist");

  const csvContent = await readFile(downloadPath, "utf8");
  const lines = csvContent.trim().split("\n");
  expect(lines[0]).toBe("Section,Item,Quantity,Unit,UnitPrice,EstimatedCost,Details,Notes");
  expect(csvContent).toContain("Summary,Stock boards,2,board,24.5,49,");
  expect(csvContent).toContain("CutListSummary,Total stock,6,m,");
  expect(csvContent).toContain("CutListBoard,Board #1 (3.60 m): Ledger,3.2,m,,,offset=0.0100 m,offcut=0.3800 m");
  expect(csvContent).toContain("CutListBoard,Board #2 (2.40 m): Joist,1.1,m,,,offset=0.0100 m,offcut=0.1770 m");
  expect(csvContent).toContain("CutListBoard,Board #2 (2.40 m): Joist,1.1,m,,,offset=1.1130 m,offcut=0.1770 m");

  const board1Matches = csvContent.match(/Board #1 \(3\.60 m\): Ledger/g) ?? [];
  const board2Matches = csvContent.match(/Board #2 \(2\.40 m\): Joist/g) ?? [];
  expect(board1Matches).toHaveLength(1);
  expect(board2Matches).toHaveLength(2);

  assertCleanDiagnostics(diagnostics);
});
