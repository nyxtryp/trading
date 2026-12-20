import { NextResponse } from "next/server";
import { get, put } from "@vercel/blob";
import { readTelegramRecipients } from "@/lib/telegram-access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type Kline = (string | number)[];
type Interval = "5m" | "15m" | "1h" | "4h" | "1d";
type FractalSignal = {
  symbol: string;
  type: "LOW" | "HIGH";
  direction: "LONG" | "SHORT";
  timeframe: Interval;
  level: number;
  levelLabel: "Поддержка" | "Сопротивление";
  price: number;
  target: number;
  potentialPct: number;
  confirmedAt: string;
  pivotGreen?: boolean;
  rightGreen?: boolean;
  pivotRed?: boolean;
  rightRed?: boolean;
  rejectionWick: boolean;
};
type Ticker = { symbol: string; lastPrice: string; quoteVolume: string };
type ExchangeSymbol = { symbol: string; quoteAsset: string; contractType: string; status: string };
type Fractal = {
  high: number | null; low: number | null;
  highAge: number | null; lowAge: number | null;
  highConfirmedAt: string | null; lowConfirmedAt: string | null;
  highPivotRed: boolean; highRightRed: boolean; highRejectionWick: boolean;
  lowPivotGreen: boolean; lowRightGreen: boolean; lowRejectionWick: boolean;
};

const API = "https://fapi.binance.com";
const intervals: Interval[] = ["5m", "15m", "1h", "4h", "1d"];
const excluded = new Set(["PAXGUSDT", "XAUTUSDT", "USDCUSDT", "FDUSDUSDT", "TUSDUSDT", "USDPUSDT", "DAIUSDT", "USDEUSDT", "USDSUSDT", "USTCUSDT"]);

async function readJson<T>(pathname: string): Promise<T | null> {
  const blob = await get(pathname, { access: "private" });
  if (!blob) return null;
  return JSON.parse(await new Response(blob.stream).text()) as T;
}

async function getJson<T>(path: string, cacheSeconds = 0): Promise<T> {
  const options = cacheSeconds > 0
    ? { next: { revalidate: cacheSeconds }, signal: AbortSignal.timeout(12000) }
    : { cache: "no-store" as const, signal: AbortSignal.timeout(12000) };
  const response = await fetch(API + path, options);
  if (!response.ok) throw new Error("Binance HTTP " + response.status + " for " + path.split("?")[0]);
  return response.json() as Promise<T>;
}

async function pool<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try { results[index] = await worker(items[index]); }
      catch { results[index] = null as R; }
    }
  }));
  return results;
}

function num(value: unknown) { return Number(value ?? 0); }

function detectFractals(data: Kline[]): Fractal {
  const candles = data.slice(0, -1);
  const highs: { price: number; index: number; confirmedAt: string; pivotRed: boolean; rightRed: boolean; wick: boolean }[] = [];
  const lows: { price: number; index: number; confirmedAt: string; pivotGreen: boolean; rightGreen: boolean; wick: boolean }[] = [];
  for (let i = 1; i < candles.length - 1; i++) {
    const pivot = candles[i], right = candles[i + 1], left = candles[i - 1];
    const open = num(pivot[1]), high = num(pivot[2]), low = num(pivot[3]), close = num(pivot[4]);
    const rightOpen = num(right[1]), rightClose = num(right[4]);
    const range = high - low;
    const upperWick = range > 0 ? (high - Math.max(open, close)) / range : 0;
    const lowerWick = range > 0 ? (Math.min(open, close) - low) / range : 0;
    const confirmedAt = new Date(num(right[6])).toISOString();
    if (high > num(left[2]) && high > num(right[2])) {
      highs.push({ price: high, index: i, confirmedAt, pivotRed: close < open, rightRed: rightClose < rightOpen, wick: upperWick >= 0.35 });
    }
    if (low < num(left[3]) && low < num(right[3])) {
      lows.push({ price: low, index: i, confirmedAt, pivotGreen: close > open, rightGreen: rightClose > rightOpen, wick: lowerWick >= 0.35 });
    }
  }
  const h = highs.at(-1), l = lows.at(-1);
  return {
    high: h?.price ?? null, low: l?.price ?? null,
    highAge: h ? candles.length - 1 - h.index : null,
    lowAge: l ? candles.length - 1 - l.index : null,
    highConfirmedAt: h?.confirmedAt ?? null, lowConfirmedAt: l?.confirmedAt ?? null,
    highPivotRed: h?.pivotRed ?? false, highRightRed: h?.rightRed ?? false, highRejectionWick: h?.wick ?? false,
    lowPivotGreen: l?.pivotGreen ?? false, lowRightGreen: l?.rightGreen ?? false, lowRejectionWick: l?.wick ?? false,
  };
}

function price(value: number) {
  return value >= 1000 ? value.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : value >= 1 ? value.toFixed(5).replace(/0+$/, "").replace(/\.$/, "")
    : value.toPrecision(6);
}

function signalKey(signal: FractalSignal) {
  return [signal.symbol, signal.timeframe, signal.type, signal.confirmedAt].join("_");
}

async function sendTelegram(message: string): Promise<string[]> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const ownerChatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !ownerChatId) throw new Error("Telegram credentials are not configured");
  const recipients = await readTelegramRecipients(ownerChatId);
  const failed: string[] = [];
  for (const chatId of recipients) {
    const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(12000),
    });
    const result = await response.json() as { ok?: boolean; description?: string };
    if (!response.ok || !result.ok) {
      if (chatId === ownerChatId) throw new Error(result.description || ("Telegram HTTP " + response.status));
      failed.push(chatId + ": " + (result.description || ("HTTP " + response.status)));
    }
  }
  return failed;
}

export async function POST() {
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return NextResponse.json({ error: "Vercel Blob is not configured" }, { status: 500 });
    }
    if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) {
      return NextResponse.json({ error: "Telegram credentials are not configured" }, { status: 500 });
    }

    const lockPath = "aicfa-telegram/control/last-run.json";
    const previous = await readJson<{ startedAt: number }>(lockPath);
    const now = Date.now();
    if (previous && now - previous.startedAt < 4 * 60 * 1000) {
      return NextResponse.json({ ok: true, skipped: "rate-limited", retryAfterMs: 4 * 60 * 1000 - (now - previous.startedAt) });
    }
    await put(lockPath, JSON.stringify({ startedAt: now }), {
      access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json",
    });

    const [exchange, tickers] = await Promise.all([
      getJson<{ symbols: ExchangeSymbol[] }>("/fapi/v1/exchangeInfo", 3600),
      getJson<Ticker[]>("/fapi/v1/ticker/24hr", 10),
    ]);
    const allowed = new Set(exchange.symbols
      .filter(s => s.quoteAsset === "USDT" && s.contractType === "PERPETUAL" && s.status === "TRADING")
      .map(s => s.symbol));
    const universe = tickers.filter(t => allowed.has(t.symbol) && !excluded.has(t.symbol) && num(t.quoteVolume) >= 100000);
    const core = [...universe].sort((a, b) => num(b.quoteVolume) - num(a.quoteVolume)).slice(0, 40);
    const coreSymbols = new Set(core.map(t => t.symbol));
    const rotating = universe.filter(t => !coreSymbols.has(t.symbol)).sort((a, b) => a.symbol.localeCompare(b.symbol));
    const rotationSize = 80;
    const rotationSlot = Math.floor(Date.now() / (15 * 60 * 1000));
    const rotationOffset = rotating.length ? (rotationSlot * rotationSize) % rotating.length : 0;
    const rotatingSlice = Array.from({ length: Math.min(rotationSize, rotating.length) }, (_, i) => rotating[(rotationOffset + i) % rotating.length]);
    const olderSymbols = new Set([...core, ...rotatingSlice].map(t => t.symbol));

    let rawFractals = 0;
    const signals = (await pool(universe, 16, async ticker => {
      const requestedIntervals: Interval[] = olderSymbols.has(ticker.symbol) ? intervals : ["5m"];
      const results = await Promise.all(requestedIntervals.map(async timeframe => {
        try {
          const data = await getJson<Kline[]>("/fapi/v1/klines?symbol=" + ticker.symbol + "&interval=" + timeframe + "&limit=100");
          return [timeframe, detectFractals(data)] as const;
        } catch {
          return null;
        }
      }));
      const byTf = new Map<Interval, Fractal>();
      for (const result of results) if (result) byTf.set(result[0], result[1]);
      const currentPrice = num(ticker.lastPrice);
      const found: FractalSignal[] = [];
      for (const timeframe of intervals) {
        const fractal = byTf.get(timeframe);
        if (!fractal) continue;
        const maxAge = timeframe === "5m" ? 3 : timeframe === "15m" ? 2 : 1;
        if (fractal.low !== null && fractal.lowAge !== null && fractal.lowAge >= 1 && fractal.lowAge <= maxAge && fractal.lowConfirmedAt) {
          rawFractals++;
          const target = fractal.high !== null && fractal.high > currentPrice ? fractal.high : null;
          const potentialPct = target ? (target / currentPrice - 1) * 100 : null;
          if (fractal.lowPivotGreen && fractal.lowRightGreen && fractal.lowRejectionWick && target !== null && potentialPct !== null && potentialPct >= 1) {
            found.push({
              symbol: ticker.symbol, type: "LOW", direction: "LONG", timeframe,
              level: fractal.low, levelLabel: "Поддержка", price: currentPrice,
              target, potentialPct, confirmedAt: fractal.lowConfirmedAt,
              pivotGreen: fractal.lowPivotGreen, rightGreen: fractal.lowRightGreen,
              rejectionWick: fractal.lowRejectionWick,
            });
          }
        }
        if (fractal.high !== null && fractal.highAge !== null && fractal.highAge >= 1 && fractal.highAge <= maxAge && fractal.highConfirmedAt) {
          rawFractals++;
          const target = fractal.low !== null && fractal.low < currentPrice ? fractal.low : null;
          const potentialPct = target ? ((currentPrice - target) / currentPrice) * 100 : null;
          if (fractal.highPivotRed && fractal.highRightRed && fractal.highRejectionWick && target !== null && potentialPct !== null && potentialPct >= 1) {
            found.push({
              symbol: ticker.symbol, type: "HIGH", direction: "SHORT", timeframe,
              level: fractal.high, levelLabel: "Сопротивление", price: currentPrice,
              target, potentialPct, confirmedAt: fractal.highConfirmedAt,
              pivotRed: fractal.highPivotRed, rightRed: fractal.highRightRed,
              rejectionWick: fractal.highRejectionWick,
            });
          }
        }
      }
      return found;
    })).filter((x): x is FractalSignal[] => Array.isArray(x)).flat();

    const checked: { signal: FractalSignal; exists: boolean }[] = [];
    for (let offset = 0; offset < signals.length; offset += 25) {
      const slice = signals.slice(offset, offset + 25);
      const results = await Promise.all(slice.map(async signal => {
        try {
          const exists = await readJson<{ sentAt: string }>("aicfa-telegram/sent/" + signalKey(signal) + ".json");
          return { signal, exists: Boolean(exists) };
        } catch {
          return { signal, exists: true };
        }
      }));
      checked.push(...results);
    }
    const freshSignals = checked.filter(item => !item.exists).map(item => item.signal);
    const duplicates = checked.length - freshSignals.length;

    const groups = new Map<string, FractalSignal[]>();
    for (const signal of freshSignals) {
      const key = signal.symbol + ":" + signal.direction;
      const list = groups.get(key) ?? [];
      list.push(signal);
      groups.set(key, list);
    }

    const blocks: { groupKey: string; signals: FractalSignal[]; text: string }[] = [];
    for (const [groupKey, groupSignals] of groups) {
      const first = groupSignals[0];
      const details = groupSignals.map(signal => {
        const candleQuality = signal.type === "LOW" ? "зелёная/зелёная" : "красная/красная";
        return signal.timeframe + " · " + signal.levelLabel + " " + price(signal.level) +
          " · цена " + price(signal.price) + " · потенциал " + signal.potentialPct.toFixed(2) + "% → " + price(signal.target) +
          " · " + new Date(signal.confirmedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) +
          " МСК · свечи " + candleQuality + " · фитиль ≥35%";
      });
      blocks.push({
        groupKey,
        signals: groupSignals,
        text: "AICFA · " + first.type + " / " + first.direction + " · " + first.symbol +
          "\n" + details.join("\n") +
          "\nГрафик: https://www.tradingview.com/chart/?symbol=BINANCE%3A" + first.symbol + ".P",
      });
    }

    const messageBatches: { text: string; blocks: typeof blocks }[] = [];
    let currentBlocks: typeof blocks = [];
    let currentText = "";
    for (const block of blocks) {
      const nextText = currentText ? currentText + "\n\n" + block.text : block.text;
      if (currentText && nextText.length > 3500) {
        messageBatches.push({ text: currentText, blocks: currentBlocks });
        currentBlocks = [block];
        currentText = block.text;
      } else {
        currentBlocks.push(block);
        currentText = nextText;
      }
    }
    if (currentText) messageBatches.push({ text: currentText, blocks: currentBlocks });

    let messagesSent = 0, signalsSent = 0, failed = 0;
    const errors: string[] = [];
    for (let index = 0; index < messageBatches.length; index++) {
      const batch = messageBatches[index];
      try {
        const recipientFailures = await sendTelegram(batch.text);
        if (recipientFailures.length) errors.push(...recipientFailures.map(value => "recipient delivery failed: " + value));
        const sentAt = new Date().toISOString();
        const batchSignals = batch.blocks.flatMap(block => block.signals.map(signal => ({ signal, groupKey: block.groupKey })));
        for (let offset = 0; offset < batchSignals.length; offset += 25) {
          const writes = batchSignals.slice(offset, offset + 25).map(async item => {
            try {
              await put("aicfa-telegram/sent/" + signalKey(item.signal) + ".json", JSON.stringify({ sentAt, groupKey: item.groupKey }), {
                access: "private", addRandomSuffix: false, contentType: "application/json",
              });
            } catch (error) {
              errors.push("dedupe save " + item.signal.symbol + ": " + (error instanceof Error ? error.message : "write failed"));
            }
          });
          await Promise.all(writes);
        }
        messagesSent++;
        signalsSent += batchSignals.length;
      } catch (error) {
        failed++;
        errors.push("Telegram batch " + (index + 1) + ": " + (error instanceof Error ? error.message : "send failed"));
      }
      if (index < messageBatches.length - 1) await new Promise(resolve => setTimeout(resolve, 1000));
    }

    return NextResponse.json({
      ok: true, scannedSymbols: universe.length, olderTimeframeSymbols: olderSymbols.size,
      rawFractals, strongFractals: signals.length, messagesSent, signalsSent,
      duplicateFractals: duplicates, failedMessages: failed, errors,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Telegram scan failed" }, { status: 500 });
  }
}
