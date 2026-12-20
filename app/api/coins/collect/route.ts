import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  return NextResponse.json({
    ok: false,
    disabled: true,
    reason: "Redis-backed event collection has been disabled. The live scanner uses Binance candle history directly.",
  }, { status: 410 });
}
