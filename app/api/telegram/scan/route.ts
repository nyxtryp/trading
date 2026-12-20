import { NextResponse } from "next/server";
import { get, put } from "@vercel/blob";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type FractalSignal = {
  symbol: string;
  type: "LOW" | "HIGH";
  direction: "LONG" | "SHORT";
  timeframe: "5m" | "15m" | "1h" | "4h" | "1d";
  level: number;
  levelLabel: "Поддержка" | "Сопротивление";
  price: number;
  target: number | null;
  potentialPct: number | null;
  confirmedAt: string;
  pivotGreen?: boolean;
  rightGreen?: boolean;
  pivotRed?: boolean;
  rightRed?: boolean;
  rejectionWick: boolean;
};

type ScanPayload = {
  checkedAt: string;
  scannedCount: number;
  eligibleMarketCount: number;
  fractalSignals: FractalSignal[];
};

async function readJson<T>(pathname: string): Promise<T | null> {
  const blob = await get(pathname, { access: "private" });
  if (!blob) return null;
  return JSON.parse(await new Response(blob.stream).text()) as T;
}

function price(value: number) {
  return value >= 1000 ? value.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : value >= 1 ? value.toFixed(5).replace(/0+$/, "").replace(/\.$/, "")
    : value.toPrecision(6);
}

function signalKey(signal: FractalSignal) {
  return [signal.symbol, signal.timeframe, signal.type, signal.confirmedAt].join("_");
}

async function sendTelegram(message: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error("Telegram credentials are not configured");
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json() as { ok?: boolean; description?: string };
  if (!response.ok || !result.ok) throw new Error(result.description || ("Telegram HTTP " + response.status));
}

export async function POST(request: Request) {
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return NextResponse.json({ error: "Vercel Blob is not configured" }, { status: 500 });
    }

    // Narrow public trigger: only scans Binance and sends actual new fractals
    // to the owner's configured chat. Blob throttling prevents repeated spam.
    const lockPath = "aicfa-telegram/control/last-run.json";
    const previous = await readJson<{ startedAt: number }>(lockPath);
    const now = Date.now();
    if (previous && now - previous.startedAt < 4 * 60 * 1000) {
      return NextResponse.json({ ok: true, skipped: "rate-limited", retryAfterMs: 4 * 60 * 1000 - (now - previous.startedAt) });
    }
    await put(lockPath, JSON.stringify({ startedAt: now }), {
      access: "private", addRandomSuffix: false, contentType: "application/json",
    });

    const scanUrl = new URL("/api/coins?rotationWindowMs=300000", request.url);
    const scanResponse = await fetch(scanUrl, { cache: "no-store", signal: AbortSignal.timeout(55000) });
    if (!scanResponse.ok) {
      const detail = await scanResponse.text();
      return NextResponse.json({ error: "Scanner request failed", status: scanResponse.status, detail: detail.slice(0, 300) }, { status: 502 });
    }
    const scan = await scanResponse.json() as ScanPayload;
    const fresh = Array.isArray(scan.fractalSignals) ? scan.fractalSignals : [];
    const groups = new Map<string, FractalSignal[]>();
    for (const signal of fresh) {
      const key = signal.symbol + ":" + signal.direction;
      const list = groups.get(key) ?? [];
      list.push(signal);
      groups.set(key, list);
    }

    let sent = 0, duplicates = 0, failed = 0;
    const errors: string[] = [];
    for (const [groupKey, signals] of groups) {
      const unseen: FractalSignal[] = [];
      for (const signal of signals) {
        const exists = await readJson<{ sentAt: string }>("aicfa-telegram/sent/" + signalKey(signal) + ".json");
        if (exists) duplicates++;
        else unseen.push(signal);
      }
      if (!unseen.length) continue;

      const first = unseen[0];
      const lines = [
        "AICFA · ФРАКТАЛ " + first.type + " / " + first.direction,
        "Монета: " + first.symbol,
        ...unseen.map(signal => [
          "Таймфрейм: " + signal.timeframe,
          "Уровень (" + signal.levelLabel + "): " + price(signal.level),
          "Цена при обнаружении: " + price(signal.price),
          signal.target && signal.potentialPct !== null
            ? "Потенциал до противоположного фрактала: " + signal.potentialPct.toFixed(2) + "% · цель " + price(signal.target)
            : "Потенциал: не рассчитан — противоположный фрактал не найден по нужную сторону цены",
          "Подтверждён: " + new Date(signal.confirmedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) + " МСК",
          "Свечи: средняя " + (signal.type === "LOW" ? (signal.pivotGreen ? "зелёная" : "красная") : (signal.pivotRed ? "красная" : "зелёная")) +
            ", правая " + (signal.type === "LOW" ? (signal.rightGreen ? "зелёная" : "красная") : (signal.rightRed ? "красная" : "зелёная")) +
            "; длинный фитиль: " + (signal.rejectionWick ? "да" : "нет"),
        ].join("\n")),
        "График: https://www.tradingview.com/chart/?symbol=BINANCE%3A" + first.symbol + ".P",
      ];
      try {
        await sendTelegram(lines.join("\n\n"));
        const sentAt = new Date().toISOString();
        for (const signal of unseen) {
          await put("aicfa-telegram/sent/" + signalKey(signal) + ".json", JSON.stringify({ sentAt, groupKey }), {
            access: "private", addRandomSuffix: false, contentType: "application/json",
          });
        }
        sent++;
      } catch (error) {
        failed++;
        errors.push(groupKey + ": " + (error instanceof Error ? error.message : "send failed"));
      }
    }

    return NextResponse.json({
      ok: true, checkedAt: scan.checkedAt, scannedCount: scan.scannedCount,
      eligibleMarketCount: scan.eligibleMarketCount, newFractals: fresh.length,
      messagesSent: sent, duplicateFractals: duplicates, failedMessages: failed, errors,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Telegram scan failed" }, { status: 500 });
  }
}
