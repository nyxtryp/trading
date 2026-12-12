import { NextResponse } from "next/server";
import { initializeSettings } from "@/lib/db";
import { moscowDateKey } from "@/lib/plan";

import { isAuthenticated } from "@/lib/auth";
export async function POST(request: Request) {
  if (!isAuthenticated(request)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const startDate = moscowDateKey();
    const created = await initializeSettings({
      initial_capital: 100,
      daily_rate: 0.03,
      duration_days: 180,
      start_date: startDate,
    });

    if (!created) {
      return NextResponse.json({ error: "План уже запущен. Его параметры нельзя изменить." }, { status: 409 });
    }
    return NextResponse.json({ ok: true, startDate });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
