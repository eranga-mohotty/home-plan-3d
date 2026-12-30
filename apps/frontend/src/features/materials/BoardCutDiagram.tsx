import type { OptimizedBoard } from "@hometwin/geometry-core";
import { useMemo } from "react";
import {
  buildBoardDiagramLayout,
  DIAGRAM_VIEWBOX_WIDTH,
  type DiagramSegmentKind,
} from "./materialsViewModel";

export interface BoardCutDiagramProps {
  board: OptimizedBoard;
}

const CUT_PALETTE = ["#0284c7", "#0d9488", "#2563eb", "#4f46e5", "#0891b2", "#0f766e"];
const MIN_KERF_PX = 1.5;
const LABEL_MIN_PX = 44;

function segmentFill(kind: DiagramSegmentKind, cutIndex: number | null): string {
  if (kind === "cut") return CUT_PALETTE[(cutIndex ?? 0) % CUT_PALETTE.length] ?? "#0284c7";
  if (kind === "kerf") return "#0f172a";
  if (kind === "left_trim" || kind === "right_trim") return "#94a3b8";
  return "#e2e8f0";
}

function segmentText(label: string, lengthMeters: number, widthPx: number): string | null {
  if (widthPx < LABEL_MIN_PX) return null;
  if (widthPx < 78) return `${lengthMeters.toFixed(2)}m`;
  return `${label} (${lengthMeters.toFixed(2)}m)`;
}

export function BoardCutDiagram({ board }: BoardCutDiagramProps) {
  const layout = useMemo(() => buildBoardDiagramLayout(board), [board]);
  const ariaLabel = `Board ${board.boardIndex + 1} (${board.stockLengthMeters.toFixed(2)} m stock): ${board.cuts.length} cut${board.cuts.length === 1 ? "" : "s"}, ${board.offcutMeters.toFixed(3)} m offcut, ${board.kerfLossMeters.toFixed(4)} m kerf, ${board.endTrimMeters.toFixed(3)} m end trim`;

  return (
    <figure className="ht-board-card" data-testid={`board-diagram-${board.boardIndex}`}>
      <figcaption className="ht-board-header">
        <strong>
          Board #{board.boardIndex + 1} — {board.stockLengthMeters.toFixed(2)} m
        </strong>
        <span className="ht-board-stats">
          Used {board.usedLengthMeters.toFixed(3)} m · Offcut {board.offcutMeters.toFixed(3)} m ·
          Kerf {(board.kerfLossMeters * 1000).toFixed(1)} mm · Trim{" "}
          {(board.endTrimMeters * 1000).toFixed(0)} mm
        </span>
      </figcaption>

      <svg
        className="ht-board-svg"
        viewBox={`0 0 ${DIAGRAM_VIEWBOX_WIDTH} 64`}
        role="img"
        aria-label={ariaLabel}
        data-stock-length={board.stockLengthMeters}
        data-board-index={board.boardIndex}
      >
        <title>{ariaLabel}</title>
        <rect
          x={layout.barX}
          y={layout.barY}
          width={layout.barWidth}
          height={layout.barHeight}
          rx={3}
          className="ht-board-track"
        />
        {layout.segments.map((seg) => {
          const drawWidth = seg.kind === "kerf" ? Math.max(seg.width, MIN_KERF_PX) : seg.width;
          const label = seg.kind === "cut" ? segmentText(seg.label, seg.lengthMeters, drawWidth) : null;
          return (
            <g
              key={seg.key}
              data-segment-kind={seg.kind}
              data-start-meters={seg.startMeters.toFixed(4)}
              data-length-meters={seg.lengthMeters.toFixed(4)}
            >
              <title>{seg.tooltip}</title>
              <rect
                x={seg.x}
                y={layout.barY}
                width={drawWidth}
                height={layout.barHeight}
                fill={segmentFill(seg.kind, seg.cutIndex)}
                className={`ht-board-seg ht-board-seg-${seg.kind}`}
              />
              {label && (
                <text
                  x={seg.x + drawWidth / 2}
                  y={layout.barY + layout.barHeight / 2}
                  className="ht-board-seg-label"
                >
                  {label}
                </text>
              )}
            </g>
          );
        })}
        <text x={layout.barX} y={60} className="ht-board-axis">
          0.00 m
        </text>
        <text
          x={layout.barX + layout.barWidth}
          y={60}
          textAnchor="end"
          className="ht-board-axis"
        >
          {board.stockLengthMeters.toFixed(2)} m
        </text>
      </svg>

      <div className="ht-board-cut-chips">
        {board.cuts.map((cut, idx) => (
          <span key={`${board.boardIndex}-${idx}`} className="ht-cut-chip">
            {cut.label}: {cut.lengthMeters.toFixed(3)} m @ {cut.startOffsetMeters.toFixed(3)} m
          </span>
        ))}
      </div>
    </figure>
  );
}
