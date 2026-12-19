import { NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { getScannerEvents, getScannerEvaluationSummary, saveScannerEvents, type ScannerEventInput, type ScannerPriceSnapshot } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const requested = Number(url.searchParams.get("limit") ?? 100);
    const [events, evaluation] = await Promise.all([
      getScannerEvents(Number.isFinite(requested) ? requested : 100),
      getScannerEvaluationSummary(),
    ]);
    return NextResponse.json({ events, count: events.length, evaluation }, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Scanner history failed" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isAuthenticated(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const body = await request.json() as { checkedAt?: string; events?: ScannerEventInput[]; prices?: ScannerPriceSnapshot[] };
    if (!body.checkedAt || !Array.isArray(body.events) || body.events.length > 100 || (body.prices !== undefined && (!Array.isArray(body.prices) || body.prices.length > 350))) return NextResponse.json({ error: "Invalid scanner event batch" }, { status: 400 });
    const saved = await saveScannerEvents(body.events, body.checkedAt, body.prices ?? []);
    return NextResponse.json({ ok: true, ...saved }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Scanner history save failed" }, { status: 500 });
  }
}
