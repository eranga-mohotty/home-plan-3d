# HomeTwin — AI Assistant Tool Contract (`docs/AI_TOOL_CONTRACT.md`)

All AI capabilities are backed by deterministic application services in `apps/backend/src/application/ToolDispatcher.ts`.
The language model NEVER writes directly to SQLite, NEVER executes arbitrary code, and NEVER commits a draft scenario.

---

## 1. Standard Tool Response Envelope

Every tool MUST return this exact shape:

```ts
export interface ToolError {
  code: ToolErrorCode;
  message: string;
  field?: string;
}

export interface ToolResult<T = unknown> {
  ok: boolean;
  toolName: string;
  data?: T;
  units?: Record<string, string>; // e.g. { distance: "m", area: "m2", azimuth: "deg" }
  warnings: string[];             // Non-fatal notices (e.g. uncalibrated plan, glare disclaimer)
  errors: ToolError[];            // Non-empty when ok === false
}
```

### Canonical Error Codes (`ToolErrorCode`)
- `ERR_VALIDATION`: Payload failed Zod schema validation.
- `ERR_NOT_FOUND`: Project, scenario, floor, wall, room, or object ID does not exist.
- `ERR_SCENARIO_READONLY`: Attempted to mutate a `base`, `approved`, or `archived` scenario. Only `draft` scenarios are mutable.
- `ERR_MISSING_CALIBRATION`: Operation depends on calibrated plan scale, which is not yet set.
- `ERR_MISSING_LOCATION`: Sun/shadow calculation requested without project `latitude`, `longitude`, or `ianaTimezone`.
- `ERR_INVALID_GEOMETRY`: Zero-length wall, self-intersecting polygon, or opening out of wall bounds.
- `ERR_COLLISION`: Placed object collides with an existing wall, object, or required clearance envelope.
- `ERR_CUT_EXCEEDS_STOCK`: A required board cut exceeds the usable length of every provided stock board.

---

## 2. Complete Tool Catalog (18 Deterministic Tools)

### Read & Inspection Tools

#### 1. `get_project_summary`
- **Input:** `{ projectId: string, scenarioId?: string }`
- **Output `data`:** Project metadata (`name`, `northAngleDegrees`, `hasLocation`, `displayUnitSystem`), list of floors, rooms with computed areas (`m²`), object counts by category, uncalibrated plan flags, and `missingCriticalFields: string[]`.

#### 2. `list_objects`
- **Input:** `{ projectId: string, scenarioId?: string, areaId?: string, category?: ObjectCategory, status?: EntityStatus }`
- **Output `data`:** `{ objects: SceneObject[] }`.

#### 3. `get_object`
- **Input:** `{ projectId: string, scenarioId?: string, objectId: string }`
- **Output `data`:** Full `SceneObject` including `clearance` and `measurement`.

### Scenario Mutation Tools (Draft Scenarios ONLY)

#### 4. `create_scenario`
- **Input:** `{ projectId: string, name: string, description?: string, assumptions?: string[] }`
- **Behavior:** Clones the project's current `base` scenario into a new `status: "draft"` scenario.
- **Output `data`:** `{ scenarioId: string, name: string, status: "draft" }`.

#### 5. `add_object`
- **Input:** `{ projectId: string, scenarioId: string, object: Omit<SceneObject, "id" | "status"> }`
- **Behavior:** Forces `status = "proposed"`. Rejects if `scenario.status !== "draft"`.
- **Output `data`:** `{ objectId: string, object: SceneObject }`.

#### 6. `update_object`
- **Input:** `{ projectId: string, scenarioId: string, objectId: string, changes: Partial<Omit<SceneObject, "id">> }`
- **Output `data`:** `{ object: SceneObject }`.

#### 7. `remove_object`
- **Input:** `{ projectId: string, scenarioId: string, objectId: string }`
- **Output `data`:** `{ removedObjectId: string }`.

#### 8. `move_object`
- **Input:** `{ projectId: string, scenarioId: string, objectId: string, position: Point3D }`
- **Output `data`:** `{ objectId: string, previousPosition: Point3D, newPosition: Point3D }`.

#### 9. `rotate_object`
- **Input:** `{ projectId: string, scenarioId: string, objectId: string, rotationDeg: number }`
- **Output `data`:** `{ objectId: string, previousRotationDeg: number, newRotationDeg: number }`.

### Geometry & Validation Tools

#### 10. `check_collisions`
- **Input:** `{ projectId: string, scenarioId: string, objectIds?: string[], includeClearanceEnvelopes?: boolean }`
- **Output `data`:** `{ hasCollisions: boolean, collisions: Array<{ entityAId: string, entityBId: string, kind: "solid_overlap" | "clearance_violation", penetrationMeters: number, detail: string }> }`.

#### 11. `measure_distance`
- **Input:** `{ pointA: Point3D, pointB: Point3D }`
- **Output `data`:** `{ euclideanMeters: number, horizontalMeters: number, verticalMeters: number }`.

#### 12. `calculate_area`
- **Input:** `{ projectId: string, scenarioId: string, regionId: string }`
- **Output `data`:** `{ regionId: string, name: string, areaSquareMeters: number, perimeterMeters: number, provenance: MeasurementSourceType }`.

#### 13. `get_scenario_diff`
- **Input:** `{ projectId: string, scenarioId: string }`
- **Output `data`:** `{ added: SceneObject[], removed: SceneObject[], modified: Array<{ id: string, name: string, changedFields: string[] }> }`.

#### 14. `validate_scenario`
- **Input:** `{ projectId: string, scenarioId: string }`
- **Behavior:** Runs schema invariants, wall/opening bounds, collision checks, clearance checks, and lists all `assumed` / `inferred` / `unknown` measurements involved in the draft.
- **Output `data`:** `{ valid: boolean, collisionCount: number, structuralWarnings: string[], unverifiedMeasurements: Array<{ entityId: string, name: string, sourceType: MeasurementSourceType }> }`.

### Solar & Environmental Tools (Phase 5)

#### 15. `calculate_sun_position`
- **Input:** `{ latitude: number, longitude: number, localDateTime: string, ianaTimezone: string, northAngleDegrees?: number }`
  - `localDateTime` format: `"YYYY-MM-DDTHH:mm"` (interpreted strictly in `ianaTimezone`).
- **Output `data`:** `{ azimuthDeg: number, elevationDeg: number, isDaylight: boolean, sunVector3D: Point3D, utcTimestamp: string }`.
- **Mandatory Warning:** Always includes `"Sun position is geometric only and does not constitute an optical screen glare or daylight certification."`

#### 16. `calculate_shadow_preview`
- **Input:** `{ projectId: string, scenarioId: string, localDateTime: string, targetObjectId?: string }`
- **Behavior:** Uses project `location` and `northAngleDegrees`. Returns `ERR_MISSING_LOCATION` if missing. Computes sun vector and ray-intersection summary against `castsShadow: true` walls/objects (e.g., whether a pergola/wall casts geometric shadow over `targetObjectId`'s center at that timestamp).
- **Output `data`:** `{ localDateTime: string, ianaTimezone: string, azimuthDeg: number, elevationDeg: number, isDaylight: boolean, targetShadedBy: string[] }`.

### Material & Cut-List Tools (Phase 6)

#### 17. `estimate_material_quantity`
- **Input:** `{ projectId: string, scenarioId: string, targetType: "room_floor" | "wall_surface" | "linear_perimeter", targetIds: string[], wastePercent: number, unitCoverage?: number, roundingRule?: "ceil" | "nearest" | "none" }`
- **Output `data`:** `{ netQuantity: number, wasteQuantity: number, totalWithWaste: number, unit: "m2" | "m", packagesRequired?: number, formulaBreakdown: string }`.

#### 18. `optimise_board_cut_list`
- **Input:** `{ requiredLengthsMeters: Array<{ label: string, lengthMeters: number, quantity: number }>, stockLengthsMeters: number[], kerfMeters: number, endTrimMeters: number }`
- **Output `data`:** `{ algorithm: "BFD_heuristic", boards: Array<{ boardIndex: number, stockLengthMeters: number, cuts: Array<{ label: string, lengthMeters: number }>, usedMeters: number, kerfLossMeters: number, endTrimMeters: number, offcutMeters: number }>, summary: { totalBoards: number, totalStockMeters: number, totalUsedMeters: number, totalKerfMeters: number, totalWasteMeters: number, wastePercent: number } }`.

---

## 3. Provider Abstraction (`IAssistantProvider`)

```ts
export interface AssistantMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolName?: string;
}

export interface AssistantToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface AssistantTurnResponse {
  text: string;
  toolCalls: AssistantToolCall[];
}

export interface IAssistantProvider {
  readonly id: string;
  readonly isRemote: boolean;
  completeTurn(input: {
    messages: AssistantMessage[];
    tools: ToolDefinition[];
  }): Promise<AssistantTurnResponse>;
}
```

**Privacy Gate Rule:** Before calling any provider where `provider.isRemote === true`, backend MUST verify `settings.allowRemoteAi === true`. Otherwise return HTTP `403` with a clear prompt instructing the user to enable remote AI or configure a local OpenAI-compatible endpoint (e.g., Ollama / vLLM).

---

## 4. HomeTwin Assistant System Prompt Template

```text
You are HomeTwin, a careful residential renovation and outdoor-project planning assistant.
Rules you MUST follow:
1. Ground every dimension, area, collision, sun angle, and cut list in tool outputs. NEVER guess math.
2. Call `get_project_summary` first if you do not yet have the active property context.
3. Before modifying anything, call `create_scenario` to work inside a draft scenario. Never claim a draft is committed; tell the user they can inspect the diff and click Approve or Discard.
4. If critical data (like coordinates, True North, or room dimensions) is missing, ask a brief clarifying question OR clearly list any temporary assumptions (`sourceType: "assumed"`).
5. Always call `check_collisions` and `validate_scenario` after placing or moving objects.
6. Flag structural changes, foundations, electrical/plumbing/gas work, drainage, and pool safety barriers for licensed professional review.
7. Never claim that sun azimuth/elevation alone proves a screen will have zero glare.
8. Never invent retail material prices.
```

---

## 5. Golden Multi-Turn Example (Outdoor Kitchen & Cinema)

1. **User:** *"Turn the patio beside the pool into an outdoor kitchen and cinema. Keep a 1.0 m clear walking path from the house and check if 4 PM summer sun hits the screen."*
2. **Assistant -> Tool:** `get_project_summary({ projectId: "proj-pool-01" })`
   - Sees patio area (`5.0 m × 4.0 m`), pool edge, house wall with sliding door, pergola, `northAngleDegrees: 0`, and `location`.
3. **Assistant -> Tool:** `create_scenario({ projectId: "proj-pool-01", name: "Outdoor Kitchen & Cinema Draft", assumptions: ["Outdoor kitchen counter depth assumed at 0.75m", "Cinema screen width assumed at 2.4m"] })`
4. **Assistant -> Tools:**
   - `add_object` (outdoor kitchen counter along house-adjacent north edge with `clearance.frontMeters = 1.0` for walking path)
   - `add_object` (cinema screen `geometryType: "screen_plane"`, oriented facing north/west under pergola)
   - `add_object` (outdoor sofa facing screen)
5. **Assistant -> Tools:**
   - `check_collisions({ projectId, scenarioId, includeClearanceEnvelopes: true })`
   - `calculate_shadow_preview({ projectId, scenarioId, localDateTime: "2026-07-15T16:00", targetObjectId: screenId })`
   - `validate_scenario({ projectId, scenarioId })`
6. **Assistant -> User:** Explains the exact placed dimensions, confirms 0 collisions and a verified `>= 1.0 m` path from the sliding door, reports the exact 4 PM sun azimuth/elevation and whether the pergola shades the screen center, states the glare limitation clearly, lists all `assumed` values, and invites the user to review the 3D overlay and Approve or Discard.
