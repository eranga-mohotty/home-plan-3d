import type { Point2D, Point3D } from "@hometwin/shared-schemas";
import { useEffect, useMemo, useRef } from "react";
import { type DirectionalLight, Object3D } from "three";
import {
  computeSunRigPlacement,
  DEFAULT_SUN_DISTANCE_METERS,
} from "../features/sun-study/sunStudyModel";

export interface SunRigProps {
  /** Unit vector pointing from the scene target toward the sun (+X Right, +Y Up, +Z Down). */
  sunVector3D: Point3D;
  /** True when the sun elevation is above the horizon (> 0°). */
  isDaylight: boolean;
  /** Optional solar elevation in degrees used for smooth intensity and warmth ramp. */
  elevationDeg?: number;
  /** Distance in meters from the target to the directional light and marker orb. Defaults to 25 m. */
  distance?: number;
  /** Plan XZ target point the directional shadow light aims toward. */
  targetXZ?: Point2D;
  /** Vertical elevation of the directional shadow light target. */
  targetY?: number;
  /** Half-width of the orthographic shadow frustum in meters. */
  shadowHalfExtent?: number;
  /** Shadow map resolution (square). Defaults to 2048. */
  shadowMapSize?: number;
  /** Disable shadow casting (e.g., for fallback performance modes). */
  disableShadows?: boolean;
  /** Show an emissive sun-direction indicator orb when daylight. Defaults to true. */
  showSunMarker?: boolean;
  /** Emit gentle day/night ambient dimming alongside the directional light. Defaults to true. */
  includeAmbient?: boolean;
}

/**
 * Plan-aligned solar lighting rig for R3F scenes.
 * Relies on `<Canvas shadows="percentage">` (Three.js r186+ `PCFShadowMap`),
 * uses standard PBR materials only, and dims cleanly to zero intensity below the horizon.
 */
export function SunRig({
  sunVector3D,
  isDaylight,
  elevationDeg,
  distance = DEFAULT_SUN_DISTANCE_METERS,
  targetXZ,
  targetY = 0,
  shadowHalfExtent = 18,
  shadowMapSize = 2048,
  disableShadows = false,
  showSunMarker = true,
  includeAmbient = true,
}: SunRigProps) {
  const lightRef = useRef<DirectionalLight | null>(null);
  const targetObject = useMemo(() => new Object3D(), []);

  const placement = useMemo(
    () =>
      computeSunRigPlacement(sunVector3D, isDaylight, {
        elevationDeg,
        distance,
        targetXZ,
        targetY,
        shadowHalfExtent,
      }),
    [sunVector3D, isDaylight, elevationDeg, distance, targetXZ, targetY, shadowHalfExtent],
  );

  const shadowMapSizeTuple = useMemo<[number, number]>(
    () => [shadowMapSize, shadowMapSize],
    [shadowMapSize],
  );

  useEffect(() => {
    targetObject.position.set(
      placement.targetPosition[0],
      placement.targetPosition[1],
      placement.targetPosition[2],
    );
    targetObject.updateMatrixWorld();
    const light = lightRef.current;
    if (light) {
      light.shadow.camera.updateProjectionMatrix();
    }
  }, [placement.targetPosition, placement.shadowHalfExtent, placement.shadowCameraFar, targetObject]);

  return (
    <group name="sun-rig">
      {includeAmbient && (
        <ambientLight
          name="sun-rig-ambient"
          color={placement.ambientColor}
          intensity={placement.ambientIntensity}
        />
      )}

      <primitive object={targetObject} name="sun-rig-target" />

      <directionalLight
        ref={lightRef}
        name="sun-rig-directional"
        target={targetObject}
        position={[placement.lightPosition[0], placement.lightPosition[1], placement.lightPosition[2]]}
        color={placement.lightColor}
        intensity={placement.lightIntensity}
        castShadow={!disableShadows && placement.isDaylight}
        shadow-mapSize={shadowMapSizeTuple}
        shadow-camera-near={0.5}
        shadow-camera-far={placement.shadowCameraFar}
        shadow-camera-left={-placement.shadowHalfExtent}
        shadow-camera-right={placement.shadowHalfExtent}
        shadow-camera-top={placement.shadowHalfExtent}
        shadow-camera-bottom={-placement.shadowHalfExtent}
        shadow-bias={-0.0004}
        shadow-normalBias={0.025}
      />

      {showSunMarker && placement.isDaylight && (
        <mesh
          name="sun-rig-marker"
          position={[placement.markerPosition[0], placement.markerPosition[1], placement.markerPosition[2]]}
          castShadow={false}
          receiveShadow={false}
        >
          <sphereGeometry args={[0.85, 16, 16]} />
          <meshStandardMaterial
            color="#fde047"
            emissive="#f59e0b"
            emissiveIntensity={1.6}
            roughness={0.2}
            metalness={0}
          />
        </mesh>
      )}
    </group>
  );
}
