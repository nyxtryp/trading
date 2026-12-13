import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
type Kline = (string | number)[];
type Candidate = {
  symbol: string; price: number; change24h: number; quoteVolume24h: number;
  volumeRatio1m: number; volumeRatio5m: number; volumeRatio15m: number;
  oiChange1h: number | null; funding: number | null; takerBuyRatio: number;
  support: number; resistance: number; change1m: number; change5m: number;
  change15m: number; change1h: number; score: number; signals: string[];
  entry: number; stop: number; target: number; structure: string;
  stage: "early" | "pre-pump" | "impulse" | "extended" | "bearish";
  timeframeStatus: { "1h": string; "15m": string; "5m": string; "1m": string };
  extension15m: number;
};
const API = "https://fapi.binance.com";
const number = (v: unknown) => Number(v ?? 0);
const round = (v: number, digits = 2) => Number(v.toFixed(digits));
async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(API + path, { cache: "no-store", signal: AbortSignal.timeout(14000) });
  if (!response.ok) throw new Error(`Binance returned ${response.status} for ${path.split("?")[0]}`);
  return response.json() as Promise<T>;
}
function closedCandles(data: Kline[]) { return data.slice(0, -1); }
function volumeRatio(data: Kline[], lookback: number) {
  const candles = closedCandles(data);
  if (candles.length < lookback + 1) return 0;
  const last = number(candles[candles.length - 1][7]);
  const prior = candles.slice(-(lookback + 1), -1);
  const avg = prior.reduce((sum, k) => sum + number(k[7]), 0) / prior.length;
  return avg > 0 ? last / avg : 0;
}
function returnPct(data: Kline[], periods: number) {
  const candles = closedCandles(data);
  if (candles.length < periods) return 0;
  const first = number(candles[candles.length - periods][1]);
  const last = number(candles[candles.length - 1][4]);
  return first > 0 ? (last / first - 1) * 100 : 0;
}
function buyRatio(data: Kline[]) {
  const candles = closedCandles(data);
  const last = candles[candles.length - 1];
  return last ? number(last[10]) / Math.max(number(last[7]), 1) : 0;
}
async function pool<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try { results[index] = await worker(items[index]); } catch { results[index] = null as R; }
    }
  }));
  return results;
}
export async function GET() {
  const checkedAt = new Date().toISOString();
  try {
    const [exchange, tickers, premiums] = await Promise.all([
      getJson<{ symbols: { symbol: string; quoteAsset: string; contractType: string; status: string }[] }>("/fapi/v1/exchangeInfo"),
      getJson<{ symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string }[]>("/fapi/v1/ticker/24hr"),
      getJson<{ symbol: string; lastFundingRate: string }[]>("/fapi/v1/premiumIndex"),
    ]);
    const allowed = new Set(exchange.symbols.filter(s => s.quoteAsset === "USDT" && s.contractType === "PERPETUAL" && s.status === "TRADING").map(s => s.symbol));
    const premiumMap = new Map(premiums.map(p => [p.symbol, number(p.lastFundingRate)]));
    const universe = tickers.filter(t => allowed.has(t.symbol) && number(t.quoteVolume) >= 1_000_000)
      .sort((a, b) => number(b.quoteVolume) - number(a.quoteVolume)).slice(0, 120);
    let processedCount = 0;
    const scanned = await pool(universe, 12, async ticker => {
      const symbol = ticker.symbol;
      const [m1, m5, m15, h1, oi] = await Promise.all([
        getJson<Kline[]>(`/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=36`),
        getJson<Kline[]>(`/fapi/v1/klines?symbol=${symbol}&interval=5m&limit=25`),
        getJson<Kline[]>(`/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=20`),
        getJson<Kline[]>(`/fapi/v1/klines?symbol=${symbol}&interval=1h&limit=8`),
        getJson<{ sumOpenInterest: string; timestamp: number }[]>(`/futures/data/openInterestHist?symbol=${symbol}&period=5m&limit=13`).catch(() => []),
      ]);
      if (m1.length < 32 || m5.length < 22 || m15.length < 17 || h1.length < 5) return null;
      processedCount++;
      const v1 = volumeRatio(m1, 30), v5 = volumeRatio(m5, 20), v15 = volumeRatio(m15, 15);
      const change1m = returnPct(m1, 1), change5m = returnPct(m5, 1);
      const change15m = returnPct(m15, 1), change1h = returnPct(h1, 1);
      const takerBuyRatio = buyRatio(m5), price = number(ticker.lastPrice);
      const funding = premiumMap.get(symbol) ?? null;
      const closed5 = closedCandles(m5);
      const support = Math.min(...closed5.slice(-20).map(k => number(k[3])));
      const resistance = Math.max(...closed5.slice(-20).map(k => number(k[2])));
      const oiChange1h = oi.length >= 2 && number(oi[0].sumOpenInterest) > 0
        ? (number(oi[oi.length - 1].sumOpenInterest) / number(oi[0].sumOpenInterest) - 1) * 100 : null;
      const nearResistance = resistance > 0 && price <= resistance * 1.008 && price >= resistance * 0.985;
      const nearSupport = support > 0 && price >= support && price <= support * 1.015;
      const breakout = resistance > 0 && price > resistance * 1.001;
      const signals: string[] = [];
      if (v1 >= 2) signals.push(`Объём 1m: ${round(v1, 1)}× от собственной нормы`);
      if (v5 >= 1.8) signals.push(`Объём 5m: ${round(v5, 1)}× от собственной нормы`);
      if (v15 >= 1.8) signals.push(`Объём 15m: ${round(v15, 1)}× от собственной нормы`);
      if (oiChange1h !== null && oiChange1h >= 0.8) signals.push(`Open Interest Binance Futures: +${round(oiChange1h)}% за час`);
      if (takerBuyRatio >= 0.56) signals.push(`Преобладают покупки taker: ${round(takerBuyRatio * 100, 1)}%`);
      if (funding !== null && funding <= 0.00005) signals.push("Funding пока не перегрет в сторону LONG");
      if (nearResistance) signals.push("Цена сжалась у верхней границы диапазона");
      if (breakout) signals.push("Цена вышла выше локального максимума 5m");
      if (change1m > 0.12 && change5m > 0) signals.push("Краткосрочное ускорение цены подтверждено на 1m/5m");
      const anomaly = v1 >= 2.5 || v5 >= 2 || v15 >= 2 || (oiChange1h !== null && oiChange1h >= 1.2) ||
        (takerBuyRatio >= 0.64 && change1m > 0) || (change1m >= 0.35 && change5m > 0.25);
      if (!anomaly) return null;
      const bearish = change1m <= -2 || change5m <= -2 ||
        (change1m <= -0.8 && takerBuyRatio < 0.45) ||
        (change5m <= -1.2 && takerBuyRatio < 0.48) ||
        (price < support * 0.999 && takerBuyRatio < 0.48 && change5m < 0) ||
        (takerBuyRatio < 0.45 && change5m < 0 && change15m < 0);
      if (bearish) signals.push("Аномалия сопровождается давлением продавцов — не LONG-кандидат");
      const volumeScore = Math.min(28, Math.max(v1 / 4, v5 / 4, v15 / 4) * 28);
      const oiScore = oiChange1h === null ? 0 : Math.min(24, Math.max(0, oiChange1h) * 6);
      const buyerScore = Math.max(0, Math.min(18, (takerBuyRatio - 0.5) * 100));
      const momentumScore = Math.max(0, Math.min(12, change1m * 12 + change5m * 2));
      const fundingScore = funding === null ? 0 : funding <= 0 ? 5 : funding <= 0.00005 ? 4 : funding <= 0.0001 ? 2 : 0;
      const structureScore = (nearResistance ? 5 : 0) + (nearSupport ? 3 : 0) + (breakout ? 2 : 0);
      const timeframeScore = (change1h > 0 ? 2 : 0) + (change15m > 0 ? 2 : 0) + (change5m > 0 ? 2 : 0) + (change1m > 0 ? 2 : 0);
      const score = Math.max(0, Math.min(100, Math.round(volumeScore + oiScore + buyerScore + momentumScore + fundingScore + structureScore + timeframeScore - (bearish ? 25 : 0))));
      const alreadyExtended = change15m >= 5 || change1h >= 12;
      const impulse = change5m >= 0.7 || (change1m >= 0.35 && v1 >= 2.5);
      const prePump = !alreadyExtended && (nearResistance || nearSupport) && (oiChange1h ?? 0) >= 0.8;
      const stage: Candidate["stage"] = bearish ? "bearish" : alreadyExtended ? "extended" : impulse ? "impulse" : prePump ? "pre-pump" : "early";
      const structure = breakout ? "Ранний выход выше локального максимума" : nearResistance ? "Поджатие к сопротивлению" : nearSupport ? "Реакция от поддержки" : "Аномалия без завершённой структуры";
      const entry = price;
      const stop = Math.min(price * 0.99, support > 0 && support < price ? support * 0.997 : price * 0.99);
      return {
        symbol, price, change24h: number(ticker.priceChangePercent), quoteVolume24h: number(ticker.quoteVolume),
        volumeRatio1m: round(v1, 2), volumeRatio5m: round(v5, 2), volumeRatio15m: round(v15, 2),
        oiChange1h: oiChange1h === null ? null : round(oiChange1h), funding, takerBuyRatio: round(takerBuyRatio, 4),
        support, resistance, change1m: round(change1m), change5m: round(change5m), change15m: round(change15m), change1h: round(change1h),
        score, signals, entry, stop, target: entry * 1.01, structure, stage, extension15m: round(change15m),
        timeframeStatus: {
          "1h": change1h > 0 ? "Рост" : "Слабость/снижение",
          "15m": change15m > 0 ? "Рост" : "Слабость/снижение",
          "5m": change5m > 0 ? "Рост" : "Слабость/снижение",
          "1m": change1m > 0 ? "Рост" : "Слабость/снижение",
        },
      } satisfies Candidate;
    });
    const priority = (stage: Candidate["stage"]) => stage === "bearish" || stage === "extended" ? 1 : 0;
    const candidates = scanned.filter((x): x is Candidate => Boolean(x))
      .sort((a, b) => priority(a.stage) - priority(b.stage) || b.score - a.score).slice(0, 40);
    return NextResponse.json({
      checkedAt, source: "Binance USDⓈ-M Futures public market data",
      universeSize: universe.length, scannedCount: processedCount, requestedCount: universe.length,
      unavailableCount: Math.max(0, universe.length - processedCount), candidates,
      limitations: [
        "Социальные упоминания, уникальные авторы и обсуждения пока не подключены: бесплатного надёжного общего источника для них в этом сканере нет.",
        "OI берётся из истории Binance Futures 5m; если Binance не отдаёт историю, показатель помечается как недоступный.",
        "Объём сравнивается с предыдущими закрытыми свечами этой же монеты на 1m, 5m и 15m — это отклонение от её собственной недавней нормы.",
        "Аномалии с явным давлением продавцов остаются видимыми для наблюдения, но помечаются отдельно и опускаются ниже LONG-направленных кандидатов.",
        "1H/15M/5M/1M показывают направление структуры, но не заменяют полноценный анализ стакана, CVD и ликвидаций.",
        "Стоп и цель +1% — ценовые ориентиры, не расчёт размера позиции, комиссий или риска капитала. Сканер не является торговым сигналом."
      ],
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Не удалось получить данные Binance", checkedAt }, { status: 502 });
  }
}
