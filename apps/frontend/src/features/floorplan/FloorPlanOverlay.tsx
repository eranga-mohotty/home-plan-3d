import type { FloorPlanReference, PixelPoint } from "@hometwin/shared-schemas";
import { assetPixelToWorldPoint, getFloorPlanDisplayScale } from "./floorPlanModel";
import "./FloorPlan.css";

export interface FloorPlanOverlayProps {
  asset: FloorPlanReference;
  imageUrl: string;
  opacity: number;
  locked: boolean;
  draftPointA?: PixelPoint | null;
  draftPointB?: PixelPoint | null;
  northAngleDegrees?: number;
  previewMetersPerPixel?: number;
}

const COMPASS_RADIUS_METERS = 0.45;

export function FloorPlanOverlay({
  asset,
  imageUrl,
  opacity,
  locked,
  draftPointA = null,
  draftPointB = null,
  northAngleDegrees,
  previewMetersPerPixel,
}: FloorPlanOverlayProps) {
  const scale = getFloorPlanDisplayScale(asset, previewMetersPerPixel);
  const clampedOpacity = Math.max(0, Math.min(1, opacity));

  const isDraft = draftPointA !== null || draftPointB !== null;
  const activeA = isDraft ? draftPointA : (asset.calibration?.pixelA ?? null);
  const activeB = isDraft ? draftPointB : (asset.calibration?.pixelB ?? null);

  const worldA = activeA ? assetPixelToWorldPoint(activeA, asset, previewMetersPerPixel) : null;
  const worldB = activeB ? assetPixelToWorldPoint(activeB, asset, previewMetersPerPixel) : null;

  const frameClass = [
    "ht-fp-overlay-frame",
    !scale.isCalibrated ? "ht-fp-overlay-frame-uncalibrated" : "",
    locked ? "ht-fp-overlay-frame-locked" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const compassX = scale.originWorldX + Math.max(scale.widthMeters - 0.7, 0.7);
  const compassY = scale.originWorldZ + 0.7;

  return (
    <g
      data-testid="floor-plan-overlay"
      data-asset-id={asset.id}
      data-calibrated={String(scale.isCalibrated)}
      data-locked={String(locked)}
      aria-label={`Floor plan overlay ${asset.fileName}`}
    >
      <image
        href={imageUrl}
        x={scale.originWorldX}
        y={scale.originWorldZ}
        width={scale.widthMeters}
        height={scale.heightMeters}
        opacity={clampedOpacity}
        preserveAspectRatio="none"
        pointerEvents="none"
      />
      <rect
        className={frameClass}
        x={scale.originWorldX}
        y={scale.originWorldZ}
        width={scale.widthMeters}
        height={scale.heightMeters}
      />
      {locked && (
        <text
          className="ht-fp-lock-tag"
          x={scale.originWorldX + 0.14}
          y={scale.originWorldZ + 0.28}
          data-testid="floor-plan-locked-indicator"
        >
          Locked
        </text>
      )}

      {worldA && worldB && (
        <line
          data-testid="calibration-line"
          className={`ht-fp-cal-line${isDraft ? " ht-fp-cal-line-draft" : ""}`}
          x1={worldA.x}
          y1={worldA.z}
          x2={worldB.x}
          y2={worldB.z}
        />
      )}
      {worldA && (
        <g data-testid="calibration-marker-a">
          <circle
            className={`ht-fp-cal-dot${isDraft ? " ht-fp-cal-dot-draft" : ""}`}
            cx={worldA.x}
            cy={worldA.z}
            r={0.12}
          />
          <text className="ht-fp-cal-label" x={worldA.x} y={worldA.z - 0.18}>
            A
          </text>
        </g>
      )}
      {worldB && (
        <g data-testid="calibration-marker-b">
          <circle
            className={`ht-fp-cal-dot${isDraft ? " ht-fp-cal-dot-draft" : ""}`}
            cx={worldB.x}
            cy={worldB.z}
            r={0.12}
          />
          <text className="ht-fp-cal-label" x={worldB.x} y={worldB.z - 0.18}>
            B
          </text>
        </g>
      )}
      {worldA && worldB && !isDraft && asset.calibration && (
        <text
          className="ht-fp-cal-label"
          x={(worldA.x + worldB.x) / 2}
          y={(worldA.z + worldB.z) / 2 - 0.14}
        >
          {asset.calibration.knownDistanceMeters.toFixed(2)} m
        </text>
      )}

      {northAngleDegrees !== undefined && (
        <g
          transform={`translate(${compassX}, ${compassY})`}
          data-testid="overlay-compass-rose"
          aria-label={`True North ${northAngleDegrees} degrees`}
        >
          <circle
            cx={0}
            cy={0}
            r={COMPASS_RADIUS_METERS}
            fill="rgba(255,255,255,0.88)"
            stroke="#475569"
            strokeWidth={1.4}
            vectorEffect="non-scaling-stroke"
          />
          <g transform={`rotate(${northAngleDegrees})`}>
            <polygon points="0,-0.36 0.12,0.06 0,-0.02 -0.12,0.06" fill="#dc2626" />
            <polygon points="0,0.32 0.1,0.06 0,-0.02 -0.1,0.06" fill="#64748b" />
          </g>
          <text
            x={0}
            y={-0.52}
            fontSize={0.2}
            fontWeight={700}
            textAnchor="middle"
            fill="#0f172a"
          >
            N
          </text>
        </g>
      )}
    </g>
  );
}
