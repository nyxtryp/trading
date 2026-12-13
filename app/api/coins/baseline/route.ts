import { NextResponse } from "next/server";
import { calculateBaselineStats, getBaselineSummary, type BaselineSample } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

export async function GET() {\n  try {\n    const summary = await getBaselineSummary();\n    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store, max-age=0" } });\n  } catch (error) {\n    return NextResponse.json({ error: error instanceof Error ? error.message : "Baseline status failed" }, { status: 500 });\n  }\n}\n\nexport async function POST(request: Request) {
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
