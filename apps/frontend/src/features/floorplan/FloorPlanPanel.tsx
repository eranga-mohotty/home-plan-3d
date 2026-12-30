import type { FloorPlanReference, PixelPoint } from "@hometwin/shared-schemas";
import { type ChangeEvent, useEffect, useId, useMemo, useState } from "react";
import type { CalibrateFloorPlanInput } from "../../shared/api";
import {
  CALIBRATION_UNITS,
  type CalibrationUnit,
  normalizeNorthAngleDegrees,
  previewCalibration,
  validateFloorPlanFile,
} from "./floorPlanModel";
import "./FloorPlan.css";

export interface FloorPlanPanelProps {
  assets: readonly FloorPlanReference[];
  activeAssetId: string | null;
  opacity: number;
  locked: boolean;
  northAngleDegrees: number;
  calibrationPickTarget: "A" | "B" | null;
  draftPointA: PixelPoint | null;
  draftPointB: PixelPoint | null;
  busy?: boolean;
  errorMessage?: string | null;
  onSelectAsset: (assetId: string) => void;
  onUploadFile: (file: File) => Promise<void>;
  onChangeOpacity: (opacity: number) => void;
  onToggleLocked: (locked: boolean) => void;
  onChangeNorthAngle: (degrees: number) => void;
  onStartPickPoint: (target: "A" | "B" | null) => void;
  onResetDraftPoints: () => void;
  onSaveCalibration: (assetId: string, input: CalibrateFloorPlanInput) => Promise<void>;
  onExtractCandidates: (assetId: string) => Promise<void>;
  onDeleteAsset: (assetId: string) => Promise<void>;
  onClearError?: () => void;
}

function formatPixel(pt: PixelPoint | null): string {
  if (!pt) return "Not set";
  return `(${Math.round(pt.u)}, ${Math.round(pt.v)}) px`;
}

export function FloorPlanPanel({
  assets,
  activeAssetId,
  opacity,
  locked,
  northAngleDegrees,
  calibrationPickTarget,
  draftPointA,
  draftPointB,
  busy = false,
  errorMessage = null,
  onSelectAsset,
  onUploadFile,
  onChangeOpacity,
  onToggleLocked,
  onChangeNorthAngle,
  onStartPickPoint,
  onResetDraftPoints,
  onSaveCalibration,
  onExtractCandidates,
  onDeleteAsset,
  onClearError,
}: FloorPlanPanelProps) {
  const uploadInputId = useId();
  const distanceInputId = useId();
  const unitSelectId = useId();
  const opacityInputId = useId();
  const lockInputId = useId();
  const northInputId = useId();

  const [localError, setLocalError] = useState<string | null>(null);
  const [distanceDraft, setDistanceDraft] = useState("");
  const [distanceUnit, setDistanceUnit] = useState<CalibrationUnit>("m");

  const activeAsset = useMemo(
    () => assets.find((a) => a.id === activeAssetId) ?? assets[0] ?? null,
    [assets, activeAssetId],
  );

  useEffect(() => {
    setDistanceDraft(
      activeAsset?.calibration ? String(Number(activeAsset.calibration.knownDistanceMeters.toFixed(4))) : "",
    );
    setDistanceUnit("m");
    setLocalError(null);
  }, [activeAsset?.id, activeAsset?.calibration]);

  const effectiveA = draftPointA ?? activeAsset?.calibration?.pixelA ?? null;
  const effectiveB = draftPointB ?? activeAsset?.calibration?.pixelB ?? null;
  const calPreview = useMemo(
    () => previewCalibration(effectiveA, effectiveB, distanceDraft, distanceUnit),
    [effectiveA, effectiveB, distanceDraft, distanceUnit],
  );

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setLocalError(null);
    onClearError?.();
    const validation = validateFloorPlanFile(file);
    if (validation.error) {
      setLocalError(validation.error);
      return;
    }
    try {
      await onUploadFile(file);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Failed to upload floor plan.");
    }
  };

  const handleSaveCalibration = async (): Promise<void> => {
    if (!activeAsset || !calPreview.result || calPreview.knownDistanceMeters === null) return;
    setLocalError(null);
    onClearError?.();
    try {
      await onSaveCalibration(activeAsset.id, {
        pixelA: calPreview.result.pixelA,
        pixelB: calPreview.result.pixelB,
        knownDistanceMeters: calPreview.knownDistanceMeters,
        originPixel: activeAsset.calibration?.originPixel ?? { u: 0, v: 0 },
      });
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Failed to save calibration.");
    }
  };

  const displayedError = localError ?? errorMessage;
  const canSaveCalibration =
    Boolean(activeAsset) && calPreview.result !== null && calPreview.error === null && !busy;

  return (
    <div className="ht-fp-panel" aria-label="Floor plan controls">
      <section className="ht-fp-section" aria-label="Plan intake">
        <h3>Plan Intake</h3>
        <label className="ht-fp-upload-label" htmlFor={uploadInputId}>
          Upload floor plan (PNG or JPEG)
        </label>
        <input
          id={uploadInputId}
          className="ht-fp-file-input"
          type="file"
          accept="image/png,image/jpeg,.png,.jpg,.jpeg"
          disabled={busy}
          onChange={(e) => void handleFileChange(e)}
        />
        <p className="ht-fp-meta">Supports PNG and JPEG up to 25 MB. Convert PDFs to PNG/JPEG first.</p>
        {displayedError && (
          <p className="ht-fp-error" role="alert">
            {displayedError}
          </p>
        )}
      </section>

      {assets.length > 0 && (
        <section className="ht-fp-section" aria-label="Uploaded floor plans">
          <h3>Plans ({assets.length})</h3>
          <ul className="ht-fp-asset-list">
            {assets.map((asset) => {
              const isActive = activeAsset?.id === asset.id;
              return (
                <li key={asset.id} className="ht-fp-asset-item">
                  <button
                    type="button"
                    className={`ht-fp-asset-btn${isActive ? " ht-fp-asset-btn-active" : ""}`}
                    aria-pressed={isActive}
                    onClick={() => onSelectAsset(asset.id)}
                  >
                    <span className="ht-fp-asset-name" title={asset.fileName}>
                      {asset.fileName}
                    </span>
                    <span
                      className={`ht-fp-badge ${asset.calibration ? "ht-fp-badge-calibrated" : "ht-fp-badge-uncalibrated"}`}
                    >
                      {asset.calibration ? "Calibrated" : "Uncalibrated"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {activeAsset && (
        <>
          {activeAsset.calibration === null ? (
            <div className="ht-fp-banner" role="alert" data-testid="uncalibrated-banner">
              Uncalibrated floor plan. Scale is an estimated preview only — pick Point A and Point B,
              enter the real-world distance, and save calibration before relying on measurements.
            </div>
          ) : (
            <div className="ht-fp-banner ht-fp-banner-ok" role="status" data-testid="calibrated-status">
              Calibrated at {activeAsset.calibration.metersPerPixel.toFixed(6)} m/px (
              {activeAsset.calibration.knownDistanceMeters.toFixed(3)} m reference).
            </div>
          )}

          <section className="ht-fp-section" aria-label="Scale calibration">
            <div className="ht-fp-row-between">
              <h3>2-Point Calibration</h3>
              {(draftPointA || draftPointB) && (
                <button
                  type="button"
                  className="ht-ws-btn ht-ws-btn-sm"
                  disabled={busy}
                  onClick={onResetDraftPoints}
                >
                  Reset
                </button>
              )}
            </div>
            <div className="ht-fp-grid-2">
              <button
                type="button"
                className={`ht-ws-btn ht-ws-btn-sm${calibrationPickTarget === "A" ? " ht-fp-btn-active" : ""}`}
                aria-pressed={calibrationPickTarget === "A"}
                disabled={busy}
                onClick={() => onStartPickPoint(calibrationPickTarget === "A" ? null : "A")}
              >
                {calibrationPickTarget === "A" ? "Picking A..." : "Pick Point A"}
              </button>
              <button
                type="button"
                className={`ht-ws-btn ht-ws-btn-sm${calibrationPickTarget === "B" ? " ht-fp-btn-active" : ""}`}
                aria-pressed={calibrationPickTarget === "B"}
                disabled={busy}
                onClick={() => onStartPickPoint(calibrationPickTarget === "B" ? null : "B")}
              >
                {calibrationPickTarget === "B" ? "Picking B..." : "Pick Point B"}
              </button>
            </div>
            {calibrationPickTarget && (
              <div className="ht-fp-row-between">
                <span className="ht-fp-meta">Click the plan to place Point {calibrationPickTarget}.</span>
                <button
                  type="button"
                  className="ht-ws-btn ht-ws-btn-sm"
                  onClick={() => onStartPickPoint(null)}
                >
                  Cancel
                </button>
              </div>
            )}
            <div className="ht-fp-readout">
              <div>Point A: {formatPixel(effectiveA)}</div>
              <div>Point B: {formatPixel(effectiveB)}</div>
            </div>

            <div className="ht-fp-field">
              <label htmlFor={distanceInputId}>Known distance</label>
              <div className="ht-fp-distance-row">
                <input
                  id={distanceInputId}
                  className="ht-ws-input"
                  type="number"
                  min="0"
                  step="any"
                  placeholder="e.g. 4.0"
                  disabled={busy}
                  value={distanceDraft}
                  onChange={(e) => setDistanceDraft(e.target.value)}
                />
                <select
                  id={unitSelectId}
                  className="ht-ws-select"
                  aria-label="Calibration distance unit"
                  disabled={busy}
                  value={distanceUnit}
                  onChange={(e) => setDistanceUnit(e.target.value as CalibrationUnit)}
                >
                  {CALIBRATION_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {calPreview.error && (
              <p className="ht-fp-error" role="alert">
                {calPreview.error}
              </p>
            )}
            <div className="ht-fp-readout" data-testid="meters-per-pixel-readout">
              {calPreview.result
                ? `Scale: ${calPreview.result.metersPerPixel.toFixed(6)} m/px (${calPreview.knownDistanceMeters?.toFixed(3)} m / ${calPreview.result.pixelDistance.toFixed(1)} px)`
                : "Scale: Pick A & B and enter distance"}
            </div>
            <button
              type="button"
              className="ht-ws-btn ht-ws-btn-primary"
              disabled={!canSaveCalibration}
              onClick={() => void handleSaveCalibration()}
            >
              Save Calibration
            </button>
          </section>

          <section className="ht-fp-section" aria-label="Overlay display">
            <div className="ht-fp-row-between">
              <h3>Tracing Overlay</h3>
              {locked && <span className="ht-fp-badge ht-fp-badge-locked">Locked</span>}
            </div>
            <div className="ht-fp-field">
              <label htmlFor={opacityInputId}>Plan opacity ({Math.round(opacity * 100)}%)</label>
              <input
                id={opacityInputId}
                className="ht-fp-slider"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={opacity}
                onChange={(e) => onChangeOpacity(Number(e.target.value))}
              />
            </div>
            <label className="ht-field-check" htmlFor={lockInputId}>
              <input
                id={lockInputId}
                type="checkbox"
                checked={locked}
                onChange={(e) => onToggleLocked(e.target.checked)}
              />
              Lock floor plan
            </label>
          </section>

          <section className="ht-fp-section" aria-label="Assisted extraction">
            <h3>Assisted Extraction</h3>
            <p className="ht-fp-meta">
              Proposes candidate geometry tagged <strong>inferred (unverified)</strong> for review.
              Never overwrites existing walls.
            </p>
            <button
              type="button"
              className="ht-ws-btn"
              disabled={busy}
              onClick={() => void onExtractCandidates(activeAsset.id)}
            >
              Extract Candidates
            </button>
            <button
              type="button"
              className="ht-ws-btn ht-ws-btn-danger ht-ws-btn-sm"
              disabled={busy}
              onClick={() => void onDeleteAsset(activeAsset.id)}
            >
              Delete Plan
            </button>
          </section>
        </>
      )}

      <section className="ht-fp-section" aria-label="True North orientation">
        <h3>Orientation</h3>
        <div className="ht-fp-field">
          <label htmlFor={northInputId}>True North (° clockwise from plan up)</label>
          <input
            id={northInputId}
            className="ht-ws-input"
            type="number"
            min={0}
            max={359.99}
            step={1}
            value={northAngleDegrees}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed)) {
                onChangeNorthAngle(normalizeNorthAngleDegrees(parsed));
              }
            }}
          />
        </div>
      </section>
    </div>
  );
}
