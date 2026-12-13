import { Redis } from "@upstash/redis";
import { gunzipSync, gzipSync } from "node:zlib";

export type BaselineSample = {
  symbol: string;
  volume1m: number;
  volume5m: number;
  volume15m: number;
  sustainedVolume: number;
  oiChange1h: number | null;
  takerBuyRatio: number;
  change1h: number;
};
export type BaselineStats = {
  count: number;
  score: number;
  relativeVolume1m: number | null;
  relativeVolume5m: number | null;
  relativeVolume15m: number | null;
  signals: string[];
};
type History = Record<string, number[][]>;

const KEY = "coins:baseline:v1";
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const INTERVAL_MS = 15 * 60 * 1000;
const TTL_SECONDS = 8 * 24 * 60 * 60;
const redis = Redis.fromEnv();

function decodeHistory(value: string | null): History {
  if (!value) return {};
  try {
    return JSON.parse(gunzipSync(Buffer.from(value, "base64")).toString("utf8")) as History;
  } catch {
    return {};
  }
}
function encodeHistory(value: History): string {
  return gzipSync(Buffer.from(JSON.stringify(value))).toString("base64");
}
function median(values: number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function saveBaselineSamples(samples: BaselineSample[], checkedAt: string) {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now) || !samples.length) throw new Error("No valid baseline samples to save");
  const bucket = Math.floor(now / INTERVAL_MS) * INTERVAL_MS;
  const cutoff = now - WINDOW_MS;
  const history = decodeHistory(await redis.get<string>(KEY));
  for (const sample of samples) {
    if (!/^[A-Z0-9]{2,30}USDT$/.test(sample.symbol)) continue;
    const rows = (history[sample.symbol] ?? []).filter(row => row[0] >= cutoff);
    if (!rows.length || rows[rows.length - 1][0] !== bucket) {
      rows.push([
        bucket,
        Number(sample.volume1m.toFixed(3)),
        Number(sample.volume5m.toFixed(3)),
        Number(sample.volume15m.toFixed(3)),
        Number(sample.sustainedVolume.toFixed(3)),
        sample.oiChange1h === null ? -999 : Number(sample.oiChange1h.toFixed(3)),
        Number(sample.takerBuyRatio.toFixed(4)),
        Number(sample.change1h.toFixed(3)),
      ]);
    }
    history[sample.symbol] = rows;
  }
  const compact = encodeHistory(history);
  await redis.set(KEY, compact, { ex: TTL_SECONDS });
  return { symbols: Object.keys(history).length, samples: samples.length, compressedBytes: Buffer.byteLength(compact) };
}

export async function calculateBaselineStats(samples: BaselineSample[], checkedAt: string): Promise<Record<string, BaselineStats>> {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now)) throw new Error("Invalid checkedAt");
  const bucket = Math.floor(now / INTERVAL_MS) * INTERVAL_MS;
  const cutoff = now - WINDOW_MS;
  const history = decodeHistory(await redis.get<string>(KEY));
  const result: Record<string, BaselineStats> = {};
  for (const sample of samples) {
    const prior = (history[sample.symbol] ?? []).filter(row => row[0] >= cutoff && row[0] < bucket);
    const count = prior.length;
    const med = (index: number) => median(prior.map(row => Number(row[index])).filter(value => index !== 5 || value >= 0));
    const m1 = med(1), m5 = med(2), m15 = med(3), sustained = med(4), oi = med(5), buy = med(6);
    const r1 = m1 > 0 ? sample.volume1m / m1 : null;
    const r5 = m5 > 0 ? sample.volume5m / m5 : null;
    const r15 = m15 > 0 ? sample.volume15m / m15 : null;
    const signals: string[] = [];
    let score = 0;
    if (count >= 24) {
      if (r1 !== null && r1 >= 2.2 && sample.volume1m >= 1.5) { score += 4; signals.push(`Объём 1m в ${r1.toFixed(1)}× выше собственной нормы за ${count} замеров`); }
      if (r5 !== null && r5 >= 2 && sample.volume5m >= 1.4) { score += 5; signals.push(`Объём 5m в ${r5.toFixed(1)}× выше собственной нормы`); }
      if (r15 !== null && r15 >= 1.8 && sample.volume15m >= 1.3) { score += 4; signals.push(`Объём 15m в ${r15.toFixed(1)}× выше собственной нормы`); }
      if (sustained > 0 && sample.sustainedVolume >= sustained * 1.8 && sample.sustainedVolume >= 1.2) { score += 4; signals.push("Устойчивый разгон объёма необычен для этой монеты"); }
      if (sample.oiChange1h !== null && sample.oiChange1h >= Math.max(0.8, oi + 0.5) && sample.change1h > 0) { score += 3; signals.push("Приток OI сильнее собственной 7-дневной нормы при росте цены"); }
      if (sample.takerBuyRatio >= Math.max(0.56, buy + 0.04)) { score += 3; signals.push("Покупательская активность выше собственной нормы"); }
    }
    result[sample.symbol] = { count, score: Math.min(20, score), relativeVolume1m: r1, relativeVolume5m: r5, relativeVolume15m: r15, signals };
  }
  return result;
}
