# HomeTwin — Deterministic Math & Test Fixtures Spec (`docs/TEST_FIXTURES_SPEC.md`)

Use these exact input/output test vectors in `packages/geometry-core` unit tests so every calculation is verified against known ground truth.

---

## 1. Floor-Plan Calibration Vectors (`calibration.test.ts`)

| Case | `pixelA` | `pixelB` | `knownDistanceMeters` | Expected `metersPerPixel` | Tolerance |
|---|---|---|---|---|---|
| Horizontal 100px = 2.5m | `(100, 200)` | `(200, 200)` | `2.5` | `0.025` | `1e-6` |
| Diagonal 3-4-5 triangle | `(0, 0)` | `(300, 400)` | `10.0` | `0.02` | `1e-6` |
| Zero-length pixels | `(50, 50)` | `(50, 50)` | `2.0` | Throws `ERR_INVALID_GEOMETRY` | — |
| Non-positive distance | `(0, 0)` | `(100, 0)` | `0` or `-1` | Throws `ERR_VALIDATION` | — |

**Round-trip invariant:** For any pixel `(u, v)`, `worldToPixel(pixelToWorld(u, v))` MUST return `(u, v)` within `1e-6`.

---

## 2. Wall Length, Angle & Polygon Area Vectors (`polygon.test.ts`)

1. **Simple 4m × 3m rectangle** `[(0,0), (4,0), (4,3), (0,3)]`:
   - `polygonArea` = `12.0 m²` (independent of clockwise vs. counter-clockwise winding)
   - `polygonPerimeter` = `14.0 m`
2. **Concave L-shaped room** `[(0,0), (6,0), (6,2), (2,2), (2,5), (0,5)]`:
   - `polygonArea` = `(6 × 2) + (2 × 3) = 18.0 m²`
   - `polygonPerimeter` = `6 + 2 + 4 + 3 + 2 + 5 = 22.0 m`
3. **Wall angle convention:**
   - Start `(0, 0)` -> End `(4, 0)`: `length = 4.0`, `wallAngleRad = 0`
   - Start `(0, 0)` -> End `(0, 3)`: `length = 3.0`, `wallAngleRad = +PI/2` (toward `+Z` Plan Down)
   - Start `(4, 3)` -> End `(0, 3)`: `length = 4.0`, `wallAngleRad = PI`

---

## 3. Wall Segmentation Vectors (`wall-segments.test.ts`)

**Test Wall:** Length `5.0 m`, Height `2.7 m`, Thickness `0.15 m`.
**Openings:**
- Door: `offsetAlongWall = 0.5 m`, `width = 0.9 m`, `sillHeight = 0.0 m`, `height = 2.1 m`
- Window: `offsetAlongWall = 2.4 m`, `width = 1.5 m`, `sillHeight = 0.9 m`, `height = 1.2 m`

**Expected Solid Wall Segments (6 boxes):**
1. Left full segment: `x ∈ [0.0, 0.5]`, `y ∈ [0.0, 2.7]` (width `0.5`, height `2.7`, area `1.35 m²`)
2. Door header: `x ∈ [0.5, 1.4]`, `y ∈ [2.1, 2.7]` (width `0.9`, height `0.6`, area `0.54 m²`)
3. Middle full segment: `x ∈ [1.4, 2.4]`, `y ∈ [0.0, 2.7]` (width `1.0`, height `2.7`, area `2.70 m²`)
4. Window sill: `x ∈ [2.4, 3.9]`, `y ∈ [0.0, 0.9]` (width `1.5`, height `0.9`, area `1.35 m²`)
5. Window header: `x ∈ [2.4, 3.9]`, `y ∈ [2.1, 2.7]` (width `1.5`, height `0.6`, area `0.90 m²`)
6. Right full segment: `x ∈ [3.9, 5.0]`, `y ∈ [0.0, 2.7]` (width `1.1`, height `2.7`, area `2.97 m²`)

**Net Wall Area Check:**
- Gross area = `5.0 × 2.7 = 13.50 m²`
- Opening area = `(0.9 × 2.1) + (1.5 × 1.2) = 1.89 + 1.80 = 3.69 m²`
- Sum of segment areas = `1.35 + 0.54 + 2.70 + 1.35 + 0.90 + 2.97 = 9.81 m²` (`=== 13.50 - 3.69`)

**Invalid Opening Rejection Cases:**
- Opening extending past wall (`offset = 4.5, width = 0.8` on 5.0m wall) -> `ERR_INVALID_GEOMETRY`
- Overlapping openings (`[0.5, 1.4]` and `[1.3, 2.3]`) -> `ERR_INVALID_GEOMETRY`
- Sill + height exceeding wall height (`sill = 1.5, height = 1.5` on 2.7m wall) -> `ERR_INVALID_GEOMETRY`

---

## 4. OBB Collision & Clearance Vectors (`collision.test.ts`)

1. **Axis-aligned overlap:** Box A at `(1, 0, 1)` size `2×1×2`, Box B at `(2.5, 0, 1)` size `2×1×2` -> **COLLIDES** (overlap `0.5 m` along X).
2. **Exact flush contact (not colliding):** Box A at `(1, 0, 1)` size `2×1×2` (`x ∈ [0, 2]`), Box B at `(3, 0, 1)` size `2×1×2` (`x ∈ [2, 4]`) -> **NO COLLISION** (within `EPSILON`).
3. **Vertical separation:** Box A at `(1, 0, 1)` height `0.9 m` (counter), Box B at `(1, 2.4, 1)` height `0.2 m` (pergola beam) -> **NO COLLISION**.
4. **Rotated 45° SAT corner overlap:** Two `1.0 × 1.0 × 1.0` cubes centered at `(0, 0, 0)` (rot `45°`) and `(1.2, 0, 0)` (rot `0°`). Half-diagonal of rotated cube is `0.7071 m`; combined reach `0.7071 + 0.5 = 1.2071 > 1.2` -> **COLLIDES**. Move second cube to `(1.25, 0, 0)` -> **NO COLLISION**.
5. **Clearance violation:** Counter at `(1, 0, 0.375)` depth `0.75 m` with `clearance.frontMeters = 1.0` (`z ∈ [0, 1.75]`). Table edge at `z = 1.5` -> **SOLID: NO COLLISION**, **CLEARANCE: VIOLATION** (`penetration = 0.25 m`).

---

## 5. Solar Position Vectors (`solar.test.ts`)

Validate `calculateSunPosition` against authoritative ephemeris values (tolerance `±0.5°`):

| Case | Location & Timezone | Local Date/Time | `northAngleDegrees` | Expected Behavior |
|---|---|---|---|---|
| Northern Summer Noon | London `(51.5074, -0.1278)`, `Europe/London` (BST = UTC+1) | `2026-06-21T13:00` | `0` | `isDaylight: true`, `azimuthDeg ≈ 179° ± 2°` (Due South), `elevationDeg ≈ 61.9° ± 0.5°` |
| Southern Summer Noon | Sydney `(-33.8688, 151.2093)`, `Australia/Sydney` (AEDT = UTC+11) | `2026-12-21T13:00` | `0` | `isDaylight: true`, `azimuthDeg ≈ 351.2° ± 1°` (~7 min post-transit near zenith; solar transit at `12:53` is `az ≈ 0.0°`), `elevationDeg ≈ 79.5° ± 0.5°` |
| Equatorial Midday | Colombo `(6.9271, 79.8612)`, `Asia/Colombo` (UTC+5:30) | `2026-04-06T12:15` | `0` | `isDaylight: true`, `elevationDeg > 85°` (near zenith) |
| Midnight Check | London `(51.5074, -0.1278)`, `Europe/London` | `2026-01-15T00:30` | `0` | `isDaylight: false`, `elevationDeg < -50°` |
| North Rotation Check | Any daylight case with `Az = 90°`, `El = 0°` | — | `90°` | `sunVector3D` points `(0, 0, +1)` (rotated 90° CW from East to Plan Down) |

---

## 6. 1D Board Cut-List Vectors (`cut-list.test.ts`)

1. **Exact fit with kerf:**
   - Stock: `[2.4]` m, `kerf = 0.003` m, `endTrim = 0.0` m.
   - Required cuts: `2 × 1.1985 m`.
   - Total needed = `1.1985 + 0.003 + 1.1985 = 2.4000 m` -> **1 board**, `offcutMeters = 0.0`, `kerfLossMeters = 0.003`.
2. **Kerf forces second board:**
   - Stock: `[2.4]` m, `kerf = 0.003` m, `endTrim = 0.0` m.
   - Required cuts: `2 × 1.20 m`.
   - `1.20 + 0.003 + 1.20 = 2.403 > 2.40` -> **2 boards**, each with 1 cut and `1.20 m` offcut.
3. **End-trim allowance:**
   - Stock: `[3.0]` m, `kerf = 0.003` m, `endTrim = 0.02` m (usable = `2.96 m`).
   - Required cut: `1 × 2.97 m` -> Returns `ERR_CUT_EXCEEDS_STOCK`.
   - Required cut: `1 × 2.96 m` -> **1 board**, `offcutMeters = 0.0`, `endTrimMeters = 0.04`.
4. **Multi-length stock selection:**
   - Stock: `[2.4, 3.6, 4.8]` m, `kerf = 0.003` m, `endTrim = 0.01` m.
   - Required cuts: `1 × 3.2 m`, `2 × 1.1 m`.
   - Must select `1 × 3.6 m` board for the `3.2 m` cut and `1 × 2.4 m` board for the two `1.1 m` cuts (not two `4.8 m` boards).
