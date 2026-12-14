import { NextResponse } from "next/server";
import { getRecentDetectionEvents } from "@/lib/coins/baseline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = Number(searchParams.get("limit") ?? 100);
    const events = await getRecentDetectionEvents(Number.isFinite(limit) ? limit : 100);
    return NextResponse.json({ events, count: events.length }, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Detection history failed" }, { status: 500 });
  }
}
