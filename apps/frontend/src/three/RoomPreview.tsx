import { Canvas, useThree } from "@react-three/fiber";
import {
  Component,
  type ErrorInfo,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DoubleSide, Shape, ShapeGeometry } from "three";
import { createR3FRenderer } from "./createRenderer";
import {
  buildRoomPreviewModel,
  DEFAULT_ROOM_DIMENSIONS,
  ROOM_DIMENSION_LIMITS,
  type RoomDimensionsInput,
  type RoomPreviewModel,
  type RoomPreviewWall,
} from "./roomPreviewModel";

type CameraPreset = "iso" | "top" | "front";

interface OrbitState {
  azimuth: number;
  polar: number;
  distance: number;
}

const CAMERA_PRESETS: Record<CameraPreset, OrbitState> = {
  iso: { azimuth: 0.72, polar: 0.92, distance: 9.0 },
  top: { azimuth: 0.0, polar: 0.08, distance: 9.5 },
  front: { azimuth: 0.0, polar: 1.28, distance: 8.8 },
};

const MIN_POLAR = 0.06;
const MAX_POLAR = Math.PI / 2 - 0.05;
const MIN_DISTANCE = 3.0;
const MAX_DISTANCE = 30.0;
const OPENING_MARKER_CLEARANCE = 0.016;

function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface ErrorBoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class CanvasErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn("3D viewport error caught by CanvasErrorBoundary:", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function OrbitCameraRig({
  target,
  orbit,
}: {
  target: readonly [number, number, number];
  orbit: OrbitState;
}) {
  const { camera } = useThree();

  useEffect(() => {
    const [tx, ty, tz] = target;
    const sinPolar = Math.sin(orbit.polar);
    camera.position.set(
      tx + orbit.distance * sinPolar * Math.sin(orbit.azimuth),
      ty + orbit.distance * Math.cos(orbit.polar),
      tz + orbit.distance * sinPolar * Math.cos(orbit.azimuth),
    );
    camera.lookAt(tx, ty, tz);
    camera.updateProjectionMatrix();
  }, [camera, orbit, target]);

  return null;
}

function FloorPolygon({ model }: { model: RoomPreviewModel }) {
  const geometry = useMemo(() => {
    const shape = new Shape();
    const first = model.floorBoundary[0];
    if (first) {
      // Map world { x, z } to shape (x, -z) so rotating -PI/2 around +X restores { x, 0, z }.
      shape.moveTo(first.x, -first.z);
      for (let i = 1; i < model.floorBoundary.length; i++) {
        const pt = model.floorBoundary[i];
        if (pt) {
          shape.lineTo(pt.x, -pt.z);
        }
      }
      shape.closePath();
    }
    return new ShapeGeometry(shape);
  }, [model.floorBoundary]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  return (
    <mesh
      geometry={geometry}
      position={[0, model.floorElevation, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      receiveShadow
    >
      <meshStandardMaterial
        color="#d7cfc1"
        roughness={0.82}
        metalness={0.02}
        side={DoubleSide}
      />
    </mesh>
  );
}

function WallSolid({ entry }: { entry: RoomPreviewWall }) {
  const wallColor = entry.wall.isExterior ? "#f0ece4" : "#e3dfd7";

  return (
    <group
      position={[entry.center.x, entry.center.y, entry.center.z]}
      rotation={[0, entry.rotationY, 0]}
    >
      <mesh castShadow receiveShadow>
        <boxGeometry args={[entry.length, entry.wall.height, entry.wall.thickness]} />
        <meshStandardMaterial color={wallColor} roughness={0.88} metalness={0.02} />
      </mesh>
      {entry.openingMarkers.map((marker) => {
        const isWindow = marker.type === "window";
        return (
          <mesh key={marker.id} position={[marker.localX, marker.localY, 0]}>
            <boxGeometry
              args={[
                marker.width,
                marker.height,
                entry.wall.thickness + OPENING_MARKER_CLEARANCE,
              ]}
            />
            <meshStandardMaterial
              color={isWindow ? "#6ea8d6" : "#9e734c"}
              roughness={isWindow ? 0.18 : 0.68}
              metalness={isWindow ? 0.1 : 0.04}
              transparent={isWindow}
              opacity={isWindow ? 0.72 : 0.94}
            />
          </mesh>
        );
      })}
    </group>
  );
}

function RoomScene({
  model,
  orbit,
}: {
  model: RoomPreviewModel;
  orbit: OrbitState;
}) {
  const target: readonly [number, number, number] = useMemo(
    () => [
      model.floorCenterXZ.x,
      model.floorElevation + model.dimensions.ceilingHeight * 0.35,
      model.floorCenterXZ.z,
    ],
    [model.dimensions.ceilingHeight, model.floorCenterXZ.x, model.floorCenterXZ.z, model.floorElevation],
  );

  const gridSize = Math.max(12, Math.ceil(Math.max(model.dimensions.width, model.dimensions.depth) + 8));

  return (
    <>
      <color attach="background" args={["#e8edf2"]} />
      <OrbitCameraRig target={target} orbit={orbit} />
      <ambientLight intensity={0.45} />
      <hemisphereLight args={["#f7fafc", "#cbd5e1", 0.55]} />
      <directionalLight
        position={[model.floorCenterXZ.x + 8, 12, model.floorCenterXZ.z + 7]}
        intensity={1.25}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={1}
        shadow-camera-far={40}
        shadow-camera-left={-12}
        shadow-camera-right={12}
        shadow-camera-top={12}
        shadow-camera-bottom={-12}
        shadow-bias={-0.0005}
      />

      <mesh
        position={[model.floorCenterXZ.x, model.floorElevation - 0.004, model.floorCenterXZ.z]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
      >
        <planeGeometry args={[60, 60]} />
        <meshStandardMaterial color="#dce3ea" roughness={0.95} metalness={0} />
      </mesh>
      <gridHelper
        args={[gridSize, gridSize, "#94a3b8", "#cbd5e1"]}
        position={[model.floorCenterXZ.x, model.floorElevation - 0.002, model.floorCenterXZ.z]}
      />

      <FloorPolygon model={model} />
      {model.walls.map((entry) => (
        <WallSolid key={entry.id} entry={entry} />
      ))}
    </>
  );
}

interface DimensionControlProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (nextValue: number) => void;
}

function DimensionControl({ id, label, value, min, max, step, onChange }: DimensionControlProps) {
  const handleNumericChange = (raw: string) => {
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed)) {
      onChange(clampValue(parsed, min, max));
    }
  };

  return (
    <div className="ht-control-group">
      <div className="ht-control-header">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          type="number"
          className="ht-number-input"
          value={Number(value.toFixed(2))}
          min={min}
          max={max}
          step={step}
          onChange={(event) => handleNumericChange(event.target.value)}
        />
      </div>
      <input
        type="range"
        aria-label={`${label} slider`}
        className="ht-range-input"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => handleNumericChange(event.target.value)}
      />
    </div>
  );
}

function FallbackViewport({ model, reason }: { model: RoomPreviewModel; reason: string }) {
  return (
    <div className="ht-webgl-fallback" role="status">
      <h2>3D Viewport Unavailable</h2>
      <p>{reason}</p>
      <p className="ht-fallback-metrics">
        {model.roomName}: {model.dimensions.width.toFixed(2)} m &times;{" "}
        {model.dimensions.depth.toFixed(2)} m &times; {model.dimensions.ceilingHeight.toFixed(2)} m
        {" "}&middot; Area {model.floorAreaSqMeters.toFixed(2)} m&sup2;
      </p>
    </div>
  );
}

export function RoomPreview() {
  const [dimensions, setDimensions] = useState<RoomDimensionsInput>(DEFAULT_ROOM_DIMENSIONS);
  const [preset, setPreset] = useState<CameraPreset>("iso");
  const [orbit, setOrbit] = useState<OrbitState>(CAMERA_PRESETS.iso);
  const [contextLost, setContextLost] = useState(false);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  const rendererFactory = useMemo(() => createR3FRenderer(false), []);
  const model = useMemo(() => buildRoomPreviewModel(dimensions), [dimensions]);

  const handlePresetClick = (nextPreset: CameraPreset) => {
    setPreset(nextPreset);
    setOrbit(CAMERA_PRESETS[nextPreset]);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragRef.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragRef.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    dragRef.current = { x: event.clientX, y: event.clientY };
    setOrbit((prev) => ({
      ...prev,
      azimuth: prev.azimuth - dx * 0.008,
      polar: clampValue(prev.polar - dy * 0.008, MIN_POLAR, MAX_POLAR),
    }));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    setOrbit((prev) => ({
      ...prev,
      distance: clampValue(prev.distance + event.deltaY * 0.008, MIN_DISTANCE, MAX_DISTANCE),
    }));
  };

  return (
    <section className="ht-preview-shell" aria-label="3D Room Preview">
      <div
        className="ht-canvas-wrap"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
      >
        {contextLost ? (
          <FallbackViewport
            model={model}
            reason="The WebGL rendering context was lost. Reload the page to restore the 3D view."
          />
        ) : (
          <CanvasErrorBoundary
            fallback={
              <FallbackViewport
                model={model}
                reason="WebGL context creation failed in this browser or headless environment."
              />
            }
          >
            {/* Use shadows="percentage" so R3F selects PCFShadowMap (not removed PCFSoftShadowMap). */}
            <Canvas
              shadows="percentage"
              dpr={[1, 2]}
              camera={{ fov: 42, near: 0.1, far: 100, position: [7, 6, 8] }}
              gl={rendererFactory}
              onCreated={({ gl }) => {
                const canvas = gl.domElement;
                canvas.addEventListener("webglcontextlost", (event) => {
                  event.preventDefault();
                  setContextLost(true);
                });
              }}
            >
              <RoomScene model={model} orbit={orbit} />
            </Canvas>
          </CanvasErrorBoundary>
        )}
      </div>

      <aside className="ht-control-panel" aria-label="Room dimensions">
        <div className="ht-panel-heading">
          <div>
            <h2>{model.roomName}</h2>
            <p className="ht-panel-subtitle">{model.projectName}</p>
          </div>
          <span className="ht-provenance-badge">{model.measurementSourceType}</span>
        </div>

        <DimensionControl
          id="room-width-input"
          label="Room Width (m)"
          value={model.dimensions.width}
          min={ROOM_DIMENSION_LIMITS.minWidth}
          max={ROOM_DIMENSION_LIMITS.maxWidth}
          step={0.1}
          onChange={(width) => setDimensions((prev) => ({ ...prev, width }))}
        />
        <DimensionControl
          id="room-depth-input"
          label="Room Depth (m)"
          value={model.dimensions.depth}
          min={ROOM_DIMENSION_LIMITS.minDepth}
          max={ROOM_DIMENSION_LIMITS.maxDepth}
          step={0.1}
          onChange={(depth) => setDimensions((prev) => ({ ...prev, depth }))}
        />
        <DimensionControl
          id="ceiling-height-input"
          label="Ceiling Height (m)"
          value={model.dimensions.ceilingHeight}
          min={ROOM_DIMENSION_LIMITS.minHeight}
          max={ROOM_DIMENSION_LIMITS.maxHeight}
          step={0.05}
          onChange={(ceilingHeight) => setDimensions((prev) => ({ ...prev, ceilingHeight }))}
        />

        <dl className="ht-metrics-grid">
          <div>
            <dt>Floor Area</dt>
            <dd>{model.floorAreaSqMeters.toFixed(2)} m&sup2;</dd>
          </div>
          <div>
            <dt>Perimeter</dt>
            <dd>{model.floorPerimeterMeters.toFixed(2)} m</dd>
          </div>
          <div>
            <dt>Walls</dt>
            <dd>{model.walls.length}</dd>
          </div>
          <div>
            <dt>Openings</dt>
            <dd>{model.openingCount}</dd>
          </div>
        </dl>

        <div className="ht-panel-actions">
          <div className="ht-preset-row" role="group" aria-label="Camera presets">
            {(["iso", "top", "front"] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={preset === item ? "ht-btn ht-btn-active" : "ht-btn"}
                onClick={() => handlePresetClick(item)}
              >
                {item === "iso" ? "Iso" : item === "top" ? "Top" : "Front"}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ht-btn ht-btn-secondary"
            onClick={() => setDimensions(DEFAULT_ROOM_DIMENSIONS)}
          >
            Reset 4.0 &times; 3.0 &times; 2.7 m
          </button>
        </div>

        <p className="ht-panel-note">
          Drag to orbit &middot; Scroll to zoom. Solid walls with inset opening markers.
        </p>
      </aside>
    </section>
  );
}
