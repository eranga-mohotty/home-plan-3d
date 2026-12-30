import { type ChangeEvent, useEffect, useId, useRef, useState } from "react";
import {
  ALIGNMENT_LIMITS,
  ALIGNMENT_NOTICE_TEXT,
  createDefaultAlignmentTransform,
  formatBoundsSize,
  formatFileSize,
  formatOpacityPercent,
  parseNumericInput,
  parsePointCloudFile,
  updateAlignmentTransform,
  validateReferencePhotoFile,
  type AlignmentReferenceKind,
  type AlignmentTransform,
  type AlignmentTransformState,
  type ParsedPointCloud,
  type ReferencePhotoFormat,
} from "./pointCloudModel";
import "./Alignment.css";

export interface AlignmentLayerData {
  id: string;
  fileName: string;
  kind: AlignmentReferenceKind;
  formatLabel: string;
  sizeBytes: number;
  pointCloud?: ParsedPointCloud;
  photoFormat?: ReferencePhotoFormat;
  photoObjectUrl?: string;
  transform: AlignmentTransformState;
}

export interface AlignmentPanelProps {
  layer: AlignmentLayerData | null;
  onLayerChange: (layer: AlignmentLayerData | null) => void;
  onClear?: () => void;
  className?: string;
}

function revokeObjectUrlIfPresent(url: string | null): void {
  if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

/**
 * Local-only reference alignment panel for ASCII `.ply`/`.obj` point clouds and reference photos.
 * Controls overlay placement and visibility without ever mutating project walls automatically.
 */
export function AlignmentPanel({
  layer,
  onLayerChange,
  onClear,
  className,
}: AlignmentPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const ownedPhotoUrlRef = useRef<string | null>(null);
  const layerSeqRef = useRef(0);

  const cloudInputId = useId();
  const photoInputId = useId();
  const visibleId = useId();
  const opacityId = useId();
  const offsetXId = useId();
  const offsetYId = useId();
  const offsetZId = useId();
  const rotationId = useId();
  const scaleId = useId();

  useEffect(() => {
    return () => {
      revokeObjectUrlIfPresent(ownedPhotoUrlRef.current);
      ownedPhotoUrlRef.current = null;
    };
  }, []);

  const releaseOwnedPhotoUrl = () => {
    revokeObjectUrlIfPresent(ownedPhotoUrlRef.current);
    ownedPhotoUrlRef.current = null;
  };

  const handlePointCloudUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setError(null);
    setIsLoading(true);
    try {
      const result = await parsePointCloudFile(file);
      if (!result.ok) {
        setError(`${result.code}: ${result.error}`);
        return;
      }
      releaseOwnedPhotoUrl();
      layerSeqRef.current += 1;
      onLayerChange({
        id: `align-cloud-${layerSeqRef.current}`,
        fileName: file.name,
        kind: "point_cloud",
        formatLabel: result.cloud.format,
        sizeBytes: file.size,
        pointCloud: result.cloud,
        transform: createDefaultAlignmentTransform(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to read point-cloud file.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handlePhotoUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setError(null);
    setIsLoading(true);
    try {
      const result = await validateReferencePhotoFile(file);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      releaseOwnedPhotoUrl();
      const objectUrl =
        typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(file)
          : undefined;
      if (objectUrl) {
        ownedPhotoUrlRef.current = objectUrl;
      }
      layerSeqRef.current += 1;
      onLayerChange({
        id: `align-photo-${layerSeqRef.current}`,
        fileName: file.name,
        kind: "photo",
        formatLabel: result.format,
        sizeBytes: result.sizeBytes,
        photoFormat: result.format,
        ...(objectUrl ? { photoObjectUrl: objectUrl } : {}),
        transform: createDefaultAlignmentTransform(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to read reference photo.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const applyTransformPatch = (patch: Partial<AlignmentTransform>) => {
    if (!layer) return;
    onLayerChange({
      ...layer,
      transform: updateAlignmentTransform(layer.transform, patch),
    });
  };

  const handleClear = () => {
    releaseOwnedPhotoUrl();
    setError(null);
    onLayerChange(null);
    onClear?.();
  };

  const handleResetTransform = () => {
    if (!layer) return;
    onLayerChange({
      ...layer,
      transform: createDefaultAlignmentTransform(),
    });
  };

  return (
    <section
      className={className ? `ht-align-panel ${className}` : "ht-align-panel"}
      aria-label="Alignment Reference Layer"
    >
      <div className="ht-align-header">
        <div>
          <h3>Alignment References</h3>
          <p className="ht-align-subtitle">Local-only ASCII point cloud or photo overlay</p>
        </div>
        {layer && (
          <span className="ht-align-badge" data-testid="alignment-verification-badge">
            Unverified
          </span>
        )}
      </div>

      <aside className="ht-align-notice" role="note" aria-label="Alignment safety notice">
        <strong>Manual Verification Required</strong>
        {ALIGNMENT_NOTICE_TEXT}
      </aside>

      <div className="ht-align-section">
        <div className="ht-align-field">
          <label htmlFor={cloudInputId}>Point Cloud (.ply / .obj, ASCII)</label>
          <input
            id={cloudInputId}
            className="ht-align-file-input"
            type="file"
            accept=".ply,.obj"
            disabled={isLoading}
            onChange={(e) => {
              void handlePointCloudUpload(e);
            }}
          />
        </div>
        <div className="ht-align-field">
          <label htmlFor={photoInputId}>Reference Photo (PNG / JPEG / WebP)</label>
          <input
            id={photoInputId}
            className="ht-align-file-input"
            type="file"
            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
            disabled={isLoading}
            onChange={(e) => {
              void handlePhotoUpload(e);
            }}
          />
        </div>
        {isLoading && <p className="ht-align-subtitle">Parsing reference file locally…</p>}
        {error && (
          <p className="ht-align-error" role="alert">
            {error}
          </p>
        )}
      </div>

      {layer && (
        <>
          <div className="ht-align-section">
            <div className="ht-align-meta-card" data-testid="alignment-layer-summary">
              <div className="ht-align-meta-title">
                <strong title={layer.fileName}>{layer.fileName}</strong>
                <span className="ht-align-format-tag">{layer.formatLabel}</span>
              </div>
              <span>Size: {formatFileSize(layer.sizeBytes)}</span>
              {layer.pointCloud && (
                <>
                  <span data-testid="alignment-point-count">
                    Vertices: {layer.pointCloud.pointCount.toLocaleString()}
                  </span>
                  <span>Bounds: {formatBoundsSize(layer.pointCloud.bounds.size)}</span>
                </>
              )}
              <span>
                Status: {layer.transform.verifiedByUser ? "Verified" : "Unverified reference"}
              </span>
            </div>

            {layer.kind === "photo" && layer.photoObjectUrl && layer.transform.visible && (
              <div className="ht-align-preview-frame">
                <img
                  src={layer.photoObjectUrl}
                  alt={`Reference photo ${layer.fileName}`}
                  className="ht-align-preview-img"
                  style={{ opacity: layer.transform.opacity }}
                />
              </div>
            )}

            {layer.pointCloud && layer.pointCloud.warnings.length > 0 && (
              <ul className="ht-align-warnings" aria-label="Point cloud warnings">
                {layer.pointCloud.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="ht-align-section">
            <div className="ht-align-toggle-row">
              <label htmlFor={visibleId} className="ht-align-checkbox-label">
                <input
                  id={visibleId}
                  type="checkbox"
                  checked={layer.transform.visible}
                  onChange={(e) => applyTransformPatch({ visible: e.target.checked })}
                />
                Show Overlay
              </label>
              <span className="ht-align-value" data-testid="alignment-visibility-state">
                {layer.transform.visible ? "Visible" : "Hidden"}
              </span>
            </div>

            <div className="ht-align-field">
              <div className="ht-align-label-row">
                <label htmlFor={opacityId}>Opacity</label>
                <span className="ht-align-value" data-testid="alignment-opacity-value">
                  {formatOpacityPercent(layer.transform.opacity)}
                </span>
              </div>
              <input
                id={opacityId}
                className="ht-align-range"
                type="range"
                min={ALIGNMENT_LIMITS.minOpacity}
                max={ALIGNMENT_LIMITS.maxOpacity}
                step={0.05}
                value={layer.transform.opacity}
                onChange={(e) =>
                  applyTransformPatch({
                    opacity: parseNumericInput(e.target.value, layer.transform.opacity),
                  })
                }
              />
            </div>

            <div className="ht-align-grid-3">
              <div className="ht-align-field">
                <label htmlFor={offsetXId}>Offset X (m)</label>
                <input
                  id={offsetXId}
                  className="ht-align-input"
                  type="number"
                  step="0.1"
                  value={layer.transform.offset.x}
                  onChange={(e) =>
                    applyTransformPatch({
                      offset: {
                        ...layer.transform.offset,
                        x: parseNumericInput(e.target.value, layer.transform.offset.x),
                      },
                    })
                  }
                />
              </div>
              <div className="ht-align-field">
                <label htmlFor={offsetYId}>Offset Y (m)</label>
                <input
                  id={offsetYId}
                  className="ht-align-input"
                  type="number"
                  step="0.1"
                  value={layer.transform.offset.y}
                  onChange={(e) =>
                    applyTransformPatch({
                      offset: {
                        ...layer.transform.offset,
                        y: parseNumericInput(e.target.value, layer.transform.offset.y),
                      },
                    })
                  }
                />
              </div>
              <div className="ht-align-field">
                <label htmlFor={offsetZId}>Offset Z (m)</label>
                <input
                  id={offsetZId}
                  className="ht-align-input"
                  type="number"
                  step="0.1"
                  value={layer.transform.offset.z}
                  onChange={(e) =>
                    applyTransformPatch({
                      offset: {
                        ...layer.transform.offset,
                        z: parseNumericInput(e.target.value, layer.transform.offset.z),
                      },
                    })
                  }
                />
              </div>
            </div>

            <div className="ht-align-grid-2">
              <div className="ht-align-field">
                <label htmlFor={rotationId}>Rotation (°)</label>
                <input
                  id={rotationId}
                  className="ht-align-input"
                  type="number"
                  step="1"
                  min={ALIGNMENT_LIMITS.minRotationDeg}
                  max={ALIGNMENT_LIMITS.maxRotationDeg}
                  value={layer.transform.rotationDeg}
                  onChange={(e) =>
                    applyTransformPatch({
                      rotationDeg: parseNumericInput(e.target.value, layer.transform.rotationDeg),
                    })
                  }
                />
              </div>
              <div className="ht-align-field">
                <label htmlFor={scaleId}>Scale</label>
                <input
                  id={scaleId}
                  className="ht-align-input"
                  type="number"
                  step="0.05"
                  min={ALIGNMENT_LIMITS.minScale}
                  max={ALIGNMENT_LIMITS.maxScale}
                  value={layer.transform.scale}
                  onChange={(e) =>
                    applyTransformPatch({
                      scale: parseNumericInput(e.target.value, layer.transform.scale),
                    })
                  }
                />
              </div>
            </div>

            <div className="ht-align-actions">
              <button type="button" className="ht-align-btn" onClick={handleResetTransform}>
                Reset Transform
              </button>
              <button
                type="button"
                className="ht-align-btn ht-align-btn-danger"
                onClick={handleClear}
              >
                Clear Reference
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
