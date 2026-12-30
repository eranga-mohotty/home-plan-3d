import type { ThreeEvent } from "@react-three/fiber";
import type { WallOpeningFrame } from "@hometwin/geometry-core";
import type { Wall } from "@hometwin/shared-schemas";
import { useMemo } from "react";
import {
  buildSceneWallViewModel,
  getWallSurfaceStyle,
  type SelectedSceneEntity,
} from "./sceneModel";

export interface WallMeshProps {
  wall: Wall;
  floorElevation: number;
  isSelected?: boolean;
  showProvenanceTint?: boolean;
  onSelect?: (entity: SelectedSceneEntity) => void;
}

function OpeningFixture({ frame }: { frame: WallOpeningFrame }) {
  const frameThick = Math.min(0.045, Math.min(frame.width, frame.height) * 0.1);
  const frameDepth = frame.depth * 0.92;
  const innerW = Math.max(0.02, frame.width - 2 * frameThick);
  const innerH = Math.max(0.02, frame.height - (frame.type === "window" ? 2 * frameThick : frameThick));
  const frameColor = frame.type === "door" ? "#6b4f35" : "#475569";

  const showGlass = frame.type === "window" || frame.type === "sliding_door";
  const showDoorLeaf = frame.type === "door";
  const showBottomRail = frame.type === "window";

  return (
    <group position={[frame.centerX, frame.centerY, 0]}>
      {/* Jambs and head trim strictly inside the real wall cutout to prevent z-fighting. */}
      <mesh position={[-frame.width / 2 + frameThick / 2, 0, 0]} castShadow receiveShadow>
        <boxGeometry args={[frameThick, frame.height, frameDepth]} />
        <meshStandardMaterial color={frameColor} roughness={0.68} metalness={0.08} />
      </mesh>
      <mesh position={[frame.width / 2 - frameThick / 2, 0, 0]} castShadow receiveShadow>
        <boxGeometry args={[frameThick, frame.height, frameDepth]} />
        <meshStandardMaterial color={frameColor} roughness={0.68} metalness={0.08} />
      </mesh>
      <mesh position={[0, frame.height / 2 - frameThick / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[innerW, frameThick, frameDepth]} />
        <meshStandardMaterial color={frameColor} roughness={0.68} metalness={0.08} />
      </mesh>
      {showBottomRail && (
        <mesh position={[0, -frame.height / 2 + frameThick / 2, 0]} castShadow receiveShadow>
          <boxGeometry args={[innerW, frameThick, frameDepth]} />
          <meshStandardMaterial color={frameColor} roughness={0.68} metalness={0.08} />
        </mesh>
      )}
      {frame.type === "sliding_door" && (
        <mesh position={[0, -frameThick / 2, 0]} castShadow receiveShadow>
          <boxGeometry args={[frameThick * 0.8, innerH, frameDepth * 0.45]} />
          <meshStandardMaterial color={frameColor} roughness={0.55} metalness={0.18} />
        </mesh>
      )}
      {showGlass && (
        <mesh position={[0, showBottomRail ? 0 : -frameThick / 2, 0]}>
          <boxGeometry args={[innerW, innerH, Math.max(0.012, frame.depth * 0.12)]} />
          <meshStandardMaterial
            color="#7eb5dc"
            roughness={0.12}
            metalness={0.08}
            transparent
            opacity={0.34}
            depthWrite={false}
          />
        </mesh>
      )}
      {showDoorLeaf && (
        <mesh position={[0, -frameThick / 2, 0]} castShadow receiveShadow>
          <boxGeometry args={[innerW, innerH, Math.max(0.025, frame.depth * 0.28)]} />
          <meshStandardMaterial color="#9e734c" roughness={0.66} metalness={0.04} />
        </mesh>
      )}
    </group>
  );
}

/**
 * Renders a wall from deterministic segments computed by `@hometwin/geometry-core`
 * `buildWallSegments`, producing real open holes for doors, windows, and archways.
 */
export function WallMesh({
  wall,
  floorElevation,
  isSelected = false,
  showProvenanceTint = true,
  onSelect,
}: WallMeshProps) {
  const viewModel = useMemo(
    () => buildSceneWallViewModel(wall, floorElevation),
    [wall, floorElevation],
  );
  const surface = getWallSurfaceStyle(wall, isSelected, showProvenanceTint);

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (!onSelect) return;
    event.stopPropagation();
    onSelect({ kind: "wall", id: wall.id });
  };

  return (
    <group
      name={`wall-${wall.id}`}
      position={[viewModel.origin.x, viewModel.origin.y, viewModel.origin.z]}
      rotation={[0, viewModel.rotationY, 0]}
      onClick={handleClick}
    >
      {viewModel.segments.map((segment, index) => (
        <mesh
          key={`${wall.id}-${segment.kind}-${index}`}
          position={[segment.centerX, segment.centerY, 0]}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[segment.width, segment.height, segment.depth]} />
          <meshStandardMaterial
            color={surface.color}
            emissive={surface.emissive}
            emissiveIntensity={surface.emissiveIntensity}
            roughness={0.86}
            metalness={0.02}
          />
        </mesh>
      ))}
      {viewModel.openingFrames.map((frame) => (
        <OpeningFixture key={frame.openingId} frame={frame} />
      ))}
    </group>
  );
}
