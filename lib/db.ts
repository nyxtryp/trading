import { neon } from "@neondatabase/serverless";

export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_NOT_CONFIGURED");
  return neon(url);
}

export async function ensureSchema() {
  const sql = getSql();
  await sql`CREATE TABLE IF NOT EXISTS app_settings (
    id integer PRIMARY KEY CHECK (id = 1),
    initial_capital numeric(18, 2) NOT NULL,
    daily_rate numeric(10, 6) NOT NULL,
    duration_days integer NOT NULL,
    start_date date NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`;
  await sql`CREATE TABLE IF NOT EXISTS closed_trades (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    traded_at timestamptz NOT NULL,
    pnl numeric(18, 2) NOT NULL,
    symbol text,
    note text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`;
  return sql;
}
