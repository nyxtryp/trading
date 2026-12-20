import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const emptyEvaluation = {
  m15: { samples: 0, positive: 0, winRate: null, averageReturn: null },
  m30: { samples: 0, positive: 0, winRate: null, averageReturn: null },
  h1: { samples: 0, positive: 0, winRate: null, averageReturn: null },
  h3: { samples: 0, positive: 0, winRate: null, averageReturn: null },
};

export async function GET() {
  return NextResponse.json({
    events: [],
    count: 0,
    evaluation: emptyEvaluation,
    storage: "disabled",
    message: "История событий и статистика исходов отключены вместе с Redis.",
  }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}

export async function POST() {
  return NextResponse.json({
    ok: false,
    disabled: true,
    message: "Сохранение журнала событий отключено.",
  }, { status: 410 });
}
