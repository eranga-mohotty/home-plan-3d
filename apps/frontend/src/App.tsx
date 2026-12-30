import { getAppMetadata } from "./appMeta";

export function App() {
  const meta = getAppMetadata();
  return (
    <main>
      <h1>{meta.title}</h1>
      <p>Schema v{meta.schemaVersion}</p>
    </main>
  );
}
