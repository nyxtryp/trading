import { NextResponse } from "next/server";
import { GET as scanCoins } from "@/app/api/coins/route";
import { saveBaselineSamples, saveScannerEvents, type BaselineSample, type ScannerEventInput, type ScannerPriceSnapshot } from "@/lib/coins/baseline";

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
    if (!data.baselineSamples?.length) throw new Error("Market scan returned no baseline samples");
    // Persist the event journal even if baseline storage is temporarily degraded.
    const [baselineResult, journalResult] = await Promise.allSettled([
      saveBaselineSamples(data.baselineSamples, data.checkedAt),
      saveScannerEvents(data.candidates ?? [], data.checkedAt, data.priceSnapshots ?? []),
    ]);
    const saved = baselineResult.status === "fulfilled" ? baselineResult.value : null;
    const journal = journalResult.status === "fulfilled" ? journalResult.value : null;
    if (baselineResult.status === "rejected") console.error("Coin baseline save failed", baselineResult.reason);
    if (journalResult.status === "rejected") console.error("Coin event journal save failed", journalResult.reason);
    const ok = Boolean(saved && journal);
    console.log("Coin collection completed", { checkedAt: data.checkedAt, baselineOk: Boolean(saved), journalOk: Boolean(journal), ...(saved ?? {}), ...(journal ?? {}) });
    return NextResponse.json({
      ok, checkedAt: data.checkedAt, baselineOk: Boolean(saved), journalOk: Boolean(journal),
      ...(saved ?? {}), ...(journal ?? {}),
    }, { status: ok ? 200 : 207 });
  } catch (error) {
    console.error("Coin baseline collection failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Collection failed" }, { status: 502 });
  }
}
