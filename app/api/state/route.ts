import { NextResponse } from "next/server";
import { ensureSchema } from "@/lib/db";
import { dayNumber, moscowDateKey, plannedClose } from "@/lib/plan";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const sql = await ensureSchema();
    const settingsRows = await sql`SELECT initial_capital, daily_rate, duration_days, to_char(start_date, 'YYYY-MM-DD') AS start_date FROM app_settings WHERE id = 1`;
    const trades = await sql`SELECT id, traded_at, pnl, symbol, note FROM closed_trades ORDER BY traded_at DESC, created_at DESC LIMIT 500`;
    if (!settingsRows.length) return NextResponse.json({ started: false, trades });
    const s = settingsRows[0];
    const initial = Number(s.initial_capital);
    const rate = Number(s.daily_rate);
    const duration = Number(s.duration_days);
    const today = moscowDateKey();
    const rawDay = dayNumber(String(s.start_date), today);
    const currentDay = Math.max(1, Math.min(duration, rawDay));
    const allTrades = await sql`SELECT COALESCE(SUM(pnl), 0) AS total_pnl FROM closed_trades WHERE traded_at >= (${String(s.start_date)}::date AT TIME ZONE 'Europe/Moscow')`;
    const totalPnl = Number(allTrades[0].total_pnl);
    const actual = initial + totalPnl;
    const target = plannedClose(initial, rate, currentDay);
    const dailyRows = await sql`SELECT (traded_at AT TIME ZONE 'Europe/Moscow')::date::text AS day_key, COALESCE(SUM(pnl),0) AS pnl, COUNT(*)::int AS trade_count FROM closed_trades WHERE traded_at >= (${String(s.start_date)}::date AT TIME ZONE 'Europe/Moscow') GROUP BY 1 ORDER BY 1`;
    const daily = Object.fromEntries(dailyRows.map((r: any) => [r.day_key, { pnl: Number(r.pnl), count: Number(r.trade_count) }]));
    const plan = Array.from({ length: duration }, (_, i) => {
      const day = i + 1;
      const close = plannedClose(initial, rate, day);
      const previous = day === 1 ? initial : plannedClose(initial, rate, day - 1);
      const date = new Date(new Date(String(s.start_date) + "T00:00:00Z").getTime() + i * 86400000).toISOString().slice(0,10);
      return { day, date, plannedClose: close, targetProfit: close - previous, ...(daily[date] || { pnl: 0, count: 0 }) };
    });
    return NextResponse.json({
      started: true, settings: { initialCapital: initial, dailyRate: rate, duration, startDate: String(s.start_date) },
      today, currentDay: rawDay, actualCapital: actual, plannedCapital: target,
      bank: Math.max(0, actual - target), lag: Math.max(0, target - actual),
      totalPnl, todayPnl: daily[today]?.pnl || 0, todayTrades: daily[today]?.count || 0,
      finished: rawDay > duration, plan, trades,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    const status = message === "DATABASE_URL_NOT_CONFIGURED" ? 503 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
