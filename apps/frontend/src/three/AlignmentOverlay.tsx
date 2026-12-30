import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry } from "three";
import type { AlignmentLayerData } from "../features/alignment/AlignmentPanel";
import {
  alignmentRotationToRad,
  clampAlignmentOpacity,
} from "../features/alignment/pointCloudModel";

export interface AlignmentOverlayProps {
  /** Local-only alignment reference layer parsed from ASCII `.ply`/`.obj`. */
  layer: AlignmentLayerData | null;
  /** Point tint color hex (defaults to high-contrast HomeTwin accent blue). */
  color?: string;
  /** Point diameter in meters with size attenuation enabled. */
  pointSize?: number;
}

/**
 * Renders a local-only reference point-cloud overlay in Three.js using `<points>`.
 * Disposes the generated `BufferGeometry` cleanly whenever the point array changes or unmounts.
 * Never mutates structural project walls or domain geometry.
 */
export function AlignmentOverlay({
  layer,
  color = "#0284c7",
  pointSize = 0.06,
}: AlignmentOverlayProps) {
  const pointsArray =
    layer?.kind === "point_cloud" && layer.pointCloud && layer.pointCloud.pointCount > 0
      ? layer.pointCloud.points
      : null;

  const geometry = useMemo(() => {
    if (!pointsArray || pointsArray.length < 3) {
      return null;
    }
    const next = new BufferGeometry();
    next.setAttribute("position", new BufferAttribute(pointsArray, 3));
    next.computeBoundingSphere();
    return next;
  }, [pointsArray]);

  useEffect(() => {
    return () => {
      geometry?.dispose();
    };
  }, [geometry]);

  if (!layer || !geometry) {
    return null;
  }

  const { offset, rotationDeg, scale, opacity, visible } = layer.transform;
  const resolvedOpacity = clampAlignmentOpacity(opacity);

  return (
    <points
      name={`alignment-overlay-${layer.id}`}
      geometry={geometry}
      position={[offset.x, offset.y, offset.z]}
      rotation={[0, alignmentRotationToRad(rotationDeg), 0]}
      scale={[scale, scale, scale]}
      visible={visible}
    >
      <pointsMaterial
        color={color}
        size={pointSize}
        sizeAttenuation
        transparent
        opacity={resolvedOpacity}
        depthWrite={false}
      />
    </points>
  );
}
