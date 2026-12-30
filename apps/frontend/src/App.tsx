import { useEffect, useState } from "react";
import { getAppMetadata } from "./appMeta";
import { RoomPreview } from "./three/RoomPreview";

type HealthState = "checking" | "online" | "offline";

export function App() {
  const meta = getAppMetadata();
  const [health, setHealth] = useState<HealthState>("checking");

  useEffect(() => {
    const controller = new AbortController();

    async function checkHealth(): Promise<void> {
      try {
        const response = await fetch("/api/health", { signal: controller.signal });
        if (!response.ok) {
          setHealth("offline");
          return;
        }
        const payload: unknown = await response.json();
        const isOk =
          typeof payload === "object" &&
          payload !== null &&
          "status" in payload &&
          payload.status === "ok";
        setHealth(isOk ? "online" : "offline");
      } catch {
        if (!controller.signal.aborted) {
          setHealth("offline");
        }
      }
    }

    void checkHealth();
    return () => controller.abort();
  }, []);

  const healthLabel =
    health === "online" ? "API Online" : health === "offline" ? "API Offline" : "API Checking";

  return (
    <div className="ht-app">
      <header className="ht-topbar">
        <div className="ht-brand">
          <h1>{meta.title}</h1>
          <span className="ht-meta-tag">Schema v{meta.schemaVersion}</span>
        </div>
        <div className={`ht-health-pill ht-health-${health}`} role="status" aria-live="polite">
          <span className="ht-health-dot" aria-hidden="true" />
          <span>{healthLabel}</span>
        </div>
      </header>
      <main className="ht-main">
        <RoomPreview />
      </main>
    </div>
  );
}
