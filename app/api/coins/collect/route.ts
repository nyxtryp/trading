import { NextResponse } from "next/server";
import { GET as scanCoins } from "@/app/api/coins/route";
import { saveScannerEvents, type ScannerEventInput, type ScannerPriceSnapshot } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    // Call the market scanner directly inside this function. This avoids an
    // extra HTTP hop through the project's SSO-protected deployment URL.
    const response = await scanCoins(new Request("https://internal/api/coins?rotationWindowMs=900000"));
    if (!response.ok) throw new Error(`Market scan failed: HTTP ${response.status}`);
    const data = await response.json() as { checkedAt: string; baselineSamples?: BaselineSample[]; candidates?: ScannerEventInput[]; priceSnapshots?: ScannerPriceSnapshot[] };
    const journal = await saveScannerEvents(data.candidates ?? [], data.checkedAt, data.priceSnapshots ?? []);
    console.log("Coin collection completed", { checkedAt: data.checkedAt, journalOk: true, ...journal });
    return NextResponse.json({ ok: true, checkedAt: data.checkedAt, baselineMode: "binance-7d-candles", journalOk: true, ...journal }, { status: 200 });
  } catch (error) {
    console.error("Coin baseline collection failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Collection failed" }, { status: 502 });
  }
}
