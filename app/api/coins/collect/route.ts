import { handleSchedule } from "@vercel/schedules";
import { saveBaselineSamples, type BaselineSample } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const maxDuration = 60;

export const POST = handleSchedule(async (metadata) => {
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
  console.log("Coin baseline collection completed", {
    schedule: metadata.name,
    scheduledAt: metadata.scheduledAt,
    checkedAt: data.checkedAt,
    ...saved,
  });
});
