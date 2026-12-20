import { NextResponse } from "next/server";
import { calculateBaselineStats, type BaselineSample } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

export async function GET() {
  return NextResponse.json({
    enabled: false,
    storage: "binance-candles",
    message: "Личная 7-дневная норма рассчитывается напрямую по историческим свечам Binance в основном сканере; Redis-хранилище отключено.",
  }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { checkedAt?: string; samples?: BaselineSample[] };
    if (!body.checkedAt || !Array.isArray(body.samples) || body.samples.length > 350) {
      return NextResponse.json({ error: "Invalid baseline request" }, { status: 400 });
    }
    const stats = await calculateBaselineStats(body.samples, body.checkedAt);
    return NextResponse.json({ stats }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Baseline lookup failed" }, { status: 500 });
  }
}
