import { NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { moscowDateKey } from "@/lib/plan";

export async function POST(request: Request) {
  try {
    const sql = await ensureSchema();
    const settings = await sql`SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date, duration_days FROM app_settings WHERE id = 1`;
    if (!settings.length) return NextResponse.json({ error: "Сначала запусти план." }, { status: 409 });
    const body = await request.json();
    const pnl = Number(body.pnl);
    if (!Number.isFinite(pnl) || Math.abs(pnl) > 100000000) return NextResponse.json({ error: "Некорректный результат сделки." }, { status: 400 });
    const tradedAt = body.tradedAt ? new Date(body.tradedAt) : new Date();
    if (Number.isNaN(tradedAt.getTime())) return NextResponse.json({ error: "Некорректная дата сделки." }, { status: 400 });
    const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).format(tradedAt);
    const start = String(settings[0].start_date);
    const today = moscowDateKey();
    if (dayKey < start || dayKey > today) return NextResponse.json({ error: "Дата сделки должна быть в периоде действующего плана и не находиться в будущем." }, { status: 400 });
    const symbol = typeof body.symbol === "string" ? body.symbol.trim().slice(0, 30) : null;
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;
    await sql`INSERT INTO closed_trades (traded_at, pnl, symbol, note) VALUES (${tradedAt.toISOString()}::timestamptz, ${pnl.toFixed(2)}, ${symbol || null}, ${note || null})`;
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    return NextResponse.json({ error: message }, { status: message === "DATABASE_URL_NOT_CONFIGURED" ? 503 : 500 });
  }
}
