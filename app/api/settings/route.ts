import { NextResponse } from "next/server";
import { readAppData, writeAppData } from "@/lib/db";
import { moscowDateKey } from "@/lib/plan";

export async function POST() {
  try {
    const data = await readAppData();
    if (data.settings) return NextResponse.json({ error: "План уже запущен. Его параметры нельзя изменить." }, { status: 409 });

    const startDate = moscowDateKey();
    data.settings = { initial_capital: 100, daily_rate: 0.03, duration_days: 180, start_date: startDate };
    await writeAppData(data);
    return NextResponse.json({ ok: true, startDate });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}