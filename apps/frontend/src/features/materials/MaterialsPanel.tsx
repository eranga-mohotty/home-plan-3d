import type { RoomArea, UnitSystem, Wall } from "@hometwin/shared-schemas";
import { useId, useMemo, useRef, useState } from "react";
import { BoardCutDiagram } from "./BoardCutDiagram";
import {
  buildMaterialsReportData,
  buildPricingSummary,
  computeCutListPlan,
  computeMaterialsQuantities,
  createDefaultCutListDraft,
  createEmptyCutRow,
  DEFAULT_QUANTITY_OPTIONS,
  EMPTY_UNIT_PRICES,
  formatArea,
  formatCost,
  formatLength,
  PRICE_ESTIMATE_NOTE,
  sanitizeFilenamePart,
  serializeMaterialsCsv,
  serializeMaterialsMarkdown,
  serializeMaterialsPrintableHtml,
  triggerFileDownload,
  type CutListDraft,
  type CutRowDraft,
  type MaterialUnitPricesDraft,
  type PricedLineItem,
  type QuantitiesComputation,
  type QuantityOptionsDraft,
} from "./materialsViewModel";
import "./Materials.css";

export type MaterialsTab = "quantities" | "cut-list";

export interface MaterialsPanelProps {
  projectName?: string;
  walls: readonly Wall[];
  rooms: readonly RoomArea[];
  displayUnitSystem?: UnitSystem;
  initialTab?: MaterialsTab;
  initialCutList?: Partial<CutListDraft>;
  initialUnitPrices?: Partial<MaterialUnitPricesDraft>;
  onExport?: (format: "csv" | "markdown" | "html", filename: string, content: string) => void;
  className?: string;
}

interface QuantityCardsProps {
  quantities: QuantitiesComputation;
  displayUnitSystem: UnitSystem;
  prices: MaterialUnitPricesDraft;
  linesById: Map<PricedLineItem["id"], PricedLineItem>;
  idPrefix: string;
  onPriceChange: (field: keyof MaterialUnitPricesDraft, value: string) => void;
}

function QuantityCards({
  quantities,
  displayUnitSystem,
  prices,
  linesById,
  idPrefix,
  onPriceChange,
}: QuantityCardsProps) {
  const paint = quantities.paint;
  const flooring = quantities.flooring;
  const perimeter = quantities.perimeter;
  if (!paint || !flooring || !perimeter) return null;

  const paintLine = linesById.get("paint");
  const floorLine = linesById.get("flooring");
  const perimLine = linesById.get("perimeter");

  return (
    <div className="ht-mat-card-list">
      <div className="ht-mat-qty-card" data-testid="quantity-wall-paint">
        <div className="ht-mat-qty-top">
          <span className="ht-mat-qty-title">Wall Paint (net area)</span>
          <span className="ht-mat-qty-value">
            {formatArea(paint.netAreaSqM, displayUnitSystem)} · {paint.adjustedLiters.toFixed(2)} L
          </span>
        </div>
        <p className="ht-mat-formula">{paint.formulaBreakdown}</p>
        <div className="ht-mat-price-row">
          <label htmlFor={`${idPrefix}-price-paint`}>Unit price / L</label>
          <input
            id={`${idPrefix}-price-paint`}
            type="text"
            inputMode="decimal"
            className="ht-mat-input"
            placeholder="e.g. 12.50"
            value={prices.paintPerLiter}
            onChange={(e) => onPriceChange("paintPerLiter", e.target.value)}
          />
          <span className="ht-mat-cost-value" data-testid="cost-paint">
            {formatCost(paintLine?.estimatedCost ?? null)}
          </span>
        </div>
      </div>

      <div className="ht-mat-qty-card" data-testid="quantity-floor-area">
        <div className="ht-mat-qty-top">
          <span className="ht-mat-qty-title">Floor Area</span>
          <span className="ht-mat-qty-value">
            {formatArea(flooring.adjustedAreaSqM, displayUnitSystem)}
          </span>
        </div>
        <p className="ht-mat-formula">{flooring.formulaBreakdown}</p>
        <div className="ht-mat-price-row">
          <label htmlFor={`${idPrefix}-price-floor`}>Unit price / m²</label>
          <input
            id={`${idPrefix}-price-floor`}
            type="text"
            inputMode="decimal"
            className="ht-mat-input"
            placeholder="e.g. 38.00"
            value={prices.flooringPerSqM}
            onChange={(e) => onPriceChange("flooringPerSqM", e.target.value)}
          />
          <span className="ht-mat-cost-value" data-testid="cost-flooring">
            {formatCost(floorLine?.estimatedCost ?? null)}
          </span>
        </div>
      </div>

      <div className="ht-mat-qty-card" data-testid="quantity-perimeter">
        <div className="ht-mat-qty-top">
          <span className="ht-mat-qty-title">Perimeter Trim</span>
          <span className="ht-mat-qty-value">
            {formatLength(perimeter.adjustedLengthMeters, displayUnitSystem)}
          </span>
        </div>
        <p className="ht-mat-formula">{perimeter.formulaBreakdown}</p>
        <div className="ht-mat-price-row">
          <label htmlFor={`${idPrefix}-price-perimeter`}>Unit price / m</label>
          <input
            id={`${idPrefix}-price-perimeter`}
            type="text"
            inputMode="decimal"
            className="ht-mat-input"
            placeholder="e.g. 4.25"
            value={prices.perimeterPerMeter}
            onChange={(e) => onPriceChange("perimeterPerMeter", e.target.value)}
          />
          <span className="ht-mat-cost-value" data-testid="cost-perimeter">
            {formatCost(perimLine?.estimatedCost ?? null)}
          </span>
        </div>
      </div>
    </div>
  );
}

export function MaterialsPanel({
  projectName = "HomeTwin Project",
  walls,
  rooms,
  displayUnitSystem = "metric",
  initialTab = "quantities",
  initialCutList,
  initialUnitPrices,
  onExport,
  className,
}: MaterialsPanelProps) {
  const idPrefix = useId();
  const nextCutIdRef = useRef(2);
  const [activeTab, setActiveTab] = useState<MaterialsTab>(initialTab);
  const [qtyDraft, setQtyDraft] = useState<QuantityOptionsDraft>(DEFAULT_QUANTITY_OPTIONS);
  const [cutDraft, setCutDraft] = useState<CutListDraft>(() => ({
    ...createDefaultCutListDraft(),
    ...initialCutList,
    cuts: initialCutList?.cuts ?? createDefaultCutListDraft().cuts,
  }));
  const [prices, setPrices] = useState<MaterialUnitPricesDraft>({
    ...EMPTY_UNIT_PRICES,
    ...initialUnitPrices,
  });

  const quantities = useMemo(
    () => computeMaterialsQuantities(walls, rooms, qtyDraft),
    [walls, rooms, qtyDraft],
  );
  const cutList = useMemo(() => computeCutListPlan(cutDraft), [cutDraft]);
  const pricing = useMemo(
    () => buildPricingSummary(quantities, cutList, prices),
    [quantities, cutList, prices],
  );
  const linesById = useMemo(() => new Map(pricing.lines.map((line) => [line.id, line])), [pricing]);

  const setQtyField = (field: keyof QuantityOptionsDraft, value: string) =>
    setQtyDraft((prev) => ({ ...prev, [field]: value }));
  const setPriceField = (field: keyof MaterialUnitPricesDraft, value: string) =>
    setPrices((prev) => ({ ...prev, [field]: value }));
  const updateCutRow = (id: string, field: keyof Omit<CutRowDraft, "id">, value: string) =>
    setCutDraft((prev) => ({
      ...prev,
      cuts: prev.cuts.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    }));
  const addCutRow = () => {
    const newId = `cut-${nextCutIdRef.current++}`;
    setCutDraft((prev) => ({ ...prev, cuts: [...prev.cuts, createEmptyCutRow(newId)] }));
  };
  const removeCutRow = (id: string) =>
    setCutDraft((prev) => ({ ...prev, cuts: prev.cuts.filter((row) => row.id !== id) }));

  const handleExport = (format: "csv" | "markdown" | "html") => {
    const report = buildMaterialsReportData(
      projectName,
      displayUnitSystem,
      quantities,
      cutList,
      prices,
    );
    const slug = sanitizeFilenamePart(projectName);
    const spec =
      format === "csv"
        ? { ext: "csv", mime: "text/csv;charset=utf-8", content: serializeMaterialsCsv(report) }
        : format === "markdown"
          ? { ext: "md", mime: "text/markdown;charset=utf-8", content: serializeMaterialsMarkdown(report) }
          : { ext: "html", mime: "text/html;charset=utf-8", content: serializeMaterialsPrintableHtml(report) };
    const filename = `${slug}-materials.${spec.ext}`;
    triggerFileDownload(spec.content, filename, spec.mime);
    onExport?.(format, filename, spec.content);
  };

  const boardsLine = linesById.get("boards");
  const allAssumptions = useMemo(
    () =>
      cutList.result
        ? [...quantities.assumptions, "1D cut list uses Best-Fit Decreasing (BFD_heuristic); verify blade kerf and timber defects before cutting."]
        : quantities.assumptions,
    [quantities.assumptions, cutList.result],
  );

  return (
    <section className={`ht-mat-panel${className ? ` ${className}` : ""}`} aria-label="Materials and Cut List">
      <header className="ht-mat-header">
        <div>
          <h3>Materials &amp; Cut List</h3>
          <p className="ht-mat-subtitle">
            {walls.length} wall{walls.length === 1 ? "" : "s"} · {rooms.length} room{rooms.length === 1 ? "" : "s"}
          </p>
        </div>
      </header>

      <p className="ht-mat-disclaimer" data-testid="price-estimate-disclaimer">
        {PRICE_ESTIMATE_NOTE}. Blank prices are excluded from totals.
      </p>

      <div className="ht-mat-tabs" role="tablist" aria-label="Materials view">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "quantities"}
          className={`ht-mat-tab${activeTab === "quantities" ? " ht-mat-tab-active" : ""}`}
          onClick={() => setActiveTab("quantities")}
        >
          Quantities
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "cut-list"}
          className={`ht-mat-tab${activeTab === "cut-list" ? " ht-mat-tab-active" : ""}`}
          onClick={() => setActiveTab("cut-list")}
        >
          Board Cut List
        </button>
      </div>

      {activeTab === "quantities" && (
        <div role="tabpanel" aria-label="Quantities" className="ht-mat-section">
          <div className="ht-mat-grid-3">
            <div className="ht-mat-field">
              <label htmlFor={`${idPrefix}-waste`}>Waste (%)</label>
              <input id={`${idPrefix}-waste`} type="text" inputMode="decimal" className="ht-mat-input" value={qtyDraft.wastePercent} onChange={(e) => setQtyField("wastePercent", e.target.value)} />
            </div>
            <div className="ht-mat-field">
              <label htmlFor={`${idPrefix}-coats`}>Coats</label>
              <input id={`${idPrefix}-coats`} type="text" inputMode="numeric" className="ht-mat-input" value={qtyDraft.coats} onChange={(e) => setQtyField("coats", e.target.value)} />
            </div>
            <div className="ht-mat-field">
              <label htmlFor={`${idPrefix}-coverage`}>Coverage (m²/L)</label>
              <input id={`${idPrefix}-coverage`} type="text" inputMode="decimal" className="ht-mat-input" value={qtyDraft.coverageSqMPerLiter} onChange={(e) => setQtyField("coverageSqMPerLiter", e.target.value)} />
            </div>
          </div>
          {quantities.errors.length > 0 && (
            <div role="alert" className="ht-mat-alert">
              {quantities.errors.join(" ")}
            </div>
          )}
          <QuantityCards
            quantities={quantities}
            displayUnitSystem={displayUnitSystem}
            prices={prices}
            linesById={linesById}
            idPrefix={idPrefix}
            onPriceChange={setPriceField}
          />
        </div>
      )}

      {activeTab === "cut-list" && (
        <div role="tabpanel" aria-label="Board Cut List" className="ht-mat-section">
          <div className="ht-mat-field">
            <label htmlFor={`${idPrefix}-stock`}>Stock lengths (m, comma-separated)</label>
            <input
              id={`${idPrefix}-stock`}
              type="text"
              className="ht-mat-input"
              value={cutDraft.stockLengthsText}
              onChange={(e) => setCutDraft((prev) => ({ ...prev, stockLengthsText: e.target.value }))}
            />
          </div>
          <div className="ht-mat-grid-2">
            <div className="ht-mat-field">
              <label htmlFor={`${idPrefix}-kerf`}>Kerf (m)</label>
              <input id={`${idPrefix}-kerf`} type="text" inputMode="decimal" className="ht-mat-input" value={cutDraft.kerfMeters} onChange={(e) => setCutDraft((prev) => ({ ...prev, kerfMeters: e.target.value }))} />
            </div>
            <div className="ht-mat-field">
              <label htmlFor={`${idPrefix}-trim`}>End trim / side (m)</label>
              <input id={`${idPrefix}-trim`} type="text" inputMode="decimal" className="ht-mat-input" value={cutDraft.endTrimMeters} onChange={(e) => setCutDraft((prev) => ({ ...prev, endTrimMeters: e.target.value }))} />
            </div>
          </div>

          <h4>Required Cuts</h4>
          {cutDraft.cuts.map((row, idx) => (
            <div key={row.id} className="ht-mat-cut-row">
              <div className="ht-mat-field">
                <label htmlFor={`${idPrefix}-cut-label-${row.id}`}>Label {idx + 1}</label>
                <input id={`${idPrefix}-cut-label-${row.id}`} type="text" className="ht-mat-input" placeholder="e.g. Joist" value={row.label} onChange={(e) => updateCutRow(row.id, "label", e.target.value)} />
              </div>
              <div className="ht-mat-field">
                <label htmlFor={`${idPrefix}-cut-len-${row.id}`}>Length (m)</label>
                <input id={`${idPrefix}-cut-len-${row.id}`} type="text" inputMode="decimal" className="ht-mat-input" placeholder="1.20" value={row.lengthMeters} onChange={(e) => updateCutRow(row.id, "lengthMeters", e.target.value)} />
              </div>
              <div className="ht-mat-field">
                <label htmlFor={`${idPrefix}-cut-qty-${row.id}`}>Qty</label>
                <input id={`${idPrefix}-cut-qty-${row.id}`} type="text" inputMode="numeric" className="ht-mat-input" value={row.quantity} onChange={(e) => updateCutRow(row.id, "quantity", e.target.value)} />
              </div>
              <button type="button" className="ht-mat-btn ht-mat-btn-danger" aria-label={`Remove cut row ${idx + 1}`} onClick={() => removeCutRow(row.id)}>
                Remove
              </button>
            </div>
          ))}
          <button type="button" className="ht-mat-btn" onClick={addCutRow}>
            Add Cut Row
          </button>

          {cutList.errorMessage && (
            <div role="alert" className="ht-mat-alert" data-testid="cut-list-error">
              <strong>{cutList.errorCode}:</strong> {cutList.errorMessage}
            </div>
          )}

          {cutList.result && (
            <>
              <div className="ht-mat-price-row">
                <label htmlFor={`${idPrefix}-price-board`}>Unit price / board</label>
                <input id={`${idPrefix}-price-board`} type="text" inputMode="decimal" className="ht-mat-input" placeholder="e.g. 24.00" value={prices.boardPerUnit} onChange={(e) => setPriceField("boardPerUnit", e.target.value)} />
                <span className="ht-mat-cost-value" data-testid="cost-boards">
                  {formatCost(boardsLine?.estimatedCost ?? null)}
                </span>
              </div>
              <dl className="ht-mat-metrics" data-testid="cut-list-summary">
                <div><dt>Boards</dt><dd>{cutList.result.totalBoards}</dd></div>
                <div><dt>Stock</dt><dd>{cutList.result.totalStockMeters.toFixed(2)} m</dd></div>
                <div><dt>Waste</dt><dd>{cutList.result.wastePercent.toFixed(1)}%</dd></div>
              </dl>
              {cutList.result.boards.length > 0 && (
                <>
                  <div className="ht-mat-legend" aria-hidden="true">
                    <span><span className="ht-mat-swatch" style={{ background: "#0284c7" }} />Cut</span>
                    <span><span className="ht-mat-swatch" style={{ background: "#0f172a" }} />Kerf</span>
                    <span><span className="ht-mat-swatch" style={{ background: "#94a3b8" }} />End trim</span>
                    <span><span className="ht-mat-swatch" style={{ background: "#e2e8f0", border: "1px solid #94a3b8" }} />Offcut</span>
                  </div>
                  <div className="ht-mat-card-list">
                    {cutList.result.boards.map((board) => (
                      <BoardCutDiagram key={board.boardIndex} board={board} />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      <div className="ht-mat-section">
        {pricing.errors.length > 0 && (
          <div role="alert" className="ht-mat-alert">
            {pricing.errors.join(" ")}
          </div>
        )}
        <div className="ht-mat-total-box" data-testid="materials-total-cost">
          <span>
            Estimated Total{pricing.isPartial ? " (partial)" : ""}
          </span>
          <strong>{formatCost(pricing.totalCost)}</strong>
        </div>
        <div className="ht-mat-export-row">
          <button type="button" className="ht-mat-btn" onClick={() => handleExport("csv")}>
            Export CSV
          </button>
          <button type="button" className="ht-mat-btn" onClick={() => handleExport("markdown")}>
            Export Report (Markdown)
          </button>
        </div>
        <button type="button" className="ht-mat-btn" onClick={() => handleExport("html")}>
          Export Report (Print HTML)
        </button>
      </div>

      {allAssumptions.length > 0 && (
        <div className="ht-mat-section">
          <h4>Assumptions</h4>
          <ul className="ht-mat-assumptions">
            {allAssumptions.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
