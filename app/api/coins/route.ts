import { NextResponse } from "next/server";
import { calculateBaselineStats, type BaselineSample, type BaselineStats } from "@/lib/coins/baseline";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Kline = (string | number)[];
type SocialSignal = { profiles: number; boosts: number; takeovers: number; links: number; score: number };
type FractalPoint = { high: number | null; low: number | null; highAge: number | null; lowAge: number | null; highConfirmedAt: string | null; lowConfirmedAt: string | null; higherLows: boolean; lowPivotGreen: boolean; lowRightGreen: boolean; highPivotRed: boolean; highRightRed: boolean; lowRejectionWick: boolean; highRejectionWick: boolean };
type FractalMap = { "1m": FractalPoint; "5m": FractalPoint; "15m": FractalPoint; "1h": FractalPoint; "4h": FractalPoint; "1d": FractalPoint };
type Candidate = {
  symbol: string; price: number; change24h: number; change3h: number; change6h: number; quoteVolume24h: number;
  volumeRatio1m: number; volumeRatio5m: number; volumeRatio15m: number; sustainedVolumeRatio: number;
  largeTradeCount: number; largeTradeVolumeRatio: number; largeBuyShare: number; largeTradeSampled: boolean; compression1h: number; compression4h: number;
  oiChange1h: number | null; funding: number | null; takerBuyRatio: number;
  support: number; resistance: number; change1m: number; change5m: number;
  change15m: number; change1h: number; score: number; signals: string[];
  entry: number; stop: number; target: number; structure: string;
  stage: "early" | "pre-pump" | "impulse" | "pullback" | "extended" | "bearish" | "absorption";
  timeframeStatus: { "1h": string; "15m": string; "5m": string; "1m": string };
  extension15m: number; social: SocialSignal; fractals: FractalMap; fractalSetup: boolean; fractalScore: number; fractalReversal: boolean; freshFractalTimeframes: string[];
  personalBaselineScore?: number; baselineSamples?: number; relativeVolume1m?: number | null; relativeVolume5m?: number | null; relativeVolume15m?: number | null; baselineSignals?: string[];
};
type Ticker = { symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string };
type ExchangeSymbol = { symbol: string; quoteAsset: string; contractType: string; status: string; onboardDate?: number };
const API = "https://fapi.binance.com";
const DEX = "https://api.dexscreener.com";
const number = (v: unknown) => Number(v ?? 0);
const round = (v: number, digits = 2) => Number(v.toFixed(digits));
class MarketHttpError extends Error {
  constructor(public status: number, public retryAfterMs = 0, path = "") {
    super(`HTTP ${status} for ${path.split("?")[0]}`);
    this.name = "MarketHttpError";
  }
}
async function getJson<T>(base: string, path: string, timeout = 12000, cacheSeconds = 0): Promise<T> {
  const requestOptions = cacheSeconds > 0
    ? { next: { revalidate: cacheSeconds }, signal: AbortSignal.timeout(timeout) }
    : { cache: "no-store" as const, signal: AbortSignal.timeout(timeout) };
  const response = await fetch(base + path, requestOptions);
  if (!response.ok) {
    const retryHeader = response.headers.get("retry-after");
    const retrySeconds = retryHeader ? Number(retryHeader) : NaN;
    const retryDate = retryHeader && !Number.isFinite(retrySeconds) ? Date.parse(retryHeader) - Date.now() : 0;
    const retryAfterMs = Number.isFinite(retrySeconds) ? retrySeconds * 1000 : Math.max(0, retryDate || 0);
    throw new MarketHttpError(response.status, retryAfterMs, path);
  }
  return response.json() as Promise<T>;
}
async function getJsonWithRetry<T>(base: string, path: string, timeout = 12000, attempts = 3, cacheSeconds = 0): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await getJson<T>(base, path, timeout, cacheSeconds);
    } catch (error) {
      lastError = error;
      // Binance 418 is an IP ban and 429 is a rate limit. Retrying either
      // immediately increases pressure and can extend the ban window.
      if (error instanceof MarketHttpError && (error.status === 418 || error.status === 429 || error.status < 500)) throw error;
      if (attempt + 1 < attempts) {
        const serverDelay = error instanceof MarketHttpError ? error.retryAfterMs : 0;
        const delay = Math.min(10000, Math.max(serverDelay, 500 * (2 ** attempt)));
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Market data request failed");
}
function closedCandles(data: Kline[], scanTime: number) { return data.filter(k => Number.isFinite(number(k[6])) && number(k[6]) < scanTime); }
function findFractals(data: Kline[], scanTime: number): FractalPoint {
  // Three-candle pivot, confirmed only after the right candle closes.
  // Candle colors and wick size grade quality; they never gate geometry.
  const candles = closedCandles(data, scanTime);
  const highs: { price: number; index: number; confirmedAt: string; pivotRed: boolean; rightRed: boolean; rejectionWick: boolean }[] = [];
  const lows: { price: number; index: number; confirmedAt: string; pivotGreen: boolean; rightGreen: boolean; rejectionWick: boolean }[] = [];
  for (let i = 1; i < candles.length - 1; i++) {
    const pivot = candles[i], right = candles[i + 1];
    const open = number(pivot[1]), high = number(pivot[2]), low = number(pivot[3]), close = number(pivot[4]);
    const leftHigh = number(candles[i - 1][2]), rightHigh = number(right[2]);
    const leftLow = number(candles[i - 1][3]), rightLow = number(right[3]);
    const rightOpen = number(right[1]), rightClose = number(right[4]);
    const range = high - low;
    const upperWickRatio = range > 0 ? (high - Math.max(open, close)) / range : 0;
    const lowerWickRatio = range > 0 ? (Math.min(open, close) - low) / range : 0;
    const confirmedAt = new Date(number(right[6])).toISOString();
    if (high > 0 && high > leftHigh && high > rightHigh) highs.push({ price: high, index: i, confirmedAt, pivotRed: close < open, rightRed: rightClose < rightOpen, rejectionWick: upperWickRatio >= 0.35 });
    if (low > 0 && low < leftLow && low < rightLow) lows.push({ price: low, index: i, confirmedAt, pivotGreen: close > open, rightGreen: rightClose > rightOpen, rejectionWick: lowerWickRatio >= 0.35 });
  }
  const latestHigh = highs.at(-1) ?? null, latestLow = lows.at(-1) ?? null, previousLow = lows.at(-2) ?? null;
  return {
    high: latestHigh?.price ?? null, low: latestLow?.price ?? null,
    highConfirmedAt: latestHigh?.confirmedAt ?? null, lowConfirmedAt: latestLow?.confirmedAt ?? null,
    highAge: latestHigh ? candles.length - 1 - latestHigh.index : null,
    lowAge: latestLow ? candles.length - 1 - latestLow.index : null,
    higherLows: Boolean(latestLow && previousLow && latestLow.price > previousLow.price),
    lowPivotGreen: latestLow?.pivotGreen ?? false, lowRightGreen: latestLow?.rightGreen ?? false,
    highPivotRed: latestHigh?.pivotRed ?? false, highRightRed: latestHigh?.rightRed ?? false,
    lowRejectionWick: latestLow?.rejectionWick ?? false, highRejectionWick: latestHigh?.rejectionWick ?? false,
  };
}
function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function volumeRatio(data: Kline[], lookback: number, scanTime: number) {
  const candles = closedCandles(data, scanTime);
  if (candles.length < lookback + 1) return 0;
  const current = number(candles[candles.length - 1][7]);
  const baseline = median(candles.slice(-(lookback + 1), -1).map(k => number(k[7])));
  return baseline > 0 ? current / baseline : 0;
}
function returnPct(data: Kline[], periods: number, scanTime: number) {
  const candles = closedCandles(data, scanTime);
  if (candles.length <= periods) return 0;
  const previousClose = number(candles[candles.length - periods - 1][4]);
  const lastClose = number(candles[candles.length - 1][4]);
  return previousClose > 0 ? (lastClose / previousClose - 1) * 100 : 0;
}
function recentVolumeAcceleration(data: Kline[], scanTime: number) {
  const candles = closedCandles(data, scanTime);
  if (candles.length < 22) return 0;
  const recent = candles.slice(-3).map(k => number(k[7]));
  const baseline = median(candles.slice(-21, -3).map(k => number(k[7])));
  return baseline > 0 ? (recent.reduce((a, b) => a + b, 0) / recent.length) / baseline : 0;
}
function aggregateBuyRatio(data: Kline[], scanTime: number) {
  const candles = closedCandles(data, scanTime).slice(-3);
  const quoteVolume = candles.reduce((sum, k) => sum + number(k[7]), 0);
  const takerBuy = candles.reduce((sum, k) => sum + number(k[10]), 0);
  return quoteVolume > 0 ? takerBuy / quoteVolume : 0.5;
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
type DexFeedItem = { chainId?: string; tokenAddress?: string; description?: string | null; links?: { type?: string; label?: string; url?: string }[] };
type DexPair = { chainId?: string; baseToken?: { address?: string; symbol?: string }; liquidity?: { usd?: number } | null; volume?: { h24?: number } };
type AggTrade = { p: string; q: string; m: boolean; T: number };
function rangeCompression(data: Kline[], lookback: number, scanTime: number) {
  const candles = closedCandles(data, scanTime);
  if (candles.length < lookback + 1) return 1;
  const current = number(candles[candles.length - 1][2]) - number(candles[candles.length - 1][3]);
  const baseline = candles.slice(-(lookback + 1), -1).map(k => number(k[2]) - number(k[3])).reduce((sum, value) => sum + value, 0) / lookback;
  return baseline > 0 ? current / baseline : 1;
}
function largeTradeMetrics(trades: AggTrade[]) {
  const values = trades.map(t => ({ notional: number(t.p) * number(t.q), buy: !t.m })).filter(t => t.notional > 0);
  const medianNotional = median(values.map(t => t.notional));
  const threshold = Math.max(medianNotional * 5, 2000);
  const large = values.filter(t => t.notional >= threshold);
  const largeTotal = large.reduce((sum, t) => sum + t.notional, 0);
  const largeBuy = large.filter(t => t.buy).reduce((sum, t) => sum + t.notional, 0);
  return { largeTradeCount: large.length, largeTradeVolumeRatio: values.reduce((sum, t) => sum + t.notional, 0) > 0 ? largeTotal / values.reduce((sum, t) => sum + t.notional, 0) : 0, largeBuyShare: largeTotal > 0 ? largeBuy / largeTotal : 0 };
}
async function fetchSocialSignals(): Promise<Map<string, SocialSignal>> {
  const empty = new Map<string, SocialSignal>();
  try {
    const [profiles, boosts, takeovers, topBoosts] = await Promise.all([
      getJson<DexFeedItem[]>(DEX, "/token-profiles/latest/v1", 8000, 300).catch(() => []),
      getJson<DexFeedItem[]>(DEX, "/token-boosts/latest/v1", 8000, 300).catch(() => []),
      getJson<DexFeedItem[]>(DEX, "/community-takeovers/latest/v1", 8000, 300).catch(() => []),
      getJson<DexFeedItem[]>(DEX, "/token-boosts/top/v1", 8000, 300).catch(() => []),
    ]);
    const kinds = new Map<string, { chainId: string; address: string; profiles: number; boosts: number; takeovers: number; links: number }>();
    const add = (items: DexFeedItem[], kind: "profiles" | "boosts" | "takeovers") => {
      for (const item of items.slice(0, 100)) {
        if (!item.chainId || !item.tokenAddress) continue;
        const key = item.chainId + ":" + item.tokenAddress.toLowerCase();
        const entry = kinds.get(key) ?? { chainId: item.chainId, address: item.tokenAddress, profiles: 0, boosts: 0, takeovers: 0, links: 0 };
        entry[kind] += 1;
        entry.links = Math.max(entry.links, (item.links ?? []).filter(link => /twitter|x\.com|t\.me|telegram|discord/i.test(link.url ?? "")).length);
        kinds.set(key, entry);
      }
    };
    add(profiles, "profiles"); add(boosts, "boosts"); add(topBoosts, "boosts"); add(takeovers, "takeovers");
    const groups = new Map<string, typeof kinds extends Map<string, infer V> ? V[] : never>();
    for (const item of kinds.values()) {
      const list = groups.get(item.chainId) ?? [];
      if (list.length < 60) list.push(item);
      groups.set(item.chainId, list);
    }
    const lookups = [...groups.entries()].flatMap(([chain, items]) => {
      const chunks: typeof items[] = [];
      for (let i = 0; i < items.length; i += 30) chunks.push(items.slice(i, i + 30));
      return chunks.map(async chunk => {
        const pairs = await getJson<DexPair[]>(DEX, `/tokens/v1/${encodeURIComponent(chain)}/${chunk.map(x => x.address).join(",")}`, 9000, 300).catch(() => []);
        for (const pair of pairs) {
          const address = pair.baseToken?.address?.toLowerCase();
          const source = chunk.find(x => x.address.toLowerCase() === address);
          const symbol = pair.baseToken?.symbol?.toUpperCase();
          if (!source || !symbol || (pair.liquidity?.usd ?? 0) < 25000 || (pair.volume?.h24 ?? 0) < 10000) continue;
          const previous = empty.get(symbol) ?? { profiles: 0, boosts: 0, takeovers: 0, links: 0, score: 0 };
          previous.profiles = Math.max(previous.profiles, source.profiles);
          previous.boosts = Math.max(previous.boosts, source.boosts);
          previous.takeovers = Math.max(previous.takeovers, source.takeovers);
          previous.links = Math.max(previous.links, source.links);
          previous.score = Math.min(12, previous.profiles * 2 + previous.boosts * 4 + previous.takeovers * 3 + Math.min(2, previous.links));
          empty.set(symbol, previous);
        }
      });
    });
    await Promise.all(lookups);
  } catch { /* social feeds are optional; market scan must still work */ }
  return empty;
}

export async function GET(request: Request) {
  const scanStartedAt = Date.now();
  const checkedAt = new Date(scanStartedAt).toISOString();
  try {
    const [exchange, tickers, premiums, socialMap] = await Promise.all([
      getJsonWithRetry<{ symbols: ExchangeSymbol[] }>(API, "/fapi/v1/exchangeInfo", 12000, 3, 3600),
      getJsonWithRetry<Ticker[]>(API, "/fapi/v1/ticker/24hr", 12000, 3, 15),
      getJsonWithRetry<{ symbol: string; lastFundingRate: string }[]>(API, "/fapi/v1/premiumIndex", 12000, 3, 60).catch(() => []),
      fetchSocialSignals(),
    ]);
    const allowed = new Map(exchange.symbols
      .filter(s => s.quoteAsset === "USDT" && s.contractType === "PERPETUAL" && s.status === "TRADING")
      .map(s => [s.symbol, s]));
    const excluded = new Set(["PAXGUSDT", "XAUTUSDT", "USDCUSDT", "FDUSDUSDT", "TUSDUSDT", "USDPUSDT", "DAIUSDT", "USDEUSDT", "USDSUSDT", "USTCUSDT"]);
    // Keep the 40 deepest markets in every pass; rotate the remaining slots.
    const valid = tickers.filter(t => allowed.has(t.symbol) && !excluded.has(t.symbol) && number(t.quoteVolume) >= 100_000);
    const core = [...valid].sort((a, b) => number(b.quoteVolume) - number(a.quoteVolume)).slice(0, 40);
    const coreSymbols = new Set(core.map(t => t.symbol));
    const rotating = valid.filter(t => !coreSymbols.has(t.symbol)).sort((a, b) => a.symbol.localeCompare(b.symbol));
    const rotationSize = 80;
    const rotationWindowMs = Number(new URL(request?.url ?? "https://internal/api/coins").searchParams.get("rotationWindowMs") ?? 60000);
    const rotationSlot = Math.floor(Date.now() / Math.max(60000, Number.isFinite(rotationWindowMs) ? rotationWindowMs : 60000));
    const rotationOffset = rotating.length ? (rotationSlot * rotationSize) % rotating.length : 0;
    const rotatingSlice = Array.from({ length: Math.min(rotationSize, rotating.length) }, (_, i) => rotating[(rotationOffset + i) % rotating.length]);
    const universe = [...core, ...rotatingSlice];
    const eligibleMarketCount = valid.length;
    const premiumMap = new Map(premiums.map(p => [p.symbol, number(p.lastFundingRate)]));
    let processedCount = 0;
    const raw = await pool(universe, 6, async ticker => {
      const symbol = ticker.symbol;
      const [m1, m5, m15, h1, h4, d1, oi] = await Promise.all([
        getJsonWithRetry<Kline[]>(API, `/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=92`, 12000, 2, 15),
        getJsonWithRetry<Kline[]>(API, `/fapi/v1/klines?symbol=${symbol}&interval=5m&limit=48`, 12000, 2, 15),
        getJsonWithRetry<Kline[]>(API, `/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=700`, 12000, 2, 15),
        getJsonWithRetry<Kline[]>(API, `/fapi/v1/klines?symbol=${symbol}&interval=1h&limit=100`, 12000, 2, 15),
        getJsonWithRetry<Kline[]>(API, `/fapi/v1/klines?symbol=${symbol}&interval=4h&limit=100`, 12000, 2, 15),
        getJsonWithRetry<Kline[]>(API, `/fapi/v1/klines?symbol=${symbol}&interval=1d&limit=100`, 12000, 2, 15),
        getJsonWithRetry<{ sumOpenInterest: string; timestamp: number }[]>(API, `/futures/data/openInterestHist?symbol=${symbol}&period=5m&limit=13`, 12000, 2, 300).catch(() => []),
      ]);
      if (m1.length < 32 || m5.length < 22 || m15.length < 17 || h1.length < 13 || h4.length < 13) return null;
      const symbolScanTime = Date.now();
      processedCount++;
      const v1 = volumeRatio(m1, 60, symbolScanTime), v5 = volumeRatio(m5, 36, symbolScanTime), v15 = volumeRatio(m15, 18, symbolScanTime);
      const sustainedVolumeRatio = recentVolumeAcceleration(m5, symbolScanTime);
      const tradeMetrics = { largeTradeCount: 0, largeTradeVolumeRatio: 0, largeBuyShare: 0 };
      const compression1h = rangeCompression(h1, 12, symbolScanTime), compression4h = rangeCompression(h4, 12, symbolScanTime);
      const change1m = returnPct(m1, 1, symbolScanTime), change5m = returnPct(m5, 1, symbolScanTime);
      const change15m = returnPct(m15, 1, symbolScanTime), change1h = returnPct(h1, 1, symbolScanTime), change3h = returnPct(h1, 3, symbolScanTime), change6h = returnPct(h1, 6, symbolScanTime);
      const takerBuyRatio = aggregateBuyRatio(m5, symbolScanTime), price = number(ticker.lastPrice);
      const funding = premiumMap.get(symbol) ?? null;
      const oiChange1h = oi.length >= 2 && number(oi[0].sumOpenInterest) > 0 ? (number(oi[oi.length - 1].sumOpenInterest) / number(oi[0].sumOpenInterest) - 1) * 100 : null;
      const fractals: FractalMap = { "1m": findFractals(m1, symbolScanTime), "5m": findFractals(m5, symbolScanTime), "15m": findFractals(m15, symbolScanTime), "1h": findFractals(h1, symbolScanTime), "4h": findFractals(h4, symbolScanTime), "1d": findFractals(d1, symbolScanTime) };
      const fractalSupport = [fractals["1m"].low, fractals["5m"].low, fractals["15m"].low, fractals["1h"].low, fractals["4h"].low, fractals["1d"].low].filter((x): x is number => x !== null && x < price);
      const fractalResistance = [fractals["1m"].high, fractals["5m"].high, fractals["15m"].high, fractals["1h"].high, fractals["4h"].high, fractals["1d"].high].filter((x): x is number => x !== null && x > price);
      const nearFractalSupport = fractalSupport.some(level => price <= level * 1.018);
      const nearFractalResistance = fractalResistance.some(level => price >= level * 0.982);
      const risingFractalStructure = [fractals["1m"], fractals["5m"], fractals["15m"], fractals["1h"], fractals["4h"], fractals["1d"]].filter(x => x.higherLows).length >= 2;
      // A three-candle LOW becomes confirmed as soon as its single right-hand
      // candle closes. Keep it fresh for the next two candles; price must hold
      // above the pivot, but we do not demand a large bounce to surface it early.
      const freshFractalLows = (Object.entries(fractals) as [keyof FractalMap, FractalPoint][]).filter(([, f]) => f.low !== null && f.lowAge !== null && f.lowAge >= 1 && f.lowAge <= 3 && price >= f.low! && price <= f.low! * 1.08);
      const freshFractalTimeframes = freshFractalLows.map(([tf]) => tf);
      const greenRightFractalCount = freshFractalLows.filter(([, f]) => f.lowRightGreen).length;
      const bullishRejectionTimeframes = freshFractalLows.filter(([, f]) => f.lowPivotGreen && f.lowRightGreen && f.lowRejectionWick).map(([tf]) => tf);
      const bearishRejectionTimeframes = (Object.entries(fractals) as [keyof FractalMap, FractalPoint][]).filter(([, f]) => f.high !== null && f.highAge !== null && f.highAge >= 1 && f.highAge <= 3 && f.highPivotRed && f.highRightRed && f.highRejectionWick).map(([tf]) => tf);
      const fractalReversal = freshFractalLows.some(([, f]) => f.lowPivotGreen && f.lowRightGreen && f.lowRejectionWick);
      const fractalBreakout = [fractals["5m"].high, fractals["15m"].high].some(level => level !== null && price > level);
      const fractalSetup = fractalReversal || (risingFractalStructure && nearFractalSupport) || (nearFractalResistance && (v5 >= 1.1 || takerBuyRatio >= 0.52)) || (fractalBreakout && risingFractalStructure);
      const fractalScore = Math.min(20, (risingFractalStructure ? 5 : 0) + (nearFractalSupport ? 4 : 0) + (fractalBreakout ? 4 : 0) + (nearFractalResistance ? 2 : 0) + (fractalReversal ? Math.min(5, 2 + freshFractalLows.length) + Math.min(2, greenRightFractalCount) + Math.min(5, bullishRejectionTimeframes.length * 2.5) + (change5m > 0 ? 1 : 0) + (takerBuyRatio >= 0.53 ? 1 : 0) : 0));
      const closed5 = closedCandles(m5, symbolScanTime);
      const support = Math.min(...closed5.slice(-36).map(k => number(k[3])));
      const resistance = Math.max(...closed5.slice(-36).map(k => number(k[2])));
      const nearResistance = resistance > 0 && price <= resistance * 1.012 && price >= resistance * 0.975;
      const nearSupport = support > 0 && price >= support && price <= support * 1.02;
      const breakout = resistance > 0 && price > resistance * 1.001;
      const social = socialMap.get(symbol.replace(/USDT$/, "").toUpperCase()) ?? { profiles: 0, boosts: 0, takeovers: 0, links: 0, score: 0 };
      const sustainedRise = change3h >= 1.2 && change1h > 0.25 && sustainedVolumeRatio >= 1.15;
      const smoothTrend = change3h >= 0.8 && change1h > 0.15 && takerBuyRatio >= 0.5;
      const steadyRise = change3h >= 0.5 && change1h > 0.1 && change15m > 0.05;
      const multiHourTrend = (change6h >= 0.8 && change3h >= 0.35 && change1h > 0 && change15m > -0.25) || (change3h >= 0.35 && change1h > 0.1 && change15m > -0.1 && takerBuyRatio >= 0.48);
      const largeBuyActivity = false;
      const compressionSetup = compression1h <= 0.5 && compression4h <= 0.5;
      const earlyAcceleration = change1h >= 0.7 && change15m > 0.1 && (v5 >= 1.15 || takerBuyRatio >= 0.53);
      const anomaly = v1 >= 2.2 || v5 >= 1.65 || v15 >= 1.55 || sustainedVolumeRatio >= 1.45 ||
        sustainedRise || smoothTrend || steadyRise || multiHourTrend || earlyAcceleration || largeBuyActivity || compressionSetup || (oiChange1h !== null && oiChange1h >= 0.8) || change3h >= 2.2 || (takerBuyRatio >= 0.56 && change15m > 0.2) ||
        (social.score >= 4 && (number(ticker.quoteVolume) >= 500_000 || change24hPositive(ticker)));
      return { ticker, symbol, price, funding, oiChange1h, symbolScanTime, m15, v1, v5, v15, sustainedVolumeRatio, ...tradeMetrics, compression1h, compression4h, change1m, change5m, change15m, change1h, change3h, change6h, takerBuyRatio, support, resistance, nearResistance, nearSupport, breakout, social, anomaly: anomaly || fractalSetup, fractals, fractalSetup, fractalScore, fractalReversal, freshFractalTimeframes, bullishRejectionTimeframes, bearishRejectionTimeframes, multiHourTrend };
    });
    const marketRows = raw.filter((x): x is NonNullable<typeof x> => Boolean(x));
    // Telegram alerts are based on newly confirmed three-candle pivots, not on
    // the anomaly ranking. Include every symbol in this pass and only the
    // configured alert timeframes (1m is intentionally excluded).
    const alertTimeframes = ["5m", "15m", "1h", "4h", "1d"] as const;
    const fractalSignals = marketRows.flatMap(item => alertTimeframes.flatMap(timeframe => {
      const fractal = item.fractals[timeframe];
      const signals = [];
      if (fractal.low !== null && fractal.lowAge === 1 && fractal.lowConfirmedAt &&
          fractal.lowPivotGreen && fractal.lowRightGreen && fractal.lowRejectionWick) {
        const target = fractal.high !== null && fractal.high > item.price ? fractal.high : null;
        const potentialPct = target ? (target / item.price - 1) * 100 : null;
        if (target !== null && potentialPct !== null && potentialPct >= 1) signals.push({
          symbol: item.symbol, type: "LOW", direction: "LONG", timeframe,
          level: fractal.low, levelLabel: "Поддержка", price: item.price,
          target, potentialPct, confirmedAt: fractal.lowConfirmedAt,
          pivotGreen: fractal.lowPivotGreen, rightGreen: fractal.lowRightGreen,
          rejectionWick: fractal.lowRejectionWick,
        });
      }
      if (fractal.high !== null && fractal.highAge === 1 && fractal.highConfirmedAt &&
          fractal.highPivotRed && fractal.highRightRed && fractal.highRejectionWick) {
        const target = fractal.low !== null && fractal.low < item.price ? fractal.low : null;
        const potentialPct = target ? (item.price / target - 1) * 100 : null;
        if (target !== null && potentialPct !== null && potentialPct >= 1) signals.push({
          symbol: item.symbol, type: "HIGH", direction: "SHORT", timeframe,
          level: fractal.high, levelLabel: "Сопротивление", price: item.price,
          target, potentialPct, confirmedAt: fractal.highConfirmedAt,
          pivotRed: fractal.highPivotRed, rightRed: fractal.highRightRed,
          rejectionWick: fractal.highRejectionWick,
        });
      }
      return signals;
    }));
    const tradePriority = (item: (typeof marketRows)[number]) =>
      Math.max(item.v1 / 2.2, item.v5 / 1.65, item.v15 / 1.55, item.sustainedVolumeRatio / 1.45) * 4 +
      Math.max(0, item.change3h) * 0.8 + Math.max(0, item.oiChange1h ?? 0) * 0.7 +
      Math.max(0, item.change1h) * 0.8 + Math.max(0, item.social.score);
    const topTradeCandidates = [...marketRows].sort((a, b) => tradePriority(b) - tradePriority(a)).slice(0, 20);
    const sampleStart = Math.floor(Date.now() / 180000) % Math.max(1, universe.length - 10);
    const broadTradeSample = Array.from({ length: 10 }, (_, i) => universe[(sampleStart + i) % universe.length]?.symbol).filter((x): x is string => Boolean(x));
    const tradeSymbols = [...new Set([...topTradeCandidates.map(x => x.symbol), ...broadTradeSample])].slice(0, 30);
    const tradeRows = await pool(tradeSymbols, 6, async symbol => {
      const trades = await getJsonWithRetry<AggTrade[]>(API, `/fapi/v1/aggTrades?symbol=${symbol}&limit=100`, 12000, 2, 30).catch(() => []);
      return { symbol, sampled: trades.length > 0, ...largeTradeMetrics(trades) };
    });
    const tradeMap = new Map(tradeRows.filter((x): x is NonNullable<typeof x> => Boolean(x)).map(x => [x.symbol, x]));
    const withOi = marketRows.map(item => {
      const trades = tradeMap.get(item.symbol);
      const largeTradeCount = trades?.largeTradeCount ?? 0;
      const largeTradeVolumeRatio = trades?.largeTradeVolumeRatio ?? 0;
      const largeBuyShare = trades?.largeBuyShare ?? 0;
      const largeBuyActivity = largeTradeCount >= 2 && largeTradeVolumeRatio >= 0.12 && largeBuyShare >= 0.62;
      return { ...item, largeTradeCount, largeTradeVolumeRatio, largeBuyShare, largeTradeSampled: Boolean(trades?.sampled), anomaly: item.anomaly || largeBuyActivity };
    });
    // The per-coin baseline must participate in discovery, not merely add a
    // cosmetic bonus to candidates that already passed global thresholds.
    const baselineInput: BaselineSample[] = withOi.map(item => ({
      symbol: item.symbol, volume1m: item.v1, volume5m: item.v5, volume15m: item.v15,
      sustainedVolume: item.sustainedVolumeRatio, oiChange1h: item.oiChange1h,
      takerBuyRatio: item.takerBuyRatio, change1h: item.change1h,
      currentVolume15m: number(closedCandles(item.m15, item.symbolScanTime).slice(-1)[0]?.[7]),
      historyVolume15m: closedCandles(item.m15, item.symbolScanTime).slice(0, -1).map(candle => number(candle[7])),
    }));
    const baselineStats: Record<string, BaselineStats> = await calculateBaselineStats(baselineInput, checkedAt).catch(error => {
      console.error("Personal baseline lookup failed", error);
      return {};
    });
    const withBaseline = withOi.map(item => {
      const stats = baselineStats[item.symbol];
      const baselineDetected = Boolean(stats && stats.count >= 24 && stats.score >= 4);
      return { ...item, baselineStats: stats, anomaly: item.anomaly || baselineDetected };
    });
    const candidates: Candidate[] = withBaseline.filter(item => item.anomaly).map(item => {
      const bearishPressure = item.change1m <= -1.2 || item.change5m <= -1.8 ||
        (item.change1m <= -0.45 && item.takerBuyRatio < 0.44) ||
        (item.change5m <= -0.8 && item.takerBuyRatio < 0.46) ||
        (item.change15m <= -0.65 && item.takerBuyRatio < 0.49) ||
        (item.change1h <= -1.2 && item.change15m < 0 && item.takerBuyRatio < 0.5) ||
        (item.price < item.support * 0.997 && item.takerBuyRatio < 0.48 && item.change5m < 0) ||
        (item.takerBuyRatio < 0.44 && item.change5m < 0 && item.change15m < 0);
      const pullback = bearishPressure && item.change3h >= 3 && item.change1h > 0;
      const bearish = bearishPressure && !pullback;
      const strongActivity = item.v1 >= 2.2 || item.v5 >= 2 || item.v15 >= 2 || item.sustainedVolumeRatio >= 2 ||
        (item.largeTradeCount >= 2 && item.largeTradeVolumeRatio >= 0.1 && item.largeBuyShare >= 0.65);
      const buyerDominance = item.takerBuyRatio >= 0.56 ||
        (item.largeTradeCount >= 2 && item.largeTradeVolumeRatio >= 0.1 && item.largeBuyShare >= 0.65);
      const weakPriceResponse = item.change15m <= 0.2 && item.change1h <= 0.35 && item.change3h <= 1.5;
      const absorption = !bearish && !pullback && strongActivity && buyerDominance && weakPriceResponse &&
        (item.oiChange1h === null || item.oiChange1h <= 0.35);
      const signals: string[] = [];
      if (item.fractalSetup) signals.push("Фрактальная структура: возможное основание/поджатие к подтверждённому уровню на нескольких таймфреймах");
      if (item.fractalReversal) signals.push(`Свежий LOW-фрактал (3 свечи) на ТФ: ${item.freshFractalTimeframes.join(", ")}. Полная бычья реакция (нижний фитиль ≥35% диапазона + средняя и правая свечи зелёные): ${item.bullishRejectionTimeframes.join(", ") || "не подтверждена"}.`);
      if (item.bearishRejectionTimeframes.length) signals.push(`Отбой от верхнего фрактала (верхний фитиль ≥35% диапазона + средняя и правая свечи красные): ${item.bearishRejectionTimeframes.join(", ")} — учитывать как сопротивление для LONG.`);
      if (item.fractals["15m"].higherLows || item.fractals["1h"].higherLows) signals.push("Фрактальные минимумы повышаются на 15m/1h — структура покупателей улучшается");
      if (item.fractals["5m"].high !== null && item.price > item.fractals["5m"].high) signals.push("Цена выше последнего подтверждённого фрактального максимума 5m");
      const personalSignals = item.baselineStats?.signals ?? [];
      if (personalSignals.length) signals.push(...personalSignals.map(signal => `Личная норма: ${signal}`));
      if (item.v1 >= 1.6) signals.push(`Объём 1m: ${round(item.v1, 1)}× от медианы часа`);
      if (item.v5 >= 1.4) signals.push(`Объём 5m: ${round(item.v5, 1)}× от медианы трёх часов`);
      if (item.v15 >= 1.35) signals.push(`Объём 15m: ${round(item.v15, 1)}× от медианы 4.5 часов`);
      if (item.sustainedVolumeRatio >= 1.2) signals.push(`Устойчивое ускорение объёма: ${round(item.sustainedVolumeRatio, 2)}× за последние 15 минут`);
      if (item.largeTradeCount >= 2 && item.largeTradeVolumeRatio >= 0.12) signals.push(`Крупные сделки: ${item.largeTradeCount}, доля объёма выборки ${round(item.largeTradeVolumeRatio * 100, 1)}%, покупки крупных сделок ${round(item.largeBuyShare * 100, 1)}%`);
      if (item.compression1h <= 0.5 && item.compression4h <= 0.5) signals.push("Сжатие диапазона одновременно на 1H и 4H — возможная подготовка к расширению");
      if (item.oiChange1h !== null && item.oiChange1h >= 0.5) signals.push(`Open Interest Binance Futures: +${round(item.oiChange1h)}% за час${item.change1h > 0 && item.change15m > 0 ? " вместе с ростом цены" : " — пока без подтверждения ростом цены"}`);
      if (item.takerBuyRatio >= 0.53) signals.push(`Преобладают агрессивные покупки: ${round(item.takerBuyRatio * 100, 1)}%`);
      if (absorption) signals.push("Объём и покупки высокие, но цена почти не растёт; OI не подтверждает приток новых позиций. Возможное поглощение покупок — наблюдать, не входить без реакции цены.");
      if (item.funding !== null && item.funding >= 0.0003) signals.push(`Funding повышен: ${round(item.funding * 100, 4)}% — это снижает привлекательность нового LONG-входа`);
      if (item.change3h >= 0.5 && item.change1h > 0.1 && item.change15m > 0.05) signals.push(`Устойчивый восходящий разгон: +${round(item.change3h)}% за 3ч, +${round(item.change1h)}% за 1ч`);
      if (item.multiHourTrend) signals.push(`Плавный многчасовой рост: +${round(item.change6h)}% за 6ч, +${round(item.change3h)}% за 3ч — ранний критерий`);
      if (item.social.profiles || item.social.boosts || item.social.takeovers) signals.push(`Социальный след DEX: профили ${item.social.profiles}, бусты ${item.social.boosts}, community takeover ${item.social.takeovers}`);
      if (item.nearResistance) signals.push("Цена поджимается к верхней границе диапазона");
      if (item.breakout) signals.push("Цена выше локального максимума 5m");
      if (pullback) signals.push("Сильный восходящий тренд за 3ч, но сейчас краткосрочный откат/давление продавцов — ждать удержания поддержки");
      if (bearish) signals.push("Есть давление продавцов и нет подтверждённого восходящего старшего тренда — не рассматривать LONG");
      const volumeScore = Math.min(26, Math.max(item.v1 / 3, item.v5 / 2.5, item.v15 / 2.5) * 26);
      const sustainedScore = Math.min(16, Math.max(0, item.sustainedVolumeRatio - 1) * 20);
      const oiScore = item.oiChange1h === null || item.change1h <= 0 || item.change15m <= 0 ? 0 : Math.min(18, Math.max(0, item.oiChange1h) * 4);
      const buyerScore = Math.max(0, Math.min(16, (item.takerBuyRatio - 0.5) * 100));
      const momentumScore = Math.min(12, Math.max(0, item.change1m * 5 + item.change5m * 1.5 + item.change15m));
      const structureScore = (item.nearResistance ? 4 : 0) + (item.nearSupport ? 2 : 0) + (item.breakout ? 2 : 0) + item.fractalScore;
      const socialScore = item.social.score;
      const largeTradeScore = item.largeTradeCount >= 2 && item.largeBuyShare >= 0.6 ? Math.min(12, item.largeTradeCount * 1.5 + item.largeTradeVolumeRatio * 20) : 0;
      const compressionScore = item.compression1h <= 0.5 && item.compression4h <= 0.5 ? 7 : 0;
      const trendScore = Math.min(8, Math.max(0, item.change3h * 1.1 + item.change1h * 1.5 + (item.multiHourTrend ? 2 : 0)));
      const timeframeScore = (item.change1h > 0 ? 1 : 0) + (item.change15m > 0 ? 1 : 0) + (item.change5m > 0 ? 1 : 0) + (item.change1m > 0 ? 1 : 0);
      const baseScore = Math.round(volumeScore + sustainedScore + oiScore + buyerScore + momentumScore + structureScore + socialScore + largeTradeScore + compressionScore + trendScore + timeframeScore);
      const fundingPenalty = item.funding === null ? 0 : item.funding >= 0.0005 ? 10 : item.funding >= 0.0003 ? 5 : 0;
      const extended = item.change5m >= 2.2 || item.change15m >= 4.5 || item.change1h >= 9 || item.change3h >= 18;
      const impulse = item.change5m >= 0.65 || item.change15m >= 1.4;
      const prePump = !extended && (item.multiHourTrend || item.nearResistance || item.nearSupport || item.sustainedVolumeRatio >= 1.2 || item.compression1h <= 0.5 && item.compression4h <= 0.5 || item.largeTradeCount >= 2 && item.largeBuyShare >= 0.6 || (item.change3h >= 0.5 && item.change1h > 0.1 && item.change15m > 0.05)) && (item.multiHourTrend || (item.oiChange1h ?? 0) >= 0.4 || item.compression1h <= 0.5 && item.compression4h <= 0.5 || item.largeTradeCount >= 2 && item.largeBuyShare >= 0.6 || (item.change3h >= 0.5 && item.change1h > 0.1 && item.change15m > 0.05));
      const stage: Candidate["stage"] = bearish ? "bearish" : pullback ? "pullback" : extended ? "extended" : absorption ? "absorption" : impulse ? "impulse" : prePump ? "pre-pump" : "early";
      const stagePenalty = stage === "extended" ? 24 : stage === "bearish" ? 28 : stage === "pullback" ? 10 : stage === "absorption" ? 5 : stage === "impulse" ? 5 : 0;
      const personalBaselineScore = item.baselineStats?.score ?? 0;
      const rawScore = baseScore + personalBaselineScore - fundingPenalty - stagePenalty;
      const volumeAcceleration = Math.max(item.v1 / 2.2, item.v5 / 1.65, item.v15 / 1.55, item.sustainedVolumeRatio / 1.45);
      const hasRealActivity = volumeAcceleration >= 1 || personalBaselineScore >= 5 ||
        (item.oiChange1h !== null && item.oiChange1h >= 1) ||
        (item.largeTradeCount >= 2 && item.largeTradeVolumeRatio >= 0.12 && item.largeBuyShare >= 0.62) ||
        item.social.score >= 4;
      // Trend/structure alone must not make a quiet coin look like a strong pump candidate.
      const score = Math.max(0, Math.min(hasRealActivity ? 100 : item.fractalSetup ? 58 : 44, rawScore));
      const longConfirmed = !bearish && !pullback && !extended && item.breakout &&
        item.change1h > 0 && item.change15m > 0 && item.change5m > 0 &&
        item.takerBuyRatio >= 0.53 &&
        ((item.oiChange1h ?? 0) >= 0.3 || (item.largeTradeCount >= 2 && item.largeBuyShare >= 0.62));
      const entryCondition = longConfirmed
        ? "Пробой подтверждён по текущим условиям; дождаться ретеста уровня и удержания"
        : item.nearResistance
          ? "Ждать пробоя сопротивления и ретеста сверху"
          : item.nearSupport
            ? "Ждать удержания поддержки и возврата покупателей"
            : "Подтверждённой точки входа пока нет";
      const structure = absorption ? "Объём есть, цена не реагирует" : item.breakout ? "Выход выше локального максимума" : item.nearResistance ? "Поджатие к сопротивлению" : item.nearSupport ? "Реакция от поддержки" : item.sustainedVolumeRatio >= 1.2 ? "Устойчивое накопление активности" : item.compression1h <= 0.5 && item.compression4h <= 0.5 ? "Сжатие перед возможным движением" : "Ранняя аномалия";
      const stop = Math.min(item.price * 0.99, item.support > 0 && item.support < item.price ? item.support * 0.997 : item.price * 0.99);
      return {
        symbol: item.symbol, price: item.price, change24h: number(item.ticker.priceChangePercent), change3h: round(item.change3h), change6h: round(item.change6h),
        quoteVolume24h: number(item.ticker.quoteVolume), volumeRatio1m: round(item.v1, 2), volumeRatio5m: round(item.v5, 2),
        volumeRatio15m: round(item.v15, 2), sustainedVolumeRatio: round(item.sustainedVolumeRatio, 2),
        largeTradeCount: item.largeTradeCount, largeTradeVolumeRatio: round(item.largeTradeVolumeRatio, 3), largeBuyShare: round(item.largeBuyShare, 3), largeTradeSampled: item.largeTradeSampled, compression1h: round(item.compression1h, 2), compression4h: round(item.compression4h, 2),
        oiChange1h: item.oiChange1h === null ? null : round(item.oiChange1h), funding: item.funding,
        takerBuyRatio: round(item.takerBuyRatio, 4), support: item.support, resistance: item.resistance,
        change1m: round(item.change1m), change5m: round(item.change5m), change15m: round(item.change15m), change1h: round(item.change1h),
        score, signals, entry: 0, stop, target: item.price * 1.01, structure, stage,
        longConfirmed, entryCondition,
        timeframeStatus: {
          "1h": item.change1h > 0 ? "Рост" : "Слабость/снижение",
          "15m": item.change15m > 0 ? "Рост" : "Слабость/снижение",
          "5m": item.change5m > 0 ? "Рост" : "Слабость/снижение",
          "1m": item.change1m > 0 ? "Рост" : "Слабость/снижение",
        },
        extension15m: round(item.change15m), social: item.social, fractals: item.fractals, fractalSetup: item.fractalSetup, fractalScore: item.fractalScore, fractalReversal: item.fractalReversal, freshFractalTimeframes: item.freshFractalTimeframes, bullishRejectionTimeframes: item.bullishRejectionTimeframes, bearishRejectionTimeframes: item.bearishRejectionTimeframes,
        personalBaselineScore, baselineSamples: item.baselineStats?.count ?? 0,
        relativeVolume1m: item.baselineStats?.relativeVolume1m ?? null,
        relativeVolume5m: item.baselineStats?.relativeVolume5m ?? null,
        relativeVolume15m: item.baselineStats?.relativeVolume15m ?? null,
        baselineSignals: personalSignals,
      };
    });
    candidates.sort((a, b) => b.score - a.score);
    // Return every anomaly found in this pass. A hard 70-card cap hid valid
    // candidates (including potentially high-priority movers) without a market reason.
    const selectedCandidates = [...candidates];
    return NextResponse.json({
      checkedAt, source: "Binance USDⓈ-M Futures + free DexScreener discovery feeds",
      universeSize: universe.length, eligibleMarketCount, rotationOffset, scannedCount: processedCount, requestedCount: universe.length,
      totalCandidateCount: candidates.length, hiddenCandidateCount: Math.max(0, candidates.length - selectedCandidates.length),
      fractalSignals,
      unavailableCount: Math.max(0, universe.length - processedCount), candidates: selectedCandidates,
      priceSnapshots: withOi.map(item => ({ symbol: item.symbol, price: item.price })),
      baselineSamples: withOi.map(item => ({ symbol: item.symbol, price: item.price, volume1m: round(item.v1, 3), volume5m: round(item.v5, 3), volume15m: round(item.v15, 3), sustainedVolume: round(item.sustainedVolumeRatio, 3), oiChange1h: item.oiChange1h === null ? null : round(item.oiChange1h, 3), takerBuyRatio: round(item.takerBuyRatio, 4), change1h: round(item.change1h, 3), socialScore: item.social.score, largeBuyShare: item.largeTradeSampled ? round(item.largeBuyShare, 3) : null })),
      socialFeedCount: socialMap.size,
      limitations: [
        "Социальный бесплатный слой использует свежие профили, бусты и community takeovers DexScreener. Это ранние публичные сигналы внимания, а не подсчёт упоминаний и уникальных авторов в X/Telegram/Reddit. Совпадение по тикеру может быть неоднозначным, если в DEX есть другой токен с таким же символом.",
        "Крупные сделки проверяются только у 20 наиболее интересных рынков и ещё 10 рынков из вращающейся выборки за проход. Это последние 100 aggTrades на монету, а не полная лента и не 7-дневная база; у остальных монет в этой проверке нет среза.",
        "Ротационная выборка: 40 самых ликвидных рынков в каждом проходе плюс до 280 остальных контрактов по кругу. Порог ликвидности — $100 000 оборота за 24ч.",
        "Объём 15m дополнительно сравнивается с медианой до 7 дней исторических свечей Binance по каждой монете. Для новых контрактов показатель появляется после 24 доступных замеров; это не зависит от Redis.",
        "OI берётся из истории Binance Futures 5m; если Binance не отдаёт историю, показатель остаётся недоступным.",
        "Текущий список и карточки обновляются раз в 3 минуты только пока страница открыта. Серверная фоновая выборка пополняет историю независимо от открытого браузера.",
        "Стоп и цель +1% — ценовые ориентиры, не расчёт размера позиции, комиссий или риска капитала. Сканер не является торговым сигналом."
      ],
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Не удалось получить данные Binance", checkedAt }, { status: 502 });
  }
}
function change24hPositive(ticker: Ticker) { return number(ticker.priceChangePercent) > 0; }
