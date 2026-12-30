import type { ThreeEvent } from "@react-three/fiber";
import type { SceneObject } from "@hometwin/shared-schemas";
import { useEffect, useMemo } from "react";
import { ExtrudeGeometry, type Group, Shape } from "three";
import {
  buildObjectRenderDescriptor,
  type ExtrudedPolygonDescriptor,
  type ObjectGhostMode,
  type PrimitivePartDescriptor,
  type SelectedSceneEntity,
} from "./sceneModel";

export interface ObjectMeshProps {
  object: SceneObject;
  isSelected?: boolean;
  ghostMode?: ObjectGhostMode;
  /** Optional dimension-fitted glTF/GLB visual preview; owner handles disposal. */
  customGltfGroup?: Group | null;
  onSelect?: (entity: SelectedSceneEntity) => void;
}

function PrimitivePartMesh({ part }: { part: PrimitivePartDescriptor }) {
  return (
    <mesh
      name={part.key}
      position={[part.position[0], part.position[1], part.position[2]]}
      scale={part.scale ? [part.scale[0], part.scale[1], part.scale[2]] : undefined}
      castShadow={part.castShadow}
      receiveShadow={part.receiveShadow}
    >
      {part.kind === "cylinder" ? (
        <cylinderGeometry args={[part.args[0], part.args[1], part.args[2], 24]} />
      ) : (
        <boxGeometry args={[part.args[0], part.args[1], part.args[2]]} />
      )}
      <meshStandardMaterial
        color={part.colorHex}
        emissive={part.emissiveHex}
        emissiveIntensity={part.emissiveIntensity}
        roughness={part.roughness}
        metalness={part.metalness}
        opacity={part.opacity}
        transparent={part.transparent}
        depthWrite={part.depthWrite}
      />
    </mesh>
  );
}

function ExtrudedPolygonMesh({ descriptor }: { descriptor: ExtrudedPolygonDescriptor }) {
  const geometry = useMemo(() => {
    const shape = new Shape();
    const first = descriptor.pointsXZ[0];
    if (first) {
      // Map local { x, z } to shape (x, -z) so rotating -PI/2 around +X extrudes upward along +Y.
      shape.moveTo(first.x, -first.z);
      for (let i = 1; i < descriptor.pointsXZ.length; i++) {
        const pt = descriptor.pointsXZ[i];
        if (pt) {
          shape.lineTo(pt.x, -pt.z);
        }
      }
      shape.closePath();
    }
    return new ExtrudeGeometry(shape, { depth: descriptor.height, bevelEnabled: false });
  }, [descriptor.height, descriptor.pointsXZ]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  return (
    <mesh
      geometry={geometry}
      rotation={[-Math.PI / 2, 0, 0]}
      castShadow={descriptor.castShadow}
      receiveShadow={descriptor.receiveShadow}
    >
      <meshStandardMaterial
        color={descriptor.colorHex}
        emissive={descriptor.emissiveHex}
        emissiveIntensity={descriptor.emissiveIntensity}
        roughness={descriptor.roughness}
        metalness={descriptor.metalness}
        opacity={descriptor.opacity}
        transparent={descriptor.transparent}
        depthWrite={descriptor.depthWrite}
      />
    </mesh>
  );
}

/**
 * Renders any SceneObject across all GeometryType variants, anchored at bottom-center
 * `{ x, y, z }` with clockwise plan rotation `rotation.y = -degToRad(rotationDeg)`.
 */
export function ObjectMesh({
  object,
  isSelected = false,
  ghostMode = "normal",
  customGltfGroup = null,
  onSelect,
}: ObjectMeshProps) {
  const descriptor = useMemo(
    () => buildObjectRenderDescriptor(object, ghostMode, isSelected),
    [object, ghostMode, isSelected],
  );

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (!onSelect) return;
    event.stopPropagation();
    onSelect({ kind: "object", id: object.id });
  };

  return (
    <group
      name={`object-${object.id}`}
      position={[descriptor.position[0], descriptor.position[1], descriptor.position[2]]}
      rotation={[0, descriptor.rotationY, 0]}
      onClick={handleClick}
    >
      {customGltfGroup ? (
        <>
          <primitive object={customGltfGroup} dispose={null} />
          {/* Authoritative domain-bound hitbox kept invisible (raycastable) for selection. */}
          <mesh
            name={`object-bounds-${object.id}`}
            position={[0, descriptor.bounds.centerY, 0]}
            castShadow={false}
            receiveShadow={false}
          >
            <boxGeometry
              args={[
                descriptor.bounds.width,
                descriptor.bounds.height,
                descriptor.bounds.depth,
              ]}
            />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
          </mesh>
        </>
      ) : (
        <>
          {descriptor.parts.map((part) => (
            <PrimitivePartMesh key={part.key} part={part} />
          ))}
          {descriptor.extrudePolygon && (
            <ExtrudedPolygonMesh descriptor={descriptor.extrudePolygon} />
          )}
        </>
      )}
      {isSelected && (
        <mesh position={[0, descriptor.bounds.centerY, 0]}>
          <boxGeometry
            args={[
              descriptor.bounds.width + 0.04,
              descriptor.bounds.height + 0.04,
              descriptor.bounds.depth + 0.04,
            ]}
          />
          <meshBasicMaterial color="#2563eb" wireframe transparent opacity={0.75} />
        </mesh>
      )}
    </group>
  );
}
