import type { GeoLocation } from "@hometwin/shared-schemas";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import {
  COMMON_IANA_TIMEZONES,
  computeCompassGeometry,
  computeSunRigPlacement,
  computeSunStudyState,
  DEFAULT_SUN_DISTANCE_METERS,
  formatAzimuthLabel,
  formatCoordinates,
  formatDegrees,
  formatSunVector,
  GEOMETRIC_SHADOW_DISCLAIMER,
  locationToDraft,
  parseLocationDraft,
  SUN_SLIDER_MAX_MINUTES,
  SUN_SLIDER_MIN_MINUTES,
  SUN_SLIDER_STEP_MINUTES,
  SUN_TIME_PRESETS,
  type LocationDraft,
  type SunStudyState,
} from "./sunStudyModel";
import "./SunStudy.css";

export interface SunStudyPanelProps {
  location: GeoLocation | null;
  northAngleDegrees: number;
  date: string;
  minutes: number;
  onDateChange: (date: string) => void;
  onMinutesChange: (minutes: number) => void;
  onLocationChange?: (location: GeoLocation) => void;
  onSunChange?: (state: SunStudyState) => void;
  distanceMeters?: number;
  className?: string;
}

function SunCompassRose({
  northAngleDegrees,
  azimuthDeg,
  isDaylight,
}: {
  northAngleDegrees: number;
  azimuthDeg: number | null;
  isDaylight: boolean;
}) {
  const geom = useMemo(
    () => computeCompassGeometry(northAngleDegrees, azimuthDeg, 120),
    [northAngleDegrees, azimuthDeg],
  );
  const titleText =
    azimuthDeg === null
      ? `Compass rose: True North at ${formatDegrees(northAngleDegrees)} clockwise from plan up.`
      : `Compass rose: True North at ${formatDegrees(northAngleDegrees)}, Sun bearing ${formatAzimuthLabel(azimuthDeg)} (${isDaylight ? "daylight" : "below horizon"}).`;

  return (
    <svg
      className="ht-sun-compass"
      viewBox="0 0 120 120"
      role="img"
      aria-label="Sun bearing compass rose"
      data-north-angle={northAngleDegrees}
      data-sun-azimuth={azimuthDeg ?? ""}
    >
      <title>{titleText}</title>
      <circle cx={geom.center} cy={geom.center} r={geom.outerRadius} className="ht-sun-compass-ring" />
      <line
        x1={geom.center}
        y1={geom.center}
        x2={geom.northTip.x}
        y2={geom.northTip.y}
        className="ht-sun-compass-north-line"
        data-testid="compass-north-arrow"
      />
      {geom.markers.map((marker) => (
        <g key={marker.key}>
          <line
            x1={marker.tickInner.x}
            y1={marker.tickInner.y}
            x2={marker.tickOuter.x}
            y2={marker.tickOuter.y}
            className={
              marker.key === "N"
                ? "ht-sun-compass-tick ht-sun-compass-tick-north"
                : "ht-sun-compass-tick"
            }
          />
          <text
            x={marker.point.x}
            y={marker.point.y}
            className={
              marker.key === "N"
                ? "ht-sun-compass-label ht-sun-compass-label-north"
                : "ht-sun-compass-label"
            }
          >
            {marker.key}
          </text>
        </g>
      ))}
      {geom.sunPoint && (
        <g data-testid="compass-sun-indicator">
          <line
            x1={geom.center}
            y1={geom.center}
            x2={geom.sunPoint.x}
            y2={geom.sunPoint.y}
            className={isDaylight ? "ht-sun-compass-ray" : "ht-sun-compass-ray ht-sun-compass-ray-night"}
          />
          <circle
            cx={geom.sunPoint.x}
            cy={geom.sunPoint.y}
            r={5.5}
            className={isDaylight ? "ht-sun-compass-dot" : "ht-sun-compass-dot ht-sun-compass-dot-night"}
            data-testid="compass-sun-dot"
          />
        </g>
      )}
      <circle cx={geom.center} cy={geom.center} r={2.8} className="ht-sun-compass-origin" />
    </svg>
  );
}

function LocationEditor({
  initialLocation,
  onSave,
  onCancel,
}: {
  initialLocation: GeoLocation | null;
  onSave: (location: GeoLocation) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<LocationDraft>(() => locationToDraft(initialLocation));
  const [error, setError] = useState<string | null>(null);
  const tzListId = useId();
  const latId = useId();
  const lngId = useId();
  const tzId = useId();
  const labelId = useId();

  useEffect(() => {
    setDraft(locationToDraft(initialLocation));
    setError(null);
  }, [initialLocation]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseLocationDraft(draft);
    if (!parsed.location) {
      setError(parsed.error ?? "Invalid location.");
      return;
    }
    setError(null);
    onSave(parsed.location);
  };

  return (
    <form className="ht-sun-section" onSubmit={handleSubmit} aria-label="Project location editor">
      <div className="ht-sun-grid-2">
        <div className="ht-sun-field">
          <label htmlFor={latId}>Latitude</label>
          <input
            id={latId}
            className="ht-sun-input"
            type="number"
            step="0.0001"
            min={-90}
            max={90}
            placeholder="6.848"
            value={draft.latitude}
            onChange={(e) => setDraft((prev) => ({ ...prev, latitude: e.target.value }))}
          />
        </div>
        <div className="ht-sun-field">
          <label htmlFor={lngId}>Longitude</label>
          <input
            id={lngId}
            className="ht-sun-input"
            type="number"
            step="0.0001"
            min={-180}
            max={180}
            placeholder="79.9265"
            value={draft.longitude}
            onChange={(e) => setDraft((prev) => ({ ...prev, longitude: e.target.value }))}
          />
        </div>
      </div>
      <div className="ht-sun-field">
        <label htmlFor={tzId}>IANA Timezone</label>
        <input
          id={tzId}
          list={tzListId}
          className="ht-sun-input"
          type="text"
          placeholder="Asia/Colombo"
          value={draft.ianaTimezone}
          onChange={(e) => setDraft((prev) => ({ ...prev, ianaTimezone: e.target.value }))}
        />
        <datalist id={tzListId}>
          {COMMON_IANA_TIMEZONES.map((tz) => (
            <option key={tz} value={tz} />
          ))}
        </datalist>
      </div>
      <div className="ht-sun-field">
        <label htmlFor={labelId}>Site Label (optional)</label>
        <input
          id={labelId}
          className="ht-sun-input"
          type="text"
          placeholder="Home Backyard"
          value={draft.label}
          onChange={(e) => setDraft((prev) => ({ ...prev, label: e.target.value }))}
        />
      </div>
      {error && (
        <p className="ht-sun-error" role="alert">
          {error}
        </p>
      )}
      <div className="ht-sun-actions">
        <button type="submit" className="ht-btn ht-btn-active">
          Save Location
        </button>
        {onCancel && (
          <button type="button" className="ht-btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/**
 * Sun Study controls: date picker, 05:00–20:00 local time scrubber, plan-aligned SVG compass rose,
 * project coordinate/timezone readout or missing-location editor, and mandatory shadow disclaimer.
 */
export function SunStudyPanel({
  location,
  northAngleDegrees,
  date,
  minutes,
  onDateChange,
  onMinutesChange,
  onLocationChange,
  onSunChange,
  distanceMeters = DEFAULT_SUN_DISTANCE_METERS,
  className,
}: SunStudyPanelProps) {
  const [editingLocation, setEditingLocation] = useState(false);
  const dateInputId = useId();
  const timeRangeId = useId();

  const lat = location?.latitude ?? null;
  const lng = location?.longitude ?? null;
  const tz = location?.ianaTimezone ?? null;
  const locLabel = location?.label;

  const stableLocation = useMemo<GeoLocation | null>(() => {
    if (lat === null || lng === null || tz === null) return null;
    return locLabel !== undefined
      ? { latitude: lat, longitude: lng, ianaTimezone: tz, label: locLabel }
      : { latitude: lat, longitude: lng, ianaTimezone: tz };
  }, [lat, lng, tz, locLabel]);

  const sunState = useMemo(
    () => computeSunStudyState({ location: stableLocation, date, minutes, northAngleDegrees }),
    [stableLocation, date, minutes, northAngleDegrees],
  );

  const placement = useMemo(
    () =>
      sunState.result
        ? computeSunRigPlacement(sunState.result.sunVector3D, sunState.result.isDaylight, {
            elevationDeg: sunState.result.elevationDeg,
            distance: distanceMeters,
          })
        : null,
    [sunState.result, distanceMeters],
  );

  useEffect(() => {
    onSunChange?.(sunState);
  }, [sunState, onSunChange]);

  const badgeClass =
    sunState.status === "missing_location" || sunState.status === "error"
      ? "ht-sun-badge ht-sun-badge-warn"
      : sunState.result?.isDaylight
        ? "ht-sun-badge ht-sun-badge-day"
        : "ht-sun-badge ht-sun-badge-night";
  const badgeLabel =
    sunState.status === "missing_location"
      ? "No Location"
      : sunState.status === "error"
        ? "Error"
        : sunState.result?.isDaylight
          ? "Daylight"
          : "Below Horizon";

  return (
    <section
      className={className ? `ht-sun-panel ${className}` : "ht-sun-panel"}
      aria-label="Sun Study"
    >
      <div className="ht-sun-header">
        <div>
          <h3>Sun &amp; Shadow Study</h3>
          <p className="ht-sun-subtitle">True North offset {formatDegrees(sunState.northAngleDegrees)}</p>
        </div>
        <span className={badgeClass}>{badgeLabel}</span>
      </div>

      <div className="ht-sun-section">
        <div className="ht-sun-field">
          <label htmlFor={dateInputId}>Date</label>
          <input
            id={dateInputId}
            className="ht-sun-input"
            type="date"
            value={date}
            onChange={(e) => onDateChange(e.target.value)}
          />
        </div>
        <div className="ht-sun-field">
          <div className="ht-sun-label-row">
            <label htmlFor={timeRangeId}>Local Time</label>
            <span className="ht-sun-time-value" data-testid="sun-local-time">
              {sunState.localTimeLabel}
            </span>
          </div>
          <input
            id={timeRangeId}
            className="ht-sun-range"
            type="range"
            min={SUN_SLIDER_MIN_MINUTES}
            max={SUN_SLIDER_MAX_MINUTES}
            step={SUN_SLIDER_STEP_MINUTES}
            value={sunState.minutes}
            onChange={(e) => onMinutesChange(Number(e.target.value))}
          />
          <div className="ht-sun-range-ticks" aria-hidden="true">
            <span>05:00</span>
            <span>12:30</span>
            <span>20:00</span>
          </div>
        </div>
        <div className="ht-sun-presets" role="group" aria-label="Time of day presets">
          {SUN_TIME_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className={sunState.minutes === preset.minutes ? "ht-btn ht-btn-active" : "ht-btn"}
              onClick={() => onMinutesChange(preset.minutes)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ht-sun-section">
        <div className="ht-sun-compass-row">
          <SunCompassRose
            northAngleDegrees={sunState.northAngleDegrees}
            azimuthDeg={sunState.result?.azimuthDeg ?? null}
            isDaylight={sunState.result?.isDaylight ?? false}
          />
          <dl className="ht-sun-metrics">
            <div className="ht-sun-metric">
              <dt>Azimuth</dt>
              <dd data-testid="sun-azimuth">
                {sunState.result ? formatAzimuthLabel(sunState.result.azimuthDeg) : "—"}
              </dd>
            </div>
            <div className="ht-sun-metric">
              <dt>Elevation</dt>
              <dd data-testid="sun-elevation">
                {sunState.result ? formatDegrees(sunState.result.elevationDeg) : "—"}
              </dd>
            </div>
          </dl>
        </div>
        {sunState.result && placement && (
          <p
            className="ht-sun-vector-readout"
            data-testid="sun-vector-readout"
            data-sun-vector={formatSunVector(sunState.result.sunVector3D)}
            data-light-intensity={placement.lightIntensity}
          >
            vec {formatSunVector(sunState.result.sunVector3D)} &middot; light (
            {placement.lightPosition.map((v) => v.toFixed(1)).join(", ")}) m
          </p>
        )}
      </div>

      <div className="ht-sun-section">
        {sunState.status === "missing_location" && (
          <div className="ht-sun-prompt" role="alert">
            <strong>Location required:</strong> {sunState.errorMessage}
          </div>
        )}
        {sunState.status === "error" && (
          <p className="ht-sun-error" role="alert">
            {sunState.errorCode ? `${sunState.errorCode}: ` : ""}
            {sunState.errorMessage}
          </p>
        )}
        {stableLocation && !editingLocation && (
          <div className="ht-sun-location-card">
            <div className="ht-sun-location-header">
              <strong>{stableLocation.label ?? "Project Location"}</strong>
              {onLocationChange && (
                <button type="button" className="ht-btn" onClick={() => setEditingLocation(true)}>
                  Edit
                </button>
              )}
            </div>
            <span>{formatCoordinates(stableLocation)}</span>
            <span>Timezone: {stableLocation.ianaTimezone}</span>
          </div>
        )}
        {onLocationChange && (!stableLocation || editingLocation) && (
          <LocationEditor
            initialLocation={stableLocation}
            onSave={(next) => {
              setEditingLocation(false);
              onLocationChange(next);
            }}
            onCancel={stableLocation ? () => setEditingLocation(false) : undefined}
          />
        )}
      </div>

      <aside className="ht-sun-disclaimer" role="note" aria-label="Shadow preview disclaimer">
        <strong>Geometric Shadow Preview Only</strong>
        {GEOMETRIC_SHADOW_DISCLAIMER}
      </aside>
    </section>
  );
}
