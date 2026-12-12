import { NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { moscowDateKey } from "@/lib/plan";

export async function POST() {
  try {
    const sql = await ensureSchema();
    const existing = await sql`SELECT id FROM app_settings WHERE id = 1`;
    if (existing.length) return NextResponse.json({ error: "План уже запущен. Его параметры нельзя изменить." }, { status: 409 });
    const startDate = moscowDateKey();
    await sql`INSERT INTO app_settings (id, initial_capital, daily_rate, duration_days, start_date) VALUES (1, 100, 0.03, 180, ${startDate}::date)`;
    return NextResponse.json({ ok: true, startDate });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    return NextResponse.json({ error: message }, { status: message === "DATABASE_URL_NOT_CONFIGURED" ? 503 : 500 });
  }
}
