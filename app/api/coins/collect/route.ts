import { NextResponse } from "next/server";
import { saveBaselineSamples, type BaselineSample } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const baseUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : "https://trading-nyxtryp1.vercel.app";
    const response = await fetch(`${baseUrl}/api/coins`, {
      cache: "no-store",
      signal: AbortSignal.timeout(58000),
    });
    if (!response.ok) throw new Error(`Market scan failed: HTTP ${response.status}`);
    const data = await response.json() as { checkedAt: string; baselineSamples?: BaselineSample[] };
    if (!data.baselineSamples?.length) throw new Error("Market scan returned no baseline samples");
    const saved = await saveBaselineSamples(data.baselineSamples, data.checkedAt);
    console.log("Coin baseline collection completed", { checkedAt: data.checkedAt, ...saved });
    return NextResponse.json({ ok: true, checkedAt: data.checkedAt, ...saved });
  } catch (error) {
    console.error("Coin baseline collection failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Collection failed" }, { status: 502 });
  }
}
