import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { Kysely, SqliteDialect, type Transaction } from "kysely";
import type { HomeTwinDatabase } from "./schema.js";

export type DatabaseExecutor =
  | Kysely<HomeTwinDatabase>
  | Transaction<HomeTwinDatabase>;

export interface DatabaseConnection {
  db: Kysely<HomeTwinDatabase>;
  sqlite: Database.Database;
  close: () => Promise<void>;
}

const INITIAL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  unit_system TEXT NOT NULL CHECK (unit_system IN ('metric', 'imperial')),
  active_scenario_id TEXT,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scenarios (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('base', 'draft', 'approved', 'archived')),
  base_scenario_id TEXT,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scenarios_project_id ON scenarios(project_id);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  floor_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
  size_bytes INTEGER NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assets_project_id ON assets(project_id);
`;

export function initDatabase(dbPath: string): DatabaseConnection {
  const trimmedPath = dbPath.trim();
  if (trimmedPath.length === 0) {
    throw new Error("Database path must be a non-empty string");
  }

  const isMemory = trimmedPath === ":memory:";
  const targetPath = isMemory ? ":memory:" : resolve(trimmedPath);

  if (!isMemory) {
    mkdirSync(dirname(targetPath), { recursive: true });
  }

  const sqlite = new Database(targetPath);

  try {
    if (!isMemory) {
      sqlite.pragma("journal_mode = WAL");
    }
    sqlite.pragma("foreign_keys = ON");
    sqlite.exec(INITIAL_SCHEMA_SQL);
  } catch (error) {
    if (sqlite.open) {
      sqlite.close();
    }
    throw error;
  }

  const db = new Kysely<HomeTwinDatabase>({
    dialect: new SqliteDialect({
      database: sqlite,
    }),
  });

  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await db.destroy();
  };

  return { db, sqlite, close };
}
