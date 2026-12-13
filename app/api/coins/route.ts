import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Kline = (string | number)[];
type Candidate = {
  symbol: string;
  price: number;
  change24h: number;
  quoteVolume24h: number;
  volumeRatio: number;
  oiChange1h: number | null;
  funding: number | null;
  takerBuyRatio: number;
  support: number;
  resistance: number;
  change5m: number;
  score: number;
  signals: string[];
  entry: number;
  stop: number;
  target: number;
  structure: string;
};

const API = "https://fapi.binance.com";
const number = (v: unknown) => Number(v ?? 0);
const round = (v: number, digits = 6) => Number(v.toFixed(digits));

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(API + path, { cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`Binance returned ${response.status} for ${path.split("?")[0]}`);
  return response.json() as Promise<T>;
}

async function pool<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try { results[index] = await worker(items[index]); }
      catch { results[index] = null as R; }
    }
  });
  await Promise.all(runners);
  return results;
}

export async function GET() {
  const checkedAt = new Date().toISOString();
  try {
    const [exchange, tickers, premiums] = await Promise.all([
      getJson<{ symbols: { symbol: string; quoteAsset: string; contractType: string; status: string }[] }>("/fapi/v1/exchangeInfo"),
      getJson<{ symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string }[]>("/fapi/v1/ticker/24hr"),
      getJson<{ symbol: string; lastFundingRate: string; markPrice: string }[]>("/fapi/v1/premiumIndex"),
    ]);

    const allowed = new Set(exchange.symbols
      .filter(s => s.quoteAsset === "USDT" && s.contractType === "PERPETUAL" && s.status === "TRADING")
      .map(s => s.symbol));
    const premiumMap = new Map(premiums.map(p => [p.symbol, number(p.lastFundingRate)]));
    const universe = tickers
      .filter(t => allowed.has(t.symbol) && number(t.quoteVolume) >= 1_000_000)
      .sort((a, b) => number(b.quoteVolume) - number(a.quoteVolume))
      .slice(0, 120);

    let processedCount = 0;
    const scanned = await pool(universe, 8, async ticker => {
      const [klines, oi] = await Promise.all([
        getJson<Kline[]>(`/fapi/v1/klines?symbol=${ticker.symbol}&interval=5m&limit=25`),
        getJson<{ sumOpenInterest: string; timestamp: number }[]>(`/futures/data/openInterestHist?symbol=${ticker.symbol}&period=5m&limit=13`).catch(() => []),
      ]);
      if (!klines || klines.length < 22) return null;
      processedCount += 1;
      const closed = klines.slice(0, -1);
      const latest = closed[closed.length - 1];
      const prior = closed.slice(-21, -1);
      const latestQuote = number(latest[7]);
      const avgQuote = prior.reduce((sum, k) => sum + number(k[7]), 0) / Math.max(prior.length, 1);
      const volumeRatio = avgQuote > 0 ? latestQuote / avgQuote : 0;
      const price = number(ticker.lastPrice);
      const open = number(latest[1]);
      const close = number(latest[4]);
      const change5m = open > 0 ? (close / open - 1) * 100 : 0;
      const takerBuyRatio = number(latest[10]) / Math.max(number(latest[7]), 1);
      const lows = closed.slice(-24).map(k => number(k[3]));
      const highs = closed.slice(-24).map(k => number(k[2]));
      const support = Math.min(...lows);
      const resistance = Math.max(...highs);
      let oiChange1h: number | null = null;
      if (oi && oi.length >= 2) {
        const first = number(oi[0].sumOpenInterest);
        const last = number(oi[oi.length - 1].sumOpenInterest);
        if (first > 0) oiChange1h = (last / first - 1) * 100;
      }
      const funding = premiumMap.get(ticker.symbol) ?? null;
      const signals: string[] = [];
      // A price below support is not "near support": it has already lost the level.
      const supportDistance = support > 0 ? price / support - 1 : Number.POSITIVE_INFINITY;
      const nearSupport = support > 0 && supportDistance >= 0 && supportDistance <= 0.012;
      const breakout = resistance > 0 && price >= resistance * 0.997;
      if (volumeRatio >= 1.8) signals.push(`Объём 5m: ${round(volumeRatio, 1)}× от средней нормы`);
      if (oiChange1h !== null && oiChange1h >= 0.6) signals.push(`Open Interest за час: +${round(oiChange1h, 2)}%`);
      if (takerBuyRatio >= 0.55) signals.push(`Активность покупателей: taker buy ${round(takerBuyRatio * 100, 1)}%`);
      if (change5m >= 0.15) signals.push(`Положительный импульс 5m: +${round(change5m, 2)}%`);
      if (funding !== null && funding <= 0.00005) signals.push(`Funding нейтральный/отрицательный: ${round(funding * 100, 4)}%`);

      // Weighted anomaly strength: volume 25, OI 25, buyers 20, momentum 15, funding 5, structure 10.
      const volumeScore = volumeRatio >= 5 ? 25 : volumeRatio >= 3 ? 21 : volumeRatio >= 2 ? 15 : volumeRatio >= 1.8 ? 10 : 0;
      const oiScore = oiChange1h === null ? 0 : oiChange1h >= 5 ? 25 : oiChange1h >= 3 ? 21 : oiChange1h >= 1.5 ? 15 : oiChange1h >= 0.6 ? 8 : 0;
      const buyerScore = takerBuyRatio >= 0.68 ? 20 : takerBuyRatio >= 0.62 ? 17 : takerBuyRatio >= 0.58 ? 13 : takerBuyRatio >= 0.55 ? 8 : 0;
      const momentumScore = change5m >= 1.2 ? 15 : change5m >= 0.8 ? 13 : change5m >= 0.5 ? 10 : change5m >= 0.15 ? 6 : 0;
      const fundingScore = funding === null ? 0 : funding <= 0 ? 5 : funding <= 0.00005 ? 4 : funding <= 0.0001 ? 2 : 0;
      const structureScore = breakout ? 10 : nearSupport ? 8 : (price > support && price < resistance) ? 3 : 0;
      const score = Math.min(100, Math.round(volumeScore + oiScore + buyerScore + momentumScore + fundingScore + structureScore));
      const hasAnomaly = volumeRatio >= 1.8 || (oiChange1h !== null && oiChange1h >= 0.6) ||
        (takerBuyRatio >= 0.62 && change5m >= 0.15) || (change5m >= 0.8 && takerBuyRatio >= 0.55);
      if (!hasAnomaly) return null;
      const entry = price;
      // Keep the indicative LONG stop strictly below entry, even if the
      // latest ticker price is already below the candle-derived support.
      const supportStop = support > 0 && support < entry ? support * 0.997 : 0;
      const stop = supportStop > entry * 0.99 ? supportStop : entry * 0.99;
      const target = entry * 1.01;
      const structure = breakout ? "У верхней границы / возможный пробой" : nearSupport ? "Рядом с локальной поддержкой" : change5m > 0 ? "Положительный краткосрочный импульс" : "Аномалия есть, структура требует подтверждения";
      return {
        symbol: ticker.symbol, price, change24h: number(ticker.priceChangePercent),
        quoteVolume24h: number(ticker.quoteVolume), volumeRatio, oiChange1h,
        funding, takerBuyRatio, support, resistance, change5m, score, signals,
        entry, stop, target, structure,
      } satisfies Candidate;
    });

    const candidates = scanned.filter((x): x is Candidate => Boolean(x))
      .sort((a, b) => b.score - a.score || b.volumeRatio - a.volumeRatio)
      .slice(0, 30);

    return NextResponse.json({
      checkedAt,
      source: "Binance USDⓈ-M Futures public market data",
      universeSize: universe.length,
      scannedCount: processedCount,
      requestedCount: universe.length,
      unavailableCount: Math.max(0, universe.length - processedCount),
      candidates,
      limitations: [
        "Социальные упоминания не входят в этот бесплатный рыночный скан.",
        "OI — изменение по доступной истории 5m; если Binance не вернул историю, показатель отмечен как недоступный.",
        "Поддержка и сопротивление рассчитаны по последним закрытым свечам 5m; цена ниже поддержки не считается нахождением у поддержки.",
        "Стоп и цель — только ценовые ориентиры. Сканер не рассчитывает размер позиции, комиссии, усреднения или риск в процентах капитала.",
        "Сканер ищет аномалии, а не подтверждённый сигнал по всем таймфреймам и не гарантирует прибыль или исполнение входа."
      ],
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Не удалось получить данные Binance",
      checkedAt,
    }, { status: 502 });
  }
}
