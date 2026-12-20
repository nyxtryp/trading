export type BaselineSample = {
  symbol: string;
  volume1m: number;
  volume5m: number;
  volume15m: number;
  sustainedVolume: number;
  oiChange1h: number | null;
  takerBuyRatio: number;
  change1h: number;
  currentVolume15m: number;
  historyVolume15m: number[];
};

export type BaselineStats = {
  count: number;
  score: number;
  relativeVolume1m: number | null;
  relativeVolume5m: number | null;
  relativeVolume15m: number | null;
  signals: string[];
};

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function calculateBaselineStats(samples: BaselineSample[], checkedAt: string): Promise<Record<string, BaselineStats>> {
  if (!Number.isFinite(Date.parse(checkedAt))) throw new Error("Invalid checkedAt");
  const combined: Record<string, BaselineStats> = {};
  for (const sample of samples) {
    if (!/^[A-Z0-9]{2,30}USDT$/.test(sample.symbol)) continue;
    const history = (sample.historyVolume15m ?? []).filter(value => Number.isFinite(value) && value > 0).slice(-672);
    const baseline = median(history);
    const relative = baseline > 0 && sample.currentVolume15m > 0 ? sample.currentVolume15m / baseline : null;
    const count = history.length;
    const signals: string[] = [];
    let score = 0;
    if (count >= 24 && relative !== null) {
      if (relative >= 5) { score += 12; signals.push(`Объём 15m в ${relative.toFixed(1)}× выше собственной 7-дневной нормы`); }
      else if (relative >= 3) { score += 9; signals.push(`Объём 15m в ${relative.toFixed(1)}× выше собственной 7-дневной нормы`); }
      else if (relative >= 1.8) { score += 5; signals.push(`Объём 15m в ${relative.toFixed(1)}× выше собственной 7-дневной нормы`); }
      if ((sample.oiChange1h ?? -999) >= 0.8 && sample.change1h > 0) { score += 4; signals.push("Приток OI выше порога при росте цены"); }
      if (sample.takerBuyRatio >= 0.56) { score += 4; signals.push("Покупательская активность повышена"); }
    }
    combined[sample.symbol] = {
      count, score: Math.min(20, score),
      relativeVolume1m: null, relativeVolume5m: null, relativeVolume15m: relative,
      signals,
    };
  }
  return combined;
}
