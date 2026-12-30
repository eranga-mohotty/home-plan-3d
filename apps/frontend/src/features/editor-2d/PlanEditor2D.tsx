import { radToDeg, wallLength } from "@hometwin/geometry-core";
import type { Point2D, SceneObject, UnitSystem } from "@hometwin/shared-schemas";
import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import "./PlanEditor2D.css";
import {
  boundsToViewBox,
  buildObjectViewData,
  buildRoomViewData,
  buildWallViewData,
  clientToWorldPoint,
  computeGridData,
  computePlanBounds,
  createWallFromPoints,
  formatLength,
  formatNumericLengthValue,
  getGridStepForUnits,
  minEditableWallLength,
  type OpeningViewData,
  panViewBox,
  parseNumericLengthInput,
  type PlanFloorModel,
  type PlanToolMode,
  type PlanViewBox,
  resizeWallLength,
  screenDeltaToWorldDelta,
  type SelectedPlanEntity,
  snapDrawPoint,
  zoomViewBox,
} from "./planEditorModel";

export interface PlanEditor2DProps {
  floor: PlanFloorModel;
  unitSystem: UnitSystem;
  selectedEntity: SelectedPlanEntity | null;
  onSelectEntity: (entity: SelectedPlanEntity | null) => void;
  onChangeFloor: (nextFloor: PlanFloorModel) => void;
  backgroundOverlay?: ReactNode;
  calibrationPickMode?: boolean;
  onPickWorldPoint?: (pt: Point2D) => void;
  northAngleDegrees?: number;
  onChangeNorthAngle?: (deg: number) => void;
  ghostObjects?: {
    existing: SceneObject[];
    proposed: SceneObject[];
  };
  readOnly?: boolean;
}

interface PanSession {
  pointerId: number;
  lastClientX: number;
  lastClientY: number;
  moved: boolean;
}

const ZOOM_IN_FACTOR = 0.8;
const ZOOM_OUT_FACTOR = 1.25;
const PAN_CLICK_THRESHOLD_PX = 3;

function renderOpening(opening: OpeningViewData, wallThickness: number): ReactNode {
  return (
    <g key={opening.id} data-opening-id={opening.id}>
      <line
        className="ht-plan-opening-cut"
        x1={opening.start.x}
        y1={opening.start.z}
        x2={opening.end.x}
        y2={opening.end.z}
        strokeWidth={wallThickness + 0.03}
      />
      {opening.outerLineA && (
        <line
          className="ht-plan-opening-line"
          x1={opening.outerLineA.start.x}
          y1={opening.outerLineA.start.z}
          x2={opening.outerLineA.end.x}
          y2={opening.outerLineA.end.z}
        />
      )}
      {opening.outerLineB && (
        <line
          className="ht-plan-opening-line"
          x1={opening.outerLineB.start.x}
          y1={opening.outerLineB.start.z}
          x2={opening.outerLineB.end.x}
          y2={opening.outerLineB.end.z}
        />
      )}
      {opening.centerLine && (
        <line
          className={opening.type === "archway" ? "ht-plan-arch-line" : "ht-plan-opening-line"}
          x1={opening.centerLine.start.x}
          y1={opening.centerLine.start.z}
          x2={opening.centerLine.end.x}
          y2={opening.centerLine.end.z}
        />
      )}
      {opening.doorLeaf && (
        <line
          className="ht-plan-door-leaf"
          x1={opening.doorLeaf.start.x}
          y1={opening.doorLeaf.start.z}
          x2={opening.doorLeaf.end.x}
          y2={opening.doorLeaf.end.z}
        />
      )}
      {opening.doorArcPath && <path className="ht-plan-door-arc" d={opening.doorArcPath} />}
    </g>
  );
}

function handleButtonKey(
  event: ReactKeyboardEvent<SVGGElement>,
  onActivate: () => void,
): void {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    event.stopPropagation();
    onActivate();
  }
}

export function PlanEditor2D({
  floor,
  unitSystem,
  selectedEntity,
  onSelectEntity,
  onChangeFloor,
  backgroundOverlay,
  calibrationPickMode = false,
  onPickWorldPoint,
  northAngleDegrees,
  onChangeNorthAngle,
  ghostObjects,
  readOnly = false,
}: PlanEditor2DProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const panRef = useRef<PanSession | null>(null);
  const skipNextClickRef = useRef(false);
  const lengthInputId = useId();

  const [toolMode, setToolMode] = useState<PlanToolMode>("select");
  const [isPanning, setIsPanning] = useState(false);
  const [viewBox, setViewBox] = useState<PlanViewBox>(() => boundsToViewBox(computePlanBounds(floor)));
  const [drawStart, setDrawStart] = useState<Point2D | null>(null);
  const [hoverSnap, setHoverSnap] = useState<{ point: Point2D; snappedTo: "endpoint" | "grid" | "none" } | null>(null);
  const [lengthDraft, setLengthDraft] = useState("");
  const [lengthError, setLengthError] = useState<string | null>(null);

  const floorIdRef = useRef(floor.floor.id);
  useEffect(() => {
    if (floorIdRef.current !== floor.floor.id) {
      floorIdRef.current = floor.floor.id;
      setViewBox(boundsToViewBox(computePlanBounds(floor)));
      setDrawStart(null);
      setHoverSnap(null);
    }
  }, [floor]);

  useEffect(() => {
    if (readOnly && toolMode === "draw_wall") {
      setToolMode("select");
      setDrawStart(null);
      setHoverSnap(null);
    }
  }, [readOnly, toolMode]);

  const gridStep = useMemo(() => getGridStepForUnits(unitSystem), [unitSystem]);
  const grid = useMemo(() => computeGridData(viewBox, unitSystem), [viewBox, unitSystem]);
  const roomViews = useMemo(() => buildRoomViewData(floor.rooms, unitSystem), [floor.rooms, unitSystem]);
  const wallViews = useMemo(() => buildWallViewData(floor.walls, unitSystem), [floor.walls, unitSystem]);
  const objectViews = useMemo(() => buildObjectViewData(floor.objects), [floor.objects]);
  const existingGhostViews = useMemo(
    () => (ghostObjects ? buildObjectViewData(ghostObjects.existing) : []),
    [ghostObjects],
  );
  const proposedGhostViews = useMemo(
    () => (ghostObjects ? buildObjectViewData(ghostObjects.proposed) : []),
    [ghostObjects],
  );

  const selectedWallView = useMemo(() => {
    if (selectedEntity?.kind !== "wall") return null;
    return wallViews.find((w) => w.id === selectedEntity.id) ?? null;
  }, [selectedEntity, wallViews]);

  useEffect(() => {
    if (selectedWallView) {
      setLengthDraft(formatNumericLengthValue(selectedWallView.length, unitSystem));
      setLengthError(null);
    } else {
      setLengthDraft("");
      setLengthError(null);
    }
  }, [selectedWallView, unitSystem]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (drawStart !== null || toolMode === "draw_wall") {
        event.preventDefault();
        setDrawStart(null);
        setHoverSnap(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawStart, toolMode]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const factor = event.deltaY < 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR;
      setViewBox((prev) => zoomViewBox(prev, clientToWorldPoint(event.clientX, event.clientY, rect, prev), factor));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, []);

  const handleFitToPlan = useCallback(() => {
    setViewBox(boundsToViewBox(computePlanBounds(floor)));
  }, [floor]);

  const handleZoomCenter = useCallback((factor: number) => {
    setViewBox((prev) =>
      zoomViewBox(prev, { x: prev.minX + prev.width / 2, z: prev.minZ + prev.height / 2 }, factor),
    );
  }, []);

  const switchTool = useCallback((mode: PlanToolMode) => {
    setToolMode(mode);
    setDrawStart(null);
    setHoverSnap(null);
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (calibrationPickMode) return;
    const shouldPan = event.button === 1 || (event.button === 0 && toolMode === "select");
    if (!shouldPan) return;
    panRef.current = { pointerId: event.pointerId, lastClientX: event.clientX, lastClientY: event.clientY, moved: false };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      const dxPx = event.clientX - pan.lastClientX;
      const dyPx = event.clientY - pan.lastClientY;
      if (!pan.moved && (Math.abs(dxPx) > PAN_CLICK_THRESHOLD_PX || Math.abs(dyPx) > PAN_CLICK_THRESHOLD_PX)) {
        pan.moved = true;
        setIsPanning(true);
      }
      if (pan.moved) {
        pan.lastClientX = event.clientX;
        pan.lastClientY = event.clientY;
        setViewBox((prev) => {
          const delta = screenDeltaToWorldDelta(dxPx, dyPx, rect, prev);
          return panViewBox(prev, delta.x, delta.z);
        });
      }
      return;
    }
    if (toolMode === "draw_wall") {
      const world = clientToWorldPoint(event.clientX, event.clientY, rect, viewBox);
      setHoverSnap(snapDrawPoint(world, floor.walls, gridStep));
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      skipNextClickRef.current = pan.moved;
      panRef.current = null;
      setIsPanning(false);
      if (typeof event.currentTarget.releasePointerCapture === "function") {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const handleCanvasClick = (event: ReactMouseEvent<SVGSVGElement>): void => {
    if (skipNextClickRef.current) {
      skipNextClickRef.current = false;
      return;
    }
    if (calibrationPickMode) {
      const rect = event.currentTarget.getBoundingClientRect();
      const world = clientToWorldPoint(event.clientX, event.clientY, rect, viewBox);
      onPickWorldPoint?.(world);
      return;
    }
    if (readOnly || toolMode !== "draw_wall") {
      onSelectEntity(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const snapped = snapDrawPoint(clientToWorldPoint(event.clientX, event.clientY, rect, viewBox), floor.walls, gridStep);
    if (drawStart === null) {
      setDrawStart(snapped.point);
      setHoverSnap(snapped);
      return;
    }
    const nextWall = createWallFromPoints(floor.floor.id, drawStart, snapped.point, floor.floor.ceilingHeight);
    if (!nextWall) return;
    onChangeFloor({ ...floor, walls: [...floor.walls, nextWall] });
    onSelectEntity({ kind: "wall", id: nextWall.id });
    setDrawStart(null);
    setHoverSnap(null);
  };

  const handleApplyWallLength = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (readOnly || !selectedWallView) return;
    const targetMeters = parseNumericLengthInput(lengthDraft, unitSystem);
    const minMeters = minEditableWallLength(selectedWallView.wall);
    if (targetMeters === null || targetMeters < minMeters) {
      setLengthError(`Must be at least ${formatLength(minMeters, unitSystem)}`);
      return;
    }
    const resized = resizeWallLength(selectedWallView.wall, targetMeters);
    if (resized === selectedWallView.wall) return;
    onChangeFloor({ ...floor, walls: floor.walls.map((w) => (w.id === resized.id ? resized : w)) });
    setLengthError(null);
  };

  const unitSuffix = unitSystem === "imperial" ? "ft" : "m";
  const previewLength = drawStart && hoverSnap ? wallLength(drawStart, hoverSnap.point) : 0;

  return (
    <div className="ht-plan-editor">
      <div className="ht-plan-toolbar" role="toolbar" aria-label="2D plan tools">
        <div className="ht-plan-toolbar-group">
          <button type="button" className={`ht-plan-btn${toolMode === "select" ? " ht-plan-btn-active" : ""}`} aria-pressed={toolMode === "select"} onClick={() => switchTool("select")}>
            Select
          </button>
          <button type="button" className={`ht-plan-btn${toolMode === "draw_wall" ? " ht-plan-btn-active" : ""}`} aria-pressed={toolMode === "draw_wall"} disabled={readOnly} onClick={() => switchTool("draw_wall")}>
            Draw Wall
          </button>
        </div>
        <span className="ht-plan-hint">
          {calibrationPickMode
            ? "Calibration mode: click reference point on plan"
            : toolMode === "draw_wall"
              ? drawStart
                ? "Click end point · Esc cancels"
                : "Click start point · Esc cancels"
              : `Units: ${unitSuffix}`}
        </span>
        <div className="ht-plan-toolbar-group">
          <button type="button" className="ht-plan-btn" aria-label="Zoom out" onClick={() => handleZoomCenter(ZOOM_OUT_FACTOR)}>
            −
          </button>
          <button type="button" className="ht-plan-btn" aria-label="Zoom in" onClick={() => handleZoomCenter(ZOOM_IN_FACTOR)}>
            +
          </button>
          <button type="button" className="ht-plan-btn" onClick={handleFitToPlan}>
            Fit
          </button>
        </div>
      </div>

      {selectedWallView && (
        <form className="ht-plan-length-bar" onSubmit={handleApplyWallLength} noValidate>
          <label className="ht-plan-length-label" htmlFor={lengthInputId}>
            Wall length ({unitSuffix})
          </label>
          <input
            id={lengthInputId}
            className="ht-plan-length-input"
            type="number"
            step="0.01"
            value={lengthDraft}
            disabled={readOnly}
            onChange={(e) => {
              setLengthDraft(e.target.value);
              setLengthError(null);
            }}
          />
          <button type="submit" className="ht-plan-btn ht-plan-btn-active" disabled={readOnly}>
            Apply
          </button>
          <span className={`ht-plan-provenance ht-plan-provenance-${selectedWallView.sourceType}`}>
            {selectedWallView.sourceType}
          </span>
          {lengthError && (
            <span className="ht-plan-error" role="alert">
              {lengthError}
            </span>
          )}
        </form>
      )}

      <div className="ht-plan-canvas-wrap">
        <svg
          ref={svgRef}
          className={`ht-plan-svg${isPanning ? " ht-plan-svg-panning" : ""}${toolMode === "draw_wall" || calibrationPickMode ? " ht-plan-svg-draw" : ""}`}
          viewBox={`${viewBox.minX} ${viewBox.minZ} ${viewBox.width} ${viewBox.height}`}
          preserveAspectRatio="xMidYMid meet"
          role="group"
          aria-label="2D floor plan editor"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onClick={handleCanvasClick}
        >
          <g aria-hidden="true">
            {grid.vertical.map((line) => (
              <line key={`v-${line.position}`} className={line.isMajor ? "ht-plan-grid-major" : "ht-plan-grid-minor"} x1={line.position} y1={viewBox.minZ} x2={line.position} y2={viewBox.minZ + viewBox.height} />
            ))}
            {grid.horizontal.map((line) => (
              <line key={`h-${line.position}`} className={line.isMajor ? "ht-plan-grid-major" : "ht-plan-grid-minor"} x1={viewBox.minX} y1={line.position} x2={viewBox.minX + viewBox.width} y2={line.position} />
            ))}
            <line className="ht-plan-origin" x1={-0.2} y1={0} x2={0.2} y2={0} />
            <line className="ht-plan-origin" x1={0} y1={-0.2} x2={0} y2={0.2} />
          </g>

          {backgroundOverlay}

          <g>
            {roomViews.map((room) => {
              const isSelected = selectedEntity?.kind === "room" && selectedEntity.id === room.id;
              const selectRoom = (): void => onSelectEntity({ kind: "room", id: room.id });
              return (
                <g
                  key={room.id}
                  className="ht-plan-room"
                  role="button"
                  tabIndex={0}
                  aria-label={`Room ${room.name}, ${room.areaLabel}`}
                  data-room-id={room.id}
                  onClick={(e) => {
                    if (toolMode === "draw_wall" || calibrationPickMode) return;
                    e.stopPropagation();
                    selectRoom();
                  }}
                  onKeyDown={(e) => handleButtonKey(e, selectRoom)}
                >
                  <polygon className={`ht-plan-room-poly${room.isOutdoor ? " ht-plan-room-outdoor" : ""}${isSelected ? " ht-plan-room-selected" : ""}`} points={room.pointsAttr} />
                  <text className="ht-plan-room-title" x={room.centroid.x} y={room.centroid.z - 0.04}>{room.name}</text>
                  <text className="ht-plan-room-area" x={room.centroid.x} y={room.centroid.z + 0.06}>{room.areaLabel}</text>
                </g>
              );
            })}
          </g>

          {existingGhostViews.length > 0 && (
            <g data-testid="ghost-layer-existing" aria-hidden="true" style={{ pointerEvents: "none" }}>
              {existingGhostViews.map((obj) => (
                <g key={`ghost-existing-${obj.id}`} transform={`translate(${obj.x}, ${obj.z}) rotate(${obj.rotationDeg})`}>
                  <rect
                    x={-obj.width / 2}
                    y={-obj.depth / 2}
                    width={obj.width}
                    height={obj.depth}
                    fill="#94a3b8"
                    fillOpacity={0.22}
                    stroke="#64748b"
                    strokeWidth={1.4}
                    strokeDasharray="4 3"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              ))}
            </g>
          )}

          <g>
            {objectViews.map((obj) => {
              const isSelected = selectedEntity?.kind === "object" && selectedEntity.id === obj.id;
              const selectObj = (): void => onSelectEntity({ kind: "object", id: obj.id });
              return (
                <g
                  key={obj.id}
                  className="ht-plan-object"
                  role="button"
                  tabIndex={0}
                  aria-label={`Object ${obj.name}`}
                  data-object-id={obj.id}
                  onClick={(e) => {
                    if (toolMode === "draw_wall" || calibrationPickMode) return;
                    e.stopPropagation();
                    selectObj();
                  }}
                  onKeyDown={(e) => handleButtonKey(e, selectObj)}
                >
                  <g transform={`translate(${obj.x}, ${obj.z}) rotate(${obj.rotationDeg})`}>
                    <rect className={`ht-plan-object-rect${obj.status === "proposed" ? " ht-plan-object-proposed" : ""}${isSelected ? " ht-plan-object-selected" : ""}`} x={-obj.width / 2} y={-obj.depth / 2} width={obj.width} height={obj.depth} fill={obj.colorHex} />
                  </g>
                  <text className="ht-plan-object-label" x={obj.x} y={obj.z}>{obj.name}</text>
                </g>
              );
            })}
          </g>

          {proposedGhostViews.length > 0 && (
            <g data-testid="ghost-layer-proposed" aria-hidden="true" style={{ pointerEvents: "none" }}>
              {proposedGhostViews.map((obj) => (
                <g key={`ghost-proposed-${obj.id}`} transform={`translate(${obj.x}, ${obj.z}) rotate(${obj.rotationDeg})`}>
                  <rect
                    x={-obj.width / 2}
                    y={-obj.depth / 2}
                    width={obj.width}
                    height={obj.depth}
                    fill="#10b981"
                    fillOpacity={0.28}
                    stroke="#059669"
                    strokeWidth={2}
                    strokeDasharray="6 3"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              ))}
            </g>
          )}

          <g>
            {wallViews.map((item) => {
              const isSelected = selectedEntity?.kind === "wall" && selectedEntity.id === item.id;
              const selectWall = (): void => onSelectEntity({ kind: "wall", id: item.id });
              return (
                <g
                  key={item.id}
                  className={`ht-plan-wall ht-plan-wall-${item.sourceType}${isSelected ? " ht-plan-wall-selected" : ""}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Wall ${item.id}, ${item.lengthLabel}`}
                  data-wall-id={item.id}
                  data-source-type={item.sourceType}
                  onClick={(e) => {
                    if (toolMode === "draw_wall" || calibrationPickMode) return;
                    e.stopPropagation();
                    selectWall();
                  }}
                  onKeyDown={(e) => handleButtonKey(e, selectWall)}
                >
                  <line className="ht-plan-wall-hit" x1={item.wall.startPoint.x} y1={item.wall.startPoint.z} x2={item.wall.endPoint.x} y2={item.wall.endPoint.z} strokeWidth={Math.max(item.wall.thickness + 0.16, 0.32)} />
                  <polygon className="ht-plan-wall-body" points={item.outlinePointsAttr} />
                  {item.openings.map((opening) => renderOpening(opening, item.wall.thickness))}
                  <text className={`ht-plan-dim-label${isSelected ? " ht-plan-dim-label-selected" : ""}`} x={item.labelPoint.x} y={item.labelPoint.z} transform={`rotate(${item.labelAngleDeg}, ${item.labelPoint.x}, ${item.labelPoint.z})`}>
                    {item.lengthLabel}
                  </text>
                </g>
              );
            })}
          </g>

          {toolMode === "draw_wall" && (drawStart || hoverSnap) && (
            <g aria-hidden="true" data-testid="draw-wall-preview">
              {drawStart && hoverSnap && (
                <>
                  <line className="ht-plan-preview-line" x1={drawStart.x} y1={drawStart.z} x2={hoverSnap.point.x} y2={hoverSnap.point.z} />
                  <text className="ht-plan-dim-label ht-plan-dim-label-selected" x={(drawStart.x + hoverSnap.point.x) / 2} y={(drawStart.z + hoverSnap.point.z) / 2 - 0.18}>
                    {formatLength(previewLength, unitSystem)}
                  </text>
                </>
              )}
              {drawStart && <circle className="ht-plan-preview-dot" cx={drawStart.x} cy={drawStart.z} r={0.07} />}
              {hoverSnap?.snappedTo === "endpoint" && <circle className="ht-plan-snap-ring" cx={hoverSnap.point.x} cy={hoverSnap.point.z} r={0.14} />}
            </g>
          )}
        </svg>
        {northAngleDegrees !== undefined && (
          <div
            data-testid="north-compass-handle"
            role={onChangeNorthAngle ? "slider" : "img"}
            tabIndex={onChangeNorthAngle ? 0 : undefined}
            aria-label={`True North ${Math.round(northAngleDegrees)} degrees`}
            aria-valuemin={onChangeNorthAngle ? 0 : undefined}
            aria-valuemax={onChangeNorthAngle ? 359 : undefined}
            aria-valuenow={onChangeNorthAngle ? Math.round(northAngleDegrees) : undefined}
            title={
              onChangeNorthAngle
                ? `True North: ${Math.round(northAngleDegrees)}° (click to rotate)`
                : `True North: ${Math.round(northAngleDegrees)}°`
            }
            onClick={(event) => {
              if (!onChangeNorthAngle) return;
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              const dx = event.clientX - (rect.left + rect.width / 2);
              const dy = event.clientY - (rect.top + rect.height / 2);
              if (Math.hypot(dx, dy) < 2) return;
              const rawDeg = radToDeg(Math.atan2(dx, -dy));
              const normalized = Math.round(((rawDeg % 360) + 360) % 360) % 360;
              onChangeNorthAngle(normalized);
            }}
            onKeyDown={(event) => {
              if (!onChangeNorthAngle) return;
              if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                event.preventDefault();
                onChangeNorthAngle((Math.round(northAngleDegrees) + 15) % 360);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                event.preventDefault();
                onChangeNorthAngle((Math.round(northAngleDegrees) + 345) % 360);
              }
            }}
            style={{
              position: "absolute",
              top: 10,
              right: 10,
              width: 56,
              height: 56,
              borderRadius: "50%",
              background: "rgba(255, 255, 255, 0.92)",
              border: "1px solid #cbd5e1",
              boxShadow: "0 2px 8px rgba(15, 23, 42, 0.08)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: onChangeNorthAngle ? "pointer" : "default",
              zIndex: 3,
            }}
          >
            <svg width="48" height="48" viewBox="-24 -24 48 48" aria-hidden="true">
              <circle cx="0" cy="0" r="21" fill="none" stroke="#e2e8f0" strokeWidth="1" />
              <g transform={`rotate(${northAngleDegrees})`}>
                <polygon points="0,-16 4.5,2 0,-1 -4.5,2" fill="#dc2626" />
                <polygon points="0,14 3.5,2 0,-1 -3.5,2" fill="#64748b" />
                <text x="0" y="-17" fontSize="7" fontWeight="700" textAnchor="middle" fill="#0f172a">
                  N
                </text>
              </g>
            </svg>
          </div>
        )}
      </div>
    </div>
  );
}
