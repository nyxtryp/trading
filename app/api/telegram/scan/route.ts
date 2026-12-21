import { NextResponse } from "next/server";
import { get, put } from "@vercel/blob";
import { readTelegramRecipients } from "@/lib/telegram-access";
import { renderFractalChart } from "@/lib/fractal-chart";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type Kline = (string | number)[];
type Interval = "5m" | "15m" | "1h" | "4h" | "1d";
type FractalSignal = {
  symbol: string; type: "LOW" | "HIGH"; direction: "LONG" | "SHORT"; timeframe: Interval;
  level: number; levelLabel: "Поддержка" | "Сопротивление"; price: number; target: number;
  potentialPct: number; confirmedAt: string; pivotTime: number;
  pivotGreen?: boolean; rightGreen?: boolean; pivotRed?: boolean; rightRed?: boolean;
  rejectionWick: boolean; chartCandles: Kline[];
};
type Ticker = { symbol: string; lastPrice: string; quoteVolume: string };
type ExchangeSymbol = { symbol: string; quoteAsset: string; contractType: string; status: string };
type Fractal = {
  high: number | null; low: number | null; highAge: number | null; lowAge: number | null;
  highConfirmedAt: string | null; lowConfirmedAt: string | null;
  highPivotRed: boolean; highRightRed: boolean; highRejectionWick: boolean;
  lowPivotGreen: boolean; lowRightGreen: boolean; lowRejectionWick: boolean;
  highIndex: number | null; lowIndex: number | null; candles: Kline[];
};

const API = "https://fapi.binance.com";
const intervals: Interval[] = ["5m", "15m", "1h", "4h", "1d"];
const intervalMs: Record<Interval, number> = { "5m": 5 * 60_000, "15m": 15 * 60_000, "1h": 60 * 60_000, "4h": 4 * 60 * 60_000, "1d": 24 * 60 * 60_000 };
const CONFIRMATION_GRACE_MS = 90_000;
const excluded = new Set(["PAXGUSDT", "XAUTUSDT", "USDCUSDT", "FDUSDUSDT", "TUSDUSDT", "USDPUSDT", "DAIUSDT", "USDEUSDT", "USDSUSDT", "USTCUSDT"]);

async function readJson<T>(pathname: string): Promise<T | null> {
  const blob = await get(pathname, { access: "private" });
  if (!blob) return null;
  return JSON.parse(await new Response(blob.stream).text()) as T;
}
async function getJson<T>(path: string, cacheSeconds = 0): Promise<T> {
  const options = cacheSeconds > 0 ? { next: { revalidate: cacheSeconds }, signal: AbortSignal.timeout(12000) } : { cache: "no-store" as const, signal: AbortSignal.timeout(12000) };
  const response = await fetch(API + path, options);
  if (!response.ok) throw new Error("Binance HTTP " + response.status + " for " + path.split("?")[0]);
  return response.json() as Promise<T>;
}
async function pool<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length); let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) { const index = cursor++; if (index >= items.length) return; try { results[index] = await worker(items[index]); } catch { results[index] = null as R; } }
  }));
  return results;
}
function num(value: unknown) { return Number(value ?? 0); }
function detectFractals(data: Kline[], scanTime: number, timeframe: Interval): Fractal {
  const candles = data.filter(k => {
    const openTime = num(k[0]), open = num(k[1]), high = num(k[2]), low = num(k[3]), close = num(k[4]), closeTime = num(k[6]);
    return Number.isFinite(openTime) && Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close) && Number.isFinite(closeTime) && closeTime === openTime + intervalMs[timeframe] - 1 && closeTime < scanTime && openTime > 0 && low > 0 && high >= low && open > 0 && close > 0;
  });
  candles.sort((a, b) => num(a[0]) - num(b[0]));
  const highs: { price: number; index: number; confirmedAt: string; pivotRed: boolean; rightRed: boolean; wick: boolean }[] = [];
  const lows: { price: number; index: number; confirmedAt: string; pivotGreen: boolean; rightGreen: boolean; wick: boolean }[] = [];
  for (let i = 1; i < candles.length - 1; i++) {
    const pivot = candles[i], right = candles[i + 1], left = candles[i - 1];
    if (num(pivot[0]) - num(left[0]) !== intervalMs[timeframe] || num(right[0]) - num(pivot[0]) !== intervalMs[timeframe]) continue;
    const open = num(pivot[1]), high = num(pivot[2]), low = num(pivot[3]), close = num(pivot[4]);
    const leftHigh = num(left[2]), rightHigh = num(right[2]), leftLow = num(left[3]), rightLow = num(right[3]);
    const rightOpen = num(right[1]), rightClose = num(right[4]), range = high - low;
    const upperWick = range > 0 ? (high - Math.max(open, close)) / range : 0;
    const lowerWick = range > 0 ? (Math.min(open, close) - low) / range : 0;
    const confirmedAt = new Date(num(right[6])).toISOString();
    if (high > leftHigh && high > rightHigh) highs.push({ price: high, index: i, confirmedAt, pivotRed: close < open, rightRed: rightClose < rightOpen, wick: upperWick >= 0.35 });
    if (low < leftLow && low < rightLow) lows.push({ price: low, index: i, confirmedAt, pivotGreen: close > open, rightGreen: rightClose > rightOpen, wick: lowerWick >= 0.35 });
  }
  const h = highs.at(-1), l = lows.at(-1);
  return {
    high: h?.price ?? null, low: l?.price ?? null, highAge: h ? candles.length - 1 - h.index : null, lowAge: l ? candles.length - 1 - l.index : null,
    highConfirmedAt: h?.confirmedAt ?? null, lowConfirmedAt: l?.confirmedAt ?? null,
    highPivotRed: h?.pivotRed ?? false, highRightRed: h?.rightRed ?? false, highRejectionWick: h?.wick ?? false,
    lowPivotGreen: l?.pivotGreen ?? false, lowRightGreen: l?.rightGreen ?? false, lowRejectionWick: l?.wick ?? false,
    highIndex: h?.index ?? null, lowIndex: l?.index ?? null, candles,
  };
}
function price(value: number) {
  return value >= 1000 ? value.toLocaleString("en-US", { maximumFractionDigits: 2 }) : value >= 1 ? value.toFixed(5).replace(/0+$/, "").replace(/\\.$/, "") : value.toPrecision(6);
}
function isFreshConfirmation(confirmedAt: string, timeframe: Interval, scanTime: number) {
  const ageMs = scanTime - new Date(confirmedAt).getTime();
  return ageMs >= -60_000 && ageMs <= intervalMs[timeframe] + CONFIRMATION_GRACE_MS;
}
function signalKey(signal: FractalSignal) { return [signal.symbol, signal.timeframe, signal.type, signal.confirmedAt].join("_"); }

async function telegramRequest(method: "sendMessage" | "sendPhoto", chatId: string, message: string, image?: Uint8Array) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is missing");
  let response: Response;
  if (method === "sendPhoto" && image) {
    const form = new FormData(); form.set("chat_id", chatId); form.set("caption", message);
    form.set("photo", new Blob([new Uint8Array(image).buffer as ArrayBuffer], { type: "image/png" }), "aicfa-fractal.png");
    response = await fetch("https://api.telegram.org/bot" + token + "/sendPhoto", { method: "POST", body: form, signal: AbortSignal.timeout(20000) });
  } else {
    response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }), signal: AbortSignal.timeout(20000) });
  }
  const result = await response.json() as { ok?: boolean; description?: string; error_code?: number };
  if (!response.ok || !result.ok) throw new Error("Telegram " + method + " HTTP " + response.status + " code " + (result.error_code ?? "unknown") + ": " + (result.description ?? "unknown error"));
}
async function sendTelegramText(message: string): Promise<string[]> {
  const ownerChatId = process.env.TELEGRAM_CHAT_ID;
  if (!ownerChatId) throw new Error("TELEGRAM_CHAT_ID is missing");
  const recipients = await readTelegramRecipients(ownerChatId);
  const failed: string[] = [];
  for (const chatId of recipients) {
    try { await telegramRequest("sendMessage", chatId, message); }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error("[AICFA] Telegram text delivery failed", { chatId, reason });
      if (chatId === ownerChatId) throw error;
      failed.push(chatId + ": " + reason);
    }
  }
  return failed;
}
async function sendTelegram(message: string, image: Uint8Array): Promise<string[]> {
  const ownerChatId = process.env.TELEGRAM_CHAT_ID;
  if (!ownerChatId) throw new Error("TELEGRAM_CHAT_ID is missing");
  const recipients = await readTelegramRecipients(ownerChatId);
  const failed: string[] = [];
  for (const chatId of recipients) {
    try { await telegramRequest("sendPhoto", chatId, message, image); }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error("[AICFA] Telegram photo delivery failed", { chatId, reason });
      if (chatId === ownerChatId) throw error;
      failed.push(chatId + ": " + reason);
    }
  }
  return failed;
}
async function sendTelegramWithFallback(message: string, image: Uint8Array): Promise<{ failures: string[]; textFallback: boolean }> {
  try { return { failures: await sendTelegram(message, image), textFallback: false }; }
  catch (photoError) {
    console.error("[AICFA] Telegram photo send failed; trying text fallback", { reason: photoError instanceof Error ? photoError.message : String(photoError) });
    return { failures: await sendTelegramText(message), textFallback: true };
  }
}

export async function POST(request: Request) {
  const scanStartedAt = new Date();
  const deliveryDiagnostics: { symbol: string; timeframe: Interval; type: "LOW" | "HIGH"; confirmedAt: string; sendStartedAt: string; sentAt: string; delayMs: number }[] = [];
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) return NextResponse.json({ error: "Vercel Blob is not configured" }, { status: 500 });
    if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) return NextResponse.json({ error: "Telegram credentials are not configured" }, { status: 500 });
    let requestedSymbol: string | null = null, requestedTimeframe: Interval | null = null;
    try {
      const body = await request.json() as { symbol?: unknown; timeframe?: unknown };
      if (typeof body.timeframe === "string" && intervals.includes(body.timeframe as Interval)) requestedTimeframe = body.timeframe as Interval;
      if (typeof body.symbol === "string" && /^[A-Z0-9]{3,30}$/.test(body.symbol)) requestedSymbol = body.symbol;
    } catch { /* Empty body means a full manual scan. */ }
    if (!requestedTimeframe) {
      const lockPath = "aicfa-telegram/control/last-run.json", previous = await readJson<{ startedAt: number }>(lockPath), now = Date.now();
      if (previous && now - previous.startedAt < 4 * 60 * 1000) return NextResponse.json({ ok: true, skipped: "rate-limited", retryAfterMs: 4 * 60 * 1000 - (now - previous.startedAt) });
      await put(lockPath, JSON.stringify({ startedAt: now }), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    }
    const [exchange, tickers] = await Promise.all([
      getJson<{ symbols: ExchangeSymbol[] }>("/fapi/v1/exchangeInfo", 3600), getJson<Ticker[]>("/fapi/v1/ticker/24hr", 10),
    ]);
    const allowed = new Set(exchange.symbols.filter(s => s.quoteAsset === "USDT" && s.contractType === "PERPETUAL" && s.status === "TRADING").map(s => s.symbol));
    const liquidUniverse = tickers.filter(t => allowed.has(t.symbol) && !excluded.has(t.symbol) && num(t.quoteVolume) >= 100000).sort((a, b) => num(b.quoteVolume) - num(a.quoteVolume)).slice(0, 100);
    const universe = requestedSymbol ? liquidUniverse.filter(t => t.symbol === requestedSymbol) : liquidUniverse;
    const olderSymbols = new Set(universe.map(t => t.symbol));
    console.log("[AICFA] scan started", { timeframe: requestedTimeframe ?? "all", symbol: requestedSymbol ?? "universe", symbols: universe.length, at: new Date().toISOString() });
    let rawFractals = 0, messagesSent = 0, signalsSent = 0, failed = 0, imageFallbacks = 0;
    const errors: string[] = [], deliveryTasks: Promise<void>[] = [];
    let nextDeliveryStart = 0;
    const enqueueImmediateDelivery = (signal: FractalSignal) => {
      const task = (async () => {
        const markerPath = "aicfa-telegram/sent/" + signalKey(signal) + ".json";
        if (await readJson<{ sentAt: string }>(markerPath)) return;
        const waitMs = Math.max(0, nextDeliveryStart - Date.now()); nextDeliveryStart = Math.max(Date.now(), nextDeliveryStart) + 1100;
        if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
        const candleQuality = signal.type === "LOW" ? "зелёная/зелёная" : "красная/красная";
        const message = "AICFA · " + signal.type + " / " + signal.direction + " · " + signal.symbol +
          "\\nТаймфрейм: " + signal.timeframe +
          "\\nЭкстремум: " + new Date(signal.pivotTime).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) + " МСК" +
          "\\nПодтверждающая свеча: " + new Date(new Date(signal.confirmedAt).getTime() - intervalMs[signal.timeframe] + 1).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) + " МСК" +
          "\\nУровень: " + signal.levelLabel + " " + price(signal.level) +
          "\\nЦена при сигнале: " + price(signal.price) +
          "\\nПотенциал: " + signal.potentialPct.toFixed(2) + "% → " + price(signal.target) +
          "\\nПодтверждён: " + new Date(signal.confirmedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) + " МСК" +
          "\\nСвечи: " + candleQuality + " · фитиль ≥35%";
        const sendStartedAt = new Date();
        let chartImage: Uint8Array | null = null, renderError: string | null = null;
        try {
          chartImage = await renderFractalChart({ symbol: signal.symbol, direction: signal.direction, timeframe: signal.timeframe, type: signal.type, level: signal.level, target: signal.target, price: signal.price, potentialPct: signal.potentialPct, confirmedAt: signal.confirmedAt, pivotTime: signal.pivotTime, candles: signal.chartCandles });
        } catch (error) { renderError = error instanceof Error ? error.message : "PNG render failed"; console.error("[AICFA] chart render failed", { symbol: signal.symbol, timeframe: signal.timeframe, reason: renderError }); }
        const delivery = chartImage ? await sendTelegramWithFallback(message, chartImage) : { failures: await sendTelegramText(message), textFallback: true };
        if (renderError || delivery.textFallback) { imageFallbacks++; errors.push("PNG unavailable for " + signal.symbol + " " + signal.timeframe + "; text alert sent instead" + (renderError ? ": " + renderError : " (Telegram rejected the photo)")); }
        if (delivery.failures.length) errors.push(...delivery.failures.map(value => "recipient delivery failed: " + value));
        const sentAt = new Date();
        await put(markerPath, JSON.stringify({ sentAt: sentAt.toISOString() }), { access: "private", addRandomSuffix: false, contentType: "application/json" });
        deliveryDiagnostics.push({ symbol: signal.symbol, timeframe: signal.timeframe, type: signal.type, confirmedAt: signal.confirmedAt, sendStartedAt: sendStartedAt.toISOString(), sentAt: sentAt.toISOString(), delayMs: sentAt.getTime() - new Date(signal.confirmedAt).getTime() });
        messagesSent++; signalsSent++;
      })().catch(error => {
        failed++;
        const reason = error instanceof Error ? error.message : String(error);
        errors.push("Telegram signal " + signal.symbol + " " + signal.timeframe + ": " + reason);
        console.error("[AICFA] Telegram signal delivery failed", { symbol: signal.symbol, timeframe: signal.timeframe, type: signal.type, reason });
      });
      deliveryTasks.push(task);
    };
    const signals = (await pool(universe, 16, async ticker => {
      const requestedIntervals: Interval[] = requestedTimeframe ? [requestedTimeframe] : intervals;
      const results = await Promise.all(requestedIntervals.map(async timeframe => {
        try {
          const data = await getJson<Kline[]>("/fapi/v1/klines?symbol=" + ticker.symbol + "&interval=" + timeframe + "&limit=100");
          const evaluatedAt = Date.now();
          return [timeframe, detectFractals(data, evaluatedAt, timeframe), evaluatedAt] as const;
        } catch { return null; }
      }));
      const byTf = new Map<Interval, { fractal: Fractal; evaluatedAt: number }>();
      for (const result of results) if (result) byTf.set(result[0], { fractal: result[1], evaluatedAt: result[2] });
      const currentPrice = num(ticker.lastPrice), found: FractalSignal[] = [];
      for (const timeframe of intervals) {
        const snapshot = byTf.get(timeframe); if (!snapshot) continue;
        const fractal = snapshot.fractal, evaluatedAt = snapshot.evaluatedAt;
        if (fractal.low !== null && fractal.lowAge === 1 && fractal.lowConfirmedAt && isFreshConfirmation(fractal.lowConfirmedAt, timeframe, evaluatedAt)) {
          rawFractals++;
          const target = fractal.high !== null && fractal.high > currentPrice ? fractal.high : null;
          const potentialPct = target ? (target / currentPrice - 1) * 100 : null;
          if (fractal.lowPivotGreen && fractal.lowRightGreen && fractal.lowRejectionWick && target !== null && potentialPct !== null && potentialPct >= 1) found.push({
            symbol: ticker.symbol, type: "LOW", direction: "LONG", timeframe, level: fractal.low, levelLabel: "Поддержка", price: currentPrice, target, potentialPct,
            confirmedAt: fractal.lowConfirmedAt, pivotTime: num(fractal.candles[fractal.lowIndex!][0]), pivotGreen: fractal.lowPivotGreen, rightGreen: fractal.lowRightGreen,
            rejectionWick: fractal.lowRejectionWick, chartCandles: fractal.candles.slice(Math.max(0, fractal.lowIndex! - 20), fractal.lowIndex! + 2),
          });
        }
        if (fractal.high !== null && fractal.highAge === 1 && fractal.highConfirmedAt && isFreshConfirmation(fractal.highConfirmedAt, timeframe, evaluatedAt)) {
          rawFractals++;
          const target = fractal.low !== null && fractal.low < currentPrice ? fractal.low : null;
          const potentialPct = target ? ((currentPrice - target) / currentPrice) * 100 : null;
          if (fractal.highPivotRed && fractal.highRightRed && fractal.highRejectionWick && target !== null && potentialPct !== null && potentialPct >= 1) found.push({
            symbol: ticker.symbol, type: "HIGH", direction: "SHORT", timeframe, level: fractal.high, levelLabel: "Сопротивление", price: currentPrice, target, potentialPct,
            confirmedAt: fractal.highConfirmedAt, pivotTime: num(fractal.candles[fractal.highIndex!][0]), pivotRed: fractal.highPivotRed, rightRed: fractal.highRightRed,
            rejectionWick: fractal.highRejectionWick, chartCandles: fractal.candles.slice(Math.max(0, fractal.highIndex! - 20), fractal.highIndex! + 2),
          });
        }
      }
      for (const signal of found) enqueueImmediateDelivery(signal);
      return found;
    })).filter((x): x is FractalSignal[] => Array.isArray(x)).flat();
    await Promise.all(deliveryTasks);
    console.log("[AICFA] scan finished", { timeframe: requestedTimeframe ?? "all", scannedSymbols: universe.length, freshSignals: signals.length, messagesSent, failedMessages: failed, elapsedMs: Date.now() - scanStartedAt.getTime() });
    return NextResponse.json({ ok: true, scanStartedAt: scanStartedAt.toISOString(), scanFinishedAt: new Date().toISOString(), scannedSymbols: universe.length, olderTimeframeSymbols: olderSymbols.size, rawFractals, strongFractals: signals.length, freshSignals: signals.length, messagesSent, signalsSent, imageFallbacks, failedMessages: failed, errors, deliveryDiagnostics });
  } catch (error) {
    console.error("[AICFA] scan request failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Telegram scan failed" }, { status: 500 });
  }
}


export async function GET() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    return NextResponse.json({ tokenPresent: !!token, chatIdPresent: !!chatId }, { status: 500 });
  }
  const check = async (method: string, params = "") => {
    try {
      const response = await fetch("https://api.telegram.org/bot" + token + "/" + method + params, { signal: AbortSignal.timeout(12000), cache: "no-store" });
      const body = await response.json() as { ok?: boolean; description?: string; error_code?: number; result?: { username?: string; first_name?: string; id?: number; type?: string; title?: string } };
      return { httpStatus: response.status, ok: !!body.ok, errorCode: body.error_code ?? null, description: body.description ?? null, result: body.result ? { username: body.result.username, first_name: body.result.first_name, id: body.result.id, type: body.result.type, title: body.result.title } : null };
    } catch (error) {
      return { ok: false, description: error instanceof Error ? error.message : String(error) };
    }
  };
  const me = await check("getMe");
  const chat = me.ok ? await check("getChat", "?chat_id=" + encodeURIComponent(chatId)) : null;
  return NextResponse.json({ tokenPresent: true, chatIdPresent: true, getMe: me, getChat: chat });
}
