import { Canvas, type ThreeEvent, useThree } from "@react-three/fiber";
import type { RoomArea, SceneObject } from "@hometwin/shared-schemas";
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
import type { LoadedGlbModel } from "./gltfAssetSupport";
import { ObjectMesh } from "./ObjectMesh";
import {
  type CameraPreset,
  clampOrbitState,
  computeOrbitCameraPosition,
  computeSceneBounds,
  getRoomFloorColor,
  type OrbitState,
  presetToOrbitState,
  type SceneBoundsSummary,
  type SceneFloorModel,
  type SelectedSceneEntity,
} from "./sceneModel";
import { WallMesh } from "./WallMesh";

export interface SceneRootProps {
  floor: SceneFloorModel;
  selectedEntity: SelectedSceneEntity | null;
  onSelectEntity?: (entity: SelectedSceneEntity | null) => void;
  preferWebGPU?: boolean;
  ghostObjects?: {
    existing: SceneObject[];
    proposed: SceneObject[];
  };
  sunSlot?: ReactNode;
  alignmentSlot?: ReactNode;
  customGltfModels?: Readonly<Record<string, LoadedGlbModel>>;
  disableShadows?: boolean;
  showProvenanceTint?: boolean;
  className?: string;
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
    const [cx, cy, cz] = computeOrbitCameraPosition(target, orbit);
    camera.position.set(cx, cy, cz);
    camera.lookAt(target[0], target[1], target[2]);
    camera.updateProjectionMatrix();
  }, [camera, orbit, target]);

  return null;
}

function RoomFloorPolygon({
  room,
  elevation,
  isSelected,
  onSelect,
}: {
  room: RoomArea;
  elevation: number;
  isSelected: boolean;
  onSelect?: (entity: SelectedSceneEntity) => void;
}) {
  const geometry = useMemo(() => {
    const shape = new Shape();
    const first = room.boundary[0];
    if (first) {
      // Map world { x, z } to shape (x, -z) so rotating -PI/2 around +X restores { x, 0, z }.
      shape.moveTo(first.x, -first.z);
      for (let i = 1; i < room.boundary.length; i++) {
        const pt = room.boundary[i];
        if (pt) {
          shape.lineTo(pt.x, -pt.z);
        }
      }
      shape.closePath();
    }
    return new ShapeGeometry(shape);
  }, [room.boundary]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const color = isSelected ? "#bfdbfe" : getRoomFloorColor(room.category, room.isOutdoor);
  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (!onSelect) return;
    event.stopPropagation();
    onSelect({ kind: "room", id: room.id });
  };

  return (
    <mesh
      name={`room-${room.id}`}
      geometry={geometry}
      position={[0, elevation, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      receiveShadow
      onClick={handleClick}
    >
      <meshStandardMaterial
        color={color}
        emissive={isSelected ? "#2563eb" : "#000000"}
        emissiveIntensity={isSelected ? 0.14 : 0}
        roughness={0.88}
        metalness={0.02}
        side={DoubleSide}
      />
    </mesh>
  );
}

function SceneContents({
  floor,
  bounds,
  orbit,
  selectedEntity,
  onSelectEntity,
  ghostObjects,
  sunSlot,
  alignmentSlot,
  customGltfModels,
  disableShadows,
  showProvenanceTint,
}: Omit<SceneRootProps, "preferWebGPU" | "className"> & {
  bounds: SceneBoundsSummary;
  orbit: OrbitState;
}) {
  const target: readonly [number, number, number] = useMemo(
    () => [
      bounds.centerXZ.x,
      bounds.floorElevation + bounds.maxHeight * 0.35,
      bounds.centerXZ.z,
    ],
    [bounds.centerXZ.x, bounds.centerXZ.z, bounds.floorElevation, bounds.maxHeight],
  );

  const groundSpan = Math.max(60, bounds.gridSize * 3);
  const shadowExtent = bounds.shadowHalfExtent;

  return (
    <>
      <color attach="background" args={["#e8edf2"]} />
      <OrbitCameraRig target={target} orbit={orbit} />
      {sunSlot ?? (
        <>
          <ambientLight intensity={0.45} />
          <hemisphereLight args={["#f7fafc", "#cbd5e1", 0.55]} />
          <directionalLight
            position={[bounds.centerXZ.x + shadowExtent, shadowExtent * 1.15, bounds.centerXZ.z + shadowExtent * 0.85]}
            intensity={1.25}
            castShadow={!disableShadows}
            shadow-mapSize-width={2048}
            shadow-mapSize-height={2048}
            shadow-camera-near={1}
            shadow-camera-far={Math.max(60, shadowExtent * 6)}
            shadow-camera-left={-shadowExtent}
            shadow-camera-right={shadowExtent}
            shadow-camera-top={shadowExtent}
            shadow-camera-bottom={-shadowExtent}
            shadow-bias={-0.0005}
          />
        </>
      )}

      <mesh
        position={[bounds.centerXZ.x, bounds.floorElevation - 0.004, bounds.centerXZ.z]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
        onClick={(event) => {
          event.stopPropagation();
          onSelectEntity?.(null);
        }}
      >
        <planeGeometry args={[groundSpan, groundSpan]} />
        <meshStandardMaterial color="#dce3ea" roughness={0.95} metalness={0} />
      </mesh>
      <gridHelper
        args={[bounds.gridSize, bounds.gridSize, "#94a3b8", "#cbd5e1"]}
        position={[bounds.centerXZ.x, bounds.floorElevation - 0.002, bounds.centerXZ.z]}
      />

      {floor.rooms.map((room, index) => (
        <RoomFloorPolygon
          key={room.id}
          room={room}
          elevation={bounds.floorElevation + index * 0.0005}
          isSelected={selectedEntity?.kind === "room" && selectedEntity.id === room.id}
          onSelect={onSelectEntity}
        />
      ))}

      {floor.walls.map((wall) => (
        <WallMesh
          key={wall.id}
          wall={wall}
          floorElevation={bounds.floorElevation}
          isSelected={selectedEntity?.kind === "wall" && selectedEntity.id === wall.id}
          showProvenanceTint={showProvenanceTint}
          onSelect={onSelectEntity}
        />
      ))}

      {floor.objects.map((object) => (
        <ObjectMesh
          key={object.id}
          object={object}
          isSelected={selectedEntity?.kind === "object" && selectedEntity.id === object.id}
          ghostMode="normal"
          customGltfGroup={customGltfModels?.[object.id]?.group ?? null}
          onSelect={onSelectEntity}
        />
      ))}

      {ghostObjects?.existing.map((object) => (
        <ObjectMesh
          key={`ghost-existing-${object.id}`}
          object={object}
          ghostMode="existing"
        />
      ))}
      {ghostObjects?.proposed.map((object) => (
        <ObjectMesh
          key={`ghost-proposed-${object.id}`}
          object={object}
          isSelected={selectedEntity?.kind === "object" && selectedEntity.id === object.id}
          ghostMode="proposed"
          onSelect={onSelectEntity}
        />
      ))}
      {alignmentSlot}
    </>
  );
}

function SceneFallback({ floor, reason }: { floor: SceneFloorModel; reason: string }) {
  return (
    <div className="ht-webgl-fallback" role="status">
      <h2>3D Viewport Unavailable</h2>
      <p>{reason}</p>
      <p className="ht-fallback-metrics">
        {floor.floor.name}: {floor.rooms.length} room(s) &middot; {floor.walls.length} wall(s)
        {" "}&middot; {floor.objects.length} object(s)
      </p>
    </div>
  );
}

/**
 * Synchronized R3F 3D viewport wrapper rendering floor polygons, segmented walls,
 * parametric scene objects, ghost comparisons, and an optional Phase 5 sun rig slot.
 */
export function SceneRoot({
  floor,
  selectedEntity,
  onSelectEntity,
  preferWebGPU = false,
  ghostObjects,
  sunSlot,
  alignmentSlot,
  customGltfModels,
  disableShadows = false,
  showProvenanceTint = true,
  className,
}: SceneRootProps) {
  const extraObjects = useMemo(
    () => [...(ghostObjects?.existing ?? []), ...(ghostObjects?.proposed ?? [])],
    [ghostObjects],
  );
  const bounds = useMemo(() => computeSceneBounds(floor, extraObjects), [floor, extraObjects]);
  const [preset, setPreset] = useState<CameraPreset>("iso");
  const [orbit, setOrbit] = useState<OrbitState>(() =>
    presetToOrbitState("iso", bounds.suggestedDistance),
  );
  const [contextLost, setContextLost] = useState(false);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const rendererFactory = useMemo(() => createR3FRenderer(preferWebGPU), [preferWebGPU]);

  useEffect(() => {
    setContextLost(false);
  }, [preferWebGPU]);

  const handlePresetClick = (nextPreset: CameraPreset) => {
    setPreset(nextPreset);
    setOrbit(presetToOrbitState(nextPreset, bounds.suggestedDistance));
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
    setOrbit((prev) =>
      clampOrbitState({
        azimuth: prev.azimuth - dx * 0.008,
        polar: prev.polar - dy * 0.008,
        distance: prev.distance,
      }),
    );
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    setOrbit((prev) =>
      clampOrbitState({
        ...prev,
        distance: prev.distance + event.deltaY * 0.012,
      }),
    );
  };

  return (
    <div className={className ? `ht-scene-root ${className}` : "ht-scene-root"}>
      <div
        className="ht-canvas-wrap"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
      >
        {contextLost ? (
          <SceneFallback
            floor={floor}
            reason="The WebGL rendering context was lost. Reload to restore the 3D view."
          />
        ) : (
          <CanvasErrorBoundary
            fallback={
              <SceneFallback
                floor={floor}
                reason="WebGL context creation failed in this browser or headless environment."
              />
            }
          >
            {/* shadows="percentage" selects PCFShadowMap (PCFSoftShadowMap was removed in Three r186+). */}
            <Canvas
              key={preferWebGPU ? "webgpu" : "webgl"}
              shadows={disableShadows ? false : "percentage"}
              dpr={[1, 2]}
              camera={{ fov: 42, near: 0.1, far: 200, position: [10, 8, 12] }}
              gl={rendererFactory}
              onPointerMissed={() => onSelectEntity?.(null)}
              onCreated={({ gl }) => {
                gl.domElement.addEventListener("webglcontextlost", (event) => {
                  event.preventDefault();
                  setContextLost(true);
                });
              }}
            >
              <SceneContents
                floor={floor}
                bounds={bounds}
                orbit={orbit}
                selectedEntity={selectedEntity}
                onSelectEntity={onSelectEntity}
                ghostObjects={ghostObjects}
                sunSlot={sunSlot}
                alignmentSlot={alignmentSlot}
                customGltfModels={customGltfModels}
                disableShadows={disableShadows}
                showProvenanceTint={showProvenanceTint}
              />
            </Canvas>
          </CanvasErrorBoundary>
        )}
      </div>

      <div className="ht-scene-presets" role="group" aria-label="3D camera presets">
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
    </div>
  );
}
