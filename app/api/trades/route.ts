import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { appendTrade, readAppData } from "@/lib/db";
import { moscowDateKey } from "@/lib/plan";

import { isAuthenticated } from "@/lib/auth";
const dateKey = (date: Date) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
}).format(date);

export async function POST(request: Request) {
  if (!isAuthenticated(request)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const data = await readAppData();
    if (!data.settings) return NextResponse.json({ error: "Сначала запусти план." }, { status: 409 });

    const body = await request.json();
    if (body.pnl === null || body.pnl === undefined || (typeof body.pnl === "string" && body.pnl.trim() === "")) {
      return NextResponse.json({ error: "Введи результат закрытой сделки." }, { status: 400 });
    }
    const pnl = Number(body.pnl);
    if (!Number.isFinite(pnl) || Math.abs(pnl) > 100000000) {
      return NextResponse.json({ error: "Некорректный результат сделки." }, { status: 400 });
    }

    const tradedAt = body.tradedAt ? new Date(body.tradedAt) : new Date();
    if (Number.isNaN(tradedAt.getTime())) {
      return NextResponse.json({ error: "Некорректная дата сделки." }, { status: 400 });
    }

    const day = dateKey(tradedAt);
    const today = moscowDateKey();
    const startMs = new Date(data.settings.start_date + "T00:00:00Z").getTime();
    const lastPlanDate = new Date(startMs + (data.settings.duration_days - 1) * 86400000).toISOString().slice(0, 10);
    if (day < data.settings.start_date || day > today || day > lastPlanDate) {
      return NextResponse.json({ error: `Дата сделки должна быть внутри плана: ${data.settings.start_date} — ${lastPlanDate}, и не находиться в будущем.` }, { status: 400 });
    }

    await appendTrade({
      id: randomUUID(),
      traded_at: tradedAt.toISOString(),
      pnl: Math.round(pnl * 100) / 100,
      symbol: typeof body.symbol === "string" ? body.symbol.trim().slice(0, 30) || null : null,
      note: typeof body.note === "string" ? body.note.trim().slice(0, 500) || null : null,
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
