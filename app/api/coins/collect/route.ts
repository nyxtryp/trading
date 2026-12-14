import { NextResponse } from "next/server";
import { GET as scanCoins } from "@/app/api/coins/route";
import { saveBaselineSamples, saveScannerEvents, type BaselineSample, type ScannerEventInput } from "@/lib/coins/baseline";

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
    const data = await response.json() as { checkedAt: string; baselineSamples?: BaselineSample[]; candidates?: ScannerEventInput[] };
    if (!data.baselineSamples?.length) throw new Error("Market scan returned no baseline samples");
    const saved = await saveBaselineSamples(data.baselineSamples, data.checkedAt);
    const journal = await saveScannerEvents(data.candidates ?? [], data.checkedAt);
    console.log("Coin baseline collection completed", { checkedAt: data.checkedAt, ...saved, ...journal });
    return NextResponse.json({ ok: true, checkedAt: data.checkedAt, ...saved, ...journal });
  } catch (error) {
    console.error("Coin baseline collection failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Collection failed" }, { status: 502 });
  }
}
