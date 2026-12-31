-- PokéVault PostgreSQL Schema (Vercel Postgres / Neon)
-- Run this once in your Neon / Vercel Postgres SQL console, or let /api/vault auto-create vault_snapshots.

CREATE TABLE IF NOT EXISTS vault_snapshots (
  vault_id TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Optional normalized tables for relational querying & multi-device analytics
CREATE TABLE IF NOT EXISTS binders (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES vault_snapshots(vault_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  is_private BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES vault_snapshots(vault_id) ON DELETE CASCADE,
  binder_id TEXT NOT NULL REFERENCES binders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  set_name TEXT NOT NULL,
  card_number TEXT NOT NULL,
  condition TEXT NOT NULL,
  cert_number TEXT DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 1,
  purchase_price NUMERIC(10, 2) NOT NULL DEFAULT 0,
  market_price NUMERIC(10, 2) NOT NULL DEFAULT 0,
  is_tradeable BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT DEFAULT '',
  added_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS grading_submissions (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES vault_snapshots(vault_id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  grader TEXT NOT NULL,
  channel TEXT NOT NULL,
  order_number TEXT DEFAULT '',
  dropped_at DATE NOT NULL,
  est_days INTEGER NOT NULL DEFAULT 55,
  fee_total NUMERIC(10, 2) NOT NULL DEFAULT 0,
  stage INTEGER NOT NULL DEFAULT 0,
  items JSONB NOT NULL DEFAULT '[]'::jsonb
);
