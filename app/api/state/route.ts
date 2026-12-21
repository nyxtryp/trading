import { NextResponse } from "next/server";
import { readAppData } from "@/lib/db";
import { dayNumber, moscowDateKey, plannedClose } from "@/lib/plan";

export const dynamic = "force-dynamic";

function moscowKey(date: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(date));
}

export async function GET(request: Request) {
  try {
    const data = await readAppData();
    const trades = [...data.trades].sort((a, b) =>
      new Date(b.traded_at).getTime() - new Date(a.traded_at).getTime()
    ).slice(0, 500);

    if (!data.settings) return NextResponse.json({ started: false, trades });

    const s = data.settings;
    const initial = Number(s.initial_capital);
    const rate = Number(s.daily_rate);
    const duration = Number(s.duration_days);
    const today = moscowDateKey();
    const rawDay = dayNumber(s.start_date, today);
    const currentDay = Math.max(1, Math.min(duration, rawDay));

    const daily: Record<string, { pnl: number; count: number }> = {};
    let totalPnl = 0;
    for (const trade of data.trades) {
      const timestamp = new Date(trade.traded_at).getTime();
      if (!Number.isFinite(timestamp)) continue;
      const key = moscowKey(trade.traded_at);
      if (key < s.start_date) continue;
      const pnl = Number(trade.pnl);
      if (!Number.isFinite(pnl)) continue;
      totalPnl += pnl;
      if (!daily[key]) daily[key] = { pnl: 0, count: 0 };
      daily[key].pnl += pnl;
      daily[key].count += 1;
    }

    const plan = Array.from({ length: duration }, (_, i) => {
      const day = i + 1;
      const close = plannedClose(initial, rate, day);
      const previous = day === 1 ? initial : plannedClose(initial, rate, day - 1);
      const date = new Date(new Date(s.start_date + "T00:00:00Z").getTime() + i * 86400000).toISOString().slice(0, 10);
      const originalTargetProfit = close - previous;
      const adjustment = Math.round(data.adjustments.filter(item => item.day === day).reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
      const targetCents = Math.round(originalTargetProfit * 100) / 100;
      const closedFromBank = adjustment >= targetCents;
      const targetProfit = closedFromBank ? 0 : Math.max(0, Math.round((targetCents - adjustment) * 100) / 100);
      return { day, date, plannedClose: close, originalTargetProfit, adjustment, targetProfit, closedFromBank, ...(daily[date] || { pnl: 0, count: 0 }), status: "future" as string, uncovered: 0 };
    });

    // Positive deviations from the daily target cover the oldest missed targets.
    // The allocation is recalculated from the full trade history on every request.
    const deficits: Array<{ day: number; remaining: number }> = [];
    let availableSurplus = 0;
    for (const row of plan) {
      // Future bank-closed days are marked immediately, but have no trade result yet.
      if (row.closedFromBank) row.status = "bank_closed";
      if (row.day > currentDay) continue;

      // A bank-closed day has a zero remaining target. Its real P&L still affects
      // the historical surplus/deficit ledger instead of being silently ignored.
      const difference = row.pnl - row.targetProfit;
      const realSurplus = row.closedFromBank ? row.pnl : row.pnl - row.originalTargetProfit;
      if (difference < -0.0000001) {
        let remaining = -difference;
        const usedFromBank = Math.min(availableSurplus, remaining);
        availableSurplus -= usedFromBank;
        remaining -= usedFromBank;
        if (remaining > 0.0000001) {
          deficits.push({ day: row.day, remaining });
          if (!row.closedFromBank) row.status = row.day === currentDay ? "today" : "missed";
        } else if (!row.closedFromBank) {
          // The existing surplus fully covers this missed day immediately.
          row.status = row.day === currentDay ? "today" : "covered";
        }
      } else if (!row.closedFromBank) {
        row.status = row.day === currentDay ? "today" : "met";
      }

      if (realSurplus > 0.0000001) {
        availableSurplus += realSurplus;
        for (const deficit of deficits) {
          if (availableSurplus <= 0.0000001) break;
          if (deficit.remaining <= 0.0000001) continue;
          const used = Math.min(availableSurplus, deficit.remaining);
          deficit.remaining -= used;
          availableSurplus -= used;
        }
      }
    }
    for (const deficit of deficits) {
      const row = plan[deficit.day - 1];
      row.uncovered = Math.max(0, deficit.remaining);
      if (row.day < currentDay && row.uncovered <= 0.01) row.status = "covered";
    }

    const actual = initial + totalPnl;
    // The current day is still open. Keep today's planned close visible, but
    // calculate bank/lag against the last fully completed day's target.
    // Once the plan has ended, use the final planned close as the baseline.
    const target = plannedClose(initial, rate, currentDay);
    const bankBaselineDay = rawDay > duration ? duration : Math.max(0, currentDay - 1);
    const bankBaseline = plannedClose(initial, rate, bankBaselineDay);
    const totalAdjustments = data.adjustments.reduce((sum, item) => sum + item.amount, 0);
    // Count only prepaid days whose dates have not arrived yet. On the day itself,
    // the reserve is consumed automatically; the row remains bank_closed and is never charged twice.
    const freeDays = plan.filter(row => row.closedFromBank && row.day > currentDay).length;
    return NextResponse.json({
      started: true,
      settings: { initialCapital: initial, dailyRate: rate, duration, startDate: s.start_date },
      today, currentDay, actualCapital: actual, plannedCapital: target,
      bank: Math.max(0, actual - bankBaseline - totalAdjustments), lag: Math.max(0, bankBaseline + totalAdjustments - actual),
      totalPnl, totalAdjustments, freeDays, todayPnl: daily[today]?.pnl || 0, todayTrades: daily[today]?.count || 0,
      finished: rawDay > duration, plan, trades,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
