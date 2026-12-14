import { NextResponse } from "next/server";
import { getScannerEvents } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const requested = Number(url.searchParams.get("limit") ?? 100);
    const events = await getScannerEvents(Number.isFinite(requested) ? requested : 100);
    return NextResponse.json({ events, count: events.length }, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Scanner history failed" }, { status: 500 });
  }
}
