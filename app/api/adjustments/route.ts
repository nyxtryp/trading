import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { appendAdjustment, readAppData } from "@/lib/db";
import { dayNumber, moscowDateKey, plannedClose } from "@/lib/plan";

const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export async function POST(request: Request) {
  try {
    const data = await readAppData();
    if (!data.settings) return NextResponse.json({ error: "Сначала запусти план." }, { status: 409 });

    const body = await request.json();
    const day = Number(body.day);
    const amountInput = Number(body.amount);
    const amount = cents(amountInput);
    const s = data.settings;
    const today = moscowDateKey();
    const rawDay = dayNumber(s.start_date, today);
    const currentDay = Math.max(1, Math.min(s.duration_days, rawDay));

    if (!Number.isInteger(day) || day < 1 || day > s.duration_days) {
      return NextResponse.json({ error: "Выбран некорректный день плана." }, { status: 400 });
    }
    if (rawDay > s.duration_days) {
      return NextResponse.json({ error: "План завершён. Корректировки больше недоступны." }, { status: 409 });
    }
    if (day < currentDay) {
      return NextResponse.json({ error: "Прошедший день уже закрыт. Корректировать можно только сегодняшний или будущие дни." }, { status: 409 });
    }
    if (!Number.isFinite(amountInput) || amount <= 0) {
      return NextResponse.json({ error: "Укажи сумму корректировки больше нуля." }, { status: 400 });
    }

    const initial = Number(s.initial_capital);
    const rate = Number(s.daily_rate);
    const actual = initial + data.trades.reduce((sum, trade) => sum + (Number.isFinite(Number(trade.pnl)) ? Number(trade.pnl) : 0), 0);
    // Match the dashboard bank baseline: the current day is still open,
    // so only the last fully completed day is used. After plan completion,
    // all changes are rejected above.
    const bankBaselineDay = Math.max(0, currentDay - 1);
    const planned = plannedClose(initial, rate, bankBaselineDay);
    const spent = data.adjustments.reduce((sum, item) => sum + item.amount, 0);
    const availableBank = cents(Math.max(0, actual - planned - spent));

    const previousForDay = day === 1 ? initial : plannedClose(initial, rate, day - 1);
    const originalTarget = cents(plannedClose(initial, rate, day) - previousForDay);
    const alreadyAdjusted = cents(data.adjustments.filter(item => item.day === day).reduce((sum, item) => sum + item.amount, 0));
    const remainingTarget = cents(Math.max(0, originalTarget - alreadyAdjusted));

    if (remainingTarget <= 0) {
      return NextResponse.json({ error: "Этот день уже полностью закрыт из банка." }, { status: 409 });
    }
    if (amount > availableBank) {
      return NextResponse.json({ error: `Недостаточно банка. Доступно: $${availableBank.toFixed(2)}.` }, { status: 400 });
    }
    if (amount > remainingTarget) {
      return NextResponse.json({ error: `Нельзя снизить цель ниже нуля. Для этого дня осталось: $${remainingTarget.toFixed(2)}.` }, { status: 400 });
    }

    const closesDay = amount === remainingTarget;
    await appendAdjustment({ id: randomUUID(), day, amount, created_at: new Date().toISOString() });
    return NextResponse.json({ ok: true, dayClosed: closesDay });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
