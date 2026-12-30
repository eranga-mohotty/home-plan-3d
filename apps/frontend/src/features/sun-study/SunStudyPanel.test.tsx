/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { GeoLocation } from "@hometwin/shared-schemas";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeSunRigPlacement,
  DEFAULT_SUN_STUDY_DATE,
  GEOMETRIC_SHADOW_DISCLAIMER,
  type SunStudyState,
} from "./sunStudyModel";
import { SunStudyPanel } from "./SunStudyPanel";

const POOL_PATIO_LOCATION: GeoLocation = {
  latitude: 6.848,
  longitude: 79.9265,
  ianaTimezone: "Asia/Colombo",
  label: "Sample Tropical Backyard",
};

function ControlledSunStudy({
  initialLocation = POOL_PATIO_LOCATION,
  initialDate = DEFAULT_SUN_STUDY_DATE,
  initialMinutes = 8 * 60,
  northAngleDegrees = 0,
  onSunChange,
  onLocationChange,
}: {
  initialLocation?: GeoLocation | null;
  initialDate?: string;
  initialMinutes?: number;
  northAngleDegrees?: number;
  onSunChange?: (state: SunStudyState) => void;
  onLocationChange?: (location: GeoLocation) => void;
}) {
  const [date, setDate] = useState(initialDate);
  const [minutes, setMinutes] = useState(initialMinutes);
  const [location, setLocation] = useState<GeoLocation | null>(initialLocation);

  return (
    <SunStudyPanel
      location={location}
      northAngleDegrees={northAngleDegrees}
      date={date}
      minutes={minutes}
      onDateChange={setDate}
      onMinutesChange={setMinutes}
      onSunChange={onSunChange}
      onLocationChange={(next) => {
        setLocation(next);
        onLocationChange?.(next);
      }}
    />
  );
}

describe("SunStudyPanel", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("updates sunVector3D, directional light coordinates, and compass bearing deterministically when scrubbing time", () => {
    const snapshots: SunStudyState[] = [];
    render(
      <ControlledSunStudy
        initialMinutes={8 * 60}
        onSunChange={(state) => snapshots.push(state)}
      />,
    );

    const slider = screen.getByLabelText("Local Time") as HTMLInputElement;
    expect(slider.min).toBe("300");
    expect(slider.max).toBe("1200");
    expect(screen.getByTestId("sun-local-time").textContent).toBe("08:00");

    const compass = screen.getByRole("img", { name: "Sun bearing compass rose" });
    const morningAz = compass.getAttribute("data-sun-azimuth");
    const morningReadout = screen.getByTestId("sun-vector-readout").textContent;
    const morningDot = screen.getByTestId("compass-sun-dot");
    const morningDotX = Number(morningDot.getAttribute("cx"));

    // Scrub to 16:00 (960 min)
    fireEvent.change(slider, { target: { value: "960" } });

    expect(screen.getByTestId("sun-local-time").textContent).toBe("16:00");
    const afternoonAz = compass.getAttribute("data-sun-azimuth");
    const afternoonReadout = screen.getByTestId("sun-vector-readout").textContent;
    const afternoonDotX = Number(screen.getByTestId("compass-sun-dot").getAttribute("cx"));

    expect(afternoonAz).not.toBe(morningAz);
    expect(afternoonReadout).not.toBe(morningReadout);
    // East sun in morning (right side of compass), West sun in afternoon (left side)
    expect(morningDotX).toBeGreaterThan(60);
    expect(afternoonDotX).toBeLessThan(60);

    const morningState = snapshots[0];
    const afternoonState = snapshots[snapshots.length - 1];
    if (!morningState?.result || !afternoonState?.result) {
      throw new Error("Expected morning and afternoon solar calculation results");
    }
    expect(morningState.result.isDaylight).toBe(true);
    expect(afternoonState.result.isDaylight).toBe(true);
    const morningLight = computeSunRigPlacement(
      morningState.result.sunVector3D,
      morningState.result.isDaylight,
      { elevationDeg: morningState.result.elevationDeg },
    );
    const afternoonLight = computeSunRigPlacement(
      afternoonState.result.sunVector3D,
      afternoonState.result.isDaylight,
      { elevationDeg: afternoonState.result.elevationDeg },
    );
    expect(morningLight.lightPosition[0]).toBeGreaterThan(10);
    expect(afternoonLight.lightPosition[0]).toBeLessThan(-10);

    // Preset button jumps directly to 12:00
    fireEvent.click(screen.getByRole("button", { name: "12:00" }));
    expect(screen.getByTestId("sun-local-time").textContent).toBe("12:00");
  });

  it("shows below-horizon state and dims directional light cleanly at 05:00 in winter", () => {
    const london: GeoLocation = {
      latitude: 51.5074,
      longitude: -0.1278,
      ianaTimezone: "Europe/London",
    };
    render(
      <ControlledSunStudy
        initialLocation={london}
        initialDate="2026-12-21"
        initialMinutes={5 * 60}
      />,
    );

    expect(screen.getByText("Below Horizon")).toBeTruthy();
    expect(screen.getByTestId("sun-vector-readout").getAttribute("data-light-intensity")).toBe("0");
  });

  it("prompts for missing location, validates input, and computes solar position once saved", () => {
    const onLocationChange = vi.fn();
    render(
      <ControlledSunStudy
        initialLocation={null}
        onLocationChange={onLocationChange}
      />,
    );

    expect(screen.getByText("No Location")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/location required/i);
    expect(screen.getByTestId("sun-azimuth").textContent).toBe("—");

    // Attempt invalid timezone
    fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "6.848" } });
    fireEvent.change(screen.getByLabelText("Longitude"), { target: { value: "79.9265" } });
    fireEvent.change(screen.getByLabelText("IANA Timezone"), { target: { value: "Bad/Zone" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Location" }));
    expect(screen.getByText(/invalid iana timezone/i)).toBeTruthy();
    expect(onLocationChange).not.toHaveBeenCalled();

    // Save valid coordinates
    fireEvent.change(screen.getByLabelText("IANA Timezone"), { target: { value: "Asia/Colombo" } });
    fireEvent.change(screen.getByLabelText("Site Label (optional)"), {
      target: { value: "Backyard Patio" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Location" }));

    expect(onLocationChange).toHaveBeenCalledWith({
      latitude: 6.848,
      longitude: 79.9265,
      ianaTimezone: "Asia/Colombo",
      label: "Backyard Patio",
    });
    expect(screen.getByText("Backyard Patio")).toBeTruthy();
    expect(screen.getByText("Timezone: Asia/Colombo")).toBeTruthy();
    expect(screen.getByTestId("sun-azimuth").textContent).not.toBe("—");
  });

  it("rotates True North arrow on compass and always displays mandatory geometric-preview disclaimer", () => {
    const { rerender } = render(
      <SunStudyPanel
        location={null}
        northAngleDegrees={0}
        date="2026-06-21"
        minutes={12 * 60}
        onDateChange={vi.fn()}
        onMinutesChange={vi.fn()}
      />,
    );

    const disclaimer = screen.getByRole("note", { name: "Shadow preview disclaimer" });
    expect(disclaimer.textContent).toContain("Geometric Shadow Preview Only");
    expect(disclaimer.textContent).toContain(GEOMETRIC_SHADOW_DISCLAIMER);

    const northLine0 = screen.getByTestId("compass-north-arrow");
    expect(Number(northLine0.getAttribute("x2"))).toBeCloseTo(60, 1);
    expect(Number(northLine0.getAttribute("y2"))).toBeLessThan(60);

    rerender(
      <SunStudyPanel
        location={POOL_PATIO_LOCATION}
        northAngleDegrees={90}
        date="2026-06-21"
        minutes={12 * 60}
        onDateChange={vi.fn()}
        onMinutesChange={vi.fn()}
      />,
    );

    const northLine90 = screen.getByTestId("compass-north-arrow");
    expect(Number(northLine90.getAttribute("x2"))).toBeGreaterThan(60);
    expect(Number(northLine90.getAttribute("y2"))).toBeCloseTo(60, 1);
    expect(within(screen.getByRole("note", { name: "Shadow preview disclaimer" })).getByText(/excludes terrain/i)).toBeTruthy();
  });
});
