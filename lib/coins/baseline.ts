import { Redis } from "@upstash/redis";

function decodeRedisResult<T>(value: unknown): T | null {
  if (value === null || value === undefined || value === false) return null;
  if (typeof value === "string") {
    if (!value) return null;
    return JSON.parse(value) as T;
  }
  if (Array.isArray(value) && value.length === 1) return decodeRedisResult<T>(value[0]);
  if (typeof value === "object") return value as T;
  throw new Error("Unexpected Redis response type");
}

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
export type ScannerEventInput = {
  symbol: string; price: number; score: number; stage: string; signals: string[];
  change3h?: number; change6h?: number; volumeRatio1m?: number; volumeRatio5m?: number;
  volumeRatio15m?: number; sustainedVolumeRatio?: number; oiChange1h?: number | null;
  takerBuyRatio?: number; quoteVolume24h?: number;
};
export type ScannerEvent = ScannerEventInput & {
  firstSeenAt: string; lastSeenAt: string; eventAt: string;
};
export type BaselineStats = {
  count: number;
  score: number;
  relativeVolume1m: number | null;
  relativeVolume5m: number | null;
  relativeVolume15m: number | null;
  signals: string[];
};

const KEY = "coins:baseline:v1";
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const INTERVAL_MS = 15 * 60 * 1000;
const TTL_SECONDS = 8 * 24 * 60 * 60;
const redis = Redis.fromEnv();

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function parseRows(raw: unknown): number[][] {
  if (raw === null || raw === undefined) return [];
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  return Array.isArray(parsed) ? parsed.filter(Array.isArray) as number[][] : [];
}

function validSamples(samples: BaselineSample[]) {
  return samples.filter(sample => /^[A-Z0-9]{2,30}USDT$/.test(sample.symbol));
}

export async function saveBaselineSamples(samples: BaselineSample[], checkedAt: string) {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now) || !samples.length) throw new Error("No valid baseline samples to save");
  const bucket = Math.floor(now / INTERVAL_MS) * INTERVAL_MS;
  const cutoff = now - WINDOW_MS;
  const valid = validSamples(samples);
  if (!valid.length) throw new Error("No valid symbols in baseline sample");

  // One HMGET and one HSET per batch, rather than one HGET/HSET pair per symbol.
  // JSON parsing, trimming and bucket de-duplication run in Node, not Redis Lua.
  const batchSize = 40;
  let batches = 0;
  for (let offset = 0; offset < valid.length; offset += batchSize) {
    const batch = valid.slice(offset, offset + batchSize);
    const current = await redis.hmget<Record<string, string>>(KEY, ...batch.map(x => x.symbol));
    const updates: Record<string, string> = {};
    for (const sample of batch) {
      const rows = parseRows(current?.[sample.symbol]).filter(row => Number(row[0]) >= cutoff);
      const row = [
        bucket,
        Number(sample.volume1m.toFixed(3)),
        Number(sample.volume5m.toFixed(3)),
        Number(sample.volume15m.toFixed(3)),
        Number(sample.sustainedVolume.toFixed(3)),
        sample.oiChange1h === null ? -999 : Number(sample.oiChange1h.toFixed(3)),
        Number(sample.takerBuyRatio.toFixed(4)),
        Number(sample.change1h.toFixed(3)),
      ];
      if (!rows.length || Number(rows[rows.length - 1][0]) !== bucket) rows.push(row);
      updates[sample.symbol] = JSON.stringify(rows);
    }
    if (Object.keys(updates).length) await redis.hset(KEY, updates);
    batches++;
  }
  await redis.expire(KEY, TTL_SECONDS);
  return { symbols: valid.length, batches, bucket: new Date(bucket).toISOString() };
}

export async function calculateBaselineStats(samples: BaselineSample[], checkedAt: string): Promise<Record<string, BaselineStats>> {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now)) throw new Error("Invalid checkedAt");
  const bucket = Math.floor(now / INTERVAL_MS) * INTERVAL_MS;
  const cutoff = now - WINDOW_MS;
  const valid = validSamples(samples);
  const combined: Record<string, BaselineStats> = {};
  const batchSize = 40;

  for (let offset = 0; offset < valid.length; offset += batchSize) {
    const batch = valid.slice(offset, offset + batchSize);
    const stored = await redis.hmget<Record<string, string | null>>(KEY, ...batch.map(x => x.symbol));
    for (const sample of batch) {
      const rows = parseRows(stored?.[sample.symbol]);
      const history = rows.filter(row => Number(row[0]) >= cutoff && Number(row[0]) < bucket);
      const columns = Array.from({ length: 6 }, () => [] as number[]);
      for (const row of history) {
        for (let col = 0; col < 4; col++) columns[col].push(Number(row[col + 1]) || 0);
        if (Number(row[5]) >= 0) columns[4].push(Number(row[5]));
        columns[5].push(Number(row[6]) || 0);
      }
      const m1 = median(columns[0]), m5 = median(columns[1]), m15 = median(columns[2]);
      const sustained = median(columns[3]), oi = median(columns[4]), buy = median(columns[5]);
      const current = [sample.volume1m, sample.volume5m, sample.volume15m, sample.sustainedVolume,
        sample.oiChange1h ?? -999, sample.takerBuyRatio, sample.change1h];
      const n = history.length;
      const signals: string[] = [];
      let score = 0;
      if (n >= 24) {
        if (m1 > 0 && current[0] / m1 >= 2.2 && current[0] >= 1.5) {
          score += 4; signals.push(`Объём 1m в ${(current[0] / m1).toFixed(1)}× выше собственной нормы за ${n} замеров`);
        }
        if (m5 > 0 && current[1] / m5 >= 2 && current[1] >= 1.4) {
          score += 5; signals.push(`Объём 5m в ${(current[1] / m5).toFixed(1)}× выше собственной нормы`);
        }
        if (m15 > 0 && current[2] / m15 >= 1.8 && current[2] >= 1.3) {
          score += 4; signals.push(`Объём 15m в ${(current[2] / m15).toFixed(1)}× выше собственной нормы`);
        }
        if (sustained > 0 && current[3] >= sustained * 1.8 && current[3] >= 1.2) {
          score += 4; signals.push("Устойчивый разгон объёма необычен для этой монеты");
        }
        if (current[4] >= Math.max(0.8, oi + 0.5) && current[6] > 0) {
          score += 3; signals.push("Приток OI сильнее собственной 7-дневной нормы при росте цены");
        }
        if (current[5] >= Math.max(0.56, buy + 0.04)) {
          score += 3; signals.push("Покупательская активность выше собственной нормы");
        }
      }
      combined[sample.symbol] = {
        count: n, score: Math.min(20, score),
        relativeVolume1m: m1 > 0 ? current[0] / m1 : null,
        relativeVolume5m: m5 > 0 ? current[1] / m5 : null,
        relativeVolume15m: m15 > 0 ? current[2] / m15 : null,
        signals,
      };
    }
  }
  return combined;
}

export async function getBaselineSummary() {
  // Scan the hash in small pages and aggregate in Node. A single Lua HGETALL
  // plus cjson.decode of ~165k samples exceeded Upstash's script time budget.
  let cursor = "0";
  let symbols = 0;
  let samples = 0;
  let readySymbols = 0;
  let minSamplesPerSymbol = Number.POSITIVE_INFINITY;
  let maxSamplesPerSymbol = 0;
  let oldest: number | null = null;
  let newest: number | null = null;
  do {
    const [nextCursor, entries] = await redis.hscan(KEY, cursor, { count: 25 });
    cursor = String(nextCursor);
    for (let index = 0; index + 1 < entries.length; index += 2) {
      const raw = entries[index + 1];
      const rows: unknown[] = typeof raw === "string" ? JSON.parse(raw) as unknown[] : Array.isArray(raw) ? raw : [];
      if (!Array.isArray(rows)) continue;
      const count = rows.length;
      symbols += 1;
      samples += count;
      if (count >= 24) readySymbols += 1;
      minSamplesPerSymbol = Math.min(minSamplesPerSymbol, count);
      maxSamplesPerSymbol = Math.max(maxSamplesPerSymbol, count);
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const timestamp = Number(row[0]);
        if (!Number.isFinite(timestamp)) continue;
        oldest = oldest === null ? timestamp : Math.min(oldest, timestamp);
        newest = newest === null ? timestamp : Math.max(newest, timestamp);
      }
    }
  } while (cursor !== "0");
  return {
    symbols, samples, readySymbols,
    minSamplesPerSymbol: Number.isFinite(minSamplesPerSymbol) ? minSamplesPerSymbol : 0,
    maxSamplesPerSymbol,
    oldestSampleAt: oldest === null ? null : new Date(oldest).toISOString(),
    newestSampleAt: newest === null ? null : new Date(newest).toISOString(),
  };
}

const LATEST_KEY = "coins:scanner:latest:v1";
const EVENTS_KEY = "coins:scanner:events:v1";
const EVALUATION_KEY = "coins:scanner:evaluation:v1";
const PENDING_KEY = "coins:scanner:pending:v1";
const EVENT_TTL_SECONDS = 35 * 24 * 60 * 60;
const SAVE_EVENTS_SCRIPT = `
local latestKey = KEYS[1]
local eventsKey = KEYS[2]
local evaluationKey = KEYS[3]
local pendingKey = KEYS[4]
local now = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local count = tonumber(ARGV[3])
local pos = 4
local written = 0
for i = 1, count do
  local symbol = ARGV[pos]
  local incoming = cjson.decode(ARGV[pos + 1])
  local raw = redis.call("HGET", latestKey, symbol)
  local old = raw and cjson.decode(raw) or nil
  local firstSeen = now
  local sameEpisode = old and tonumber(old.lastSeenMs or 0) >= now - 1800000
  if sameEpisode then firstSeen = tonumber(old.firstSeenMs or now) end
  local scoreDelta = old and math.abs(tonumber(incoming.score or 0) - tonumber(old.lastEventScore or old.score or 0)) or 0
  local oldEventPrice = old and tonumber(old.lastEventPrice or old.price or 0) or 0
  local newPrice = tonumber(incoming.price or 0)
  local priceDeltaPct = oldEventPrice > 0 and math.abs(newPrice / oldEventPrice - 1) * 100 or 0
  local shouldLog = not sameEpisode or old.lastEventStage ~= incoming.stage or scoreDelta >= 8 or priceDeltaPct >= 1
  incoming.firstSeenMs = firstSeen
  incoming.lastSeenMs = now
  incoming.lastEventMs = (shouldLog and now or (old and tonumber(old.lastEventMs or now) or now))
  incoming.lastEventScore = shouldLog and tonumber(incoming.score or 0) or (old and tonumber(old.lastEventScore or old.score or 0) or tonumber(incoming.score or 0))
  incoming.lastEventPrice = shouldLog and newPrice or (old and tonumber(old.lastEventPrice or old.price or 0) or newPrice)
  incoming.lastEventStage = shouldLog and incoming.stage or (old and old.lastEventStage or incoming.stage)
  local pendingEvents = old and old.pendingEvents or {}
  if shouldLog then
    local eventId = symbol .. ":" .. tostring(now)
    table.insert(pendingEvents, eventId)
    redis.call("SADD", pendingKey, symbol)
    redis.call("HSET", evaluationKey, eventId, cjson.encode({
      symbol = symbol, detectedAt = now, detectedPrice = newPrice,
      score = tonumber(incoming.score or 0), stage = incoming.stage
    }))
  end
  incoming.pendingEvents = pendingEvents
  redis.call("HSET", latestKey, symbol, cjson.encode(incoming))
  if shouldLog then
    local event = {}
    for k, v in pairs(incoming) do event[k] = v end
    event.eventAt = now
    event.firstSeenAt = firstSeen
    event.lastSeenAt = now
    redis.call("ZADD", eventsKey, now, cjson.encode(event))
    written = written + 1
  end
  pos = pos + 2
end
-- Update outcome measurements using the full market price snapshot, not only
-- coins that remain candidates. This avoids survivorship bias from vanished signals.
local priceCount = tonumber(ARGV[pos] or 0)
pos = pos + 1
local horizons = {
  {"m15", 900000}, {"m30", 1800000}, {"h1", 3600000}, {"h3", 10800000}
}
for i = 1, priceCount do
  local symbol = ARGV[pos]
  local price = tonumber(ARGV[pos + 1] or 0)
  pos = pos + 2
  local rawLatest = redis.call("HGET", latestKey, symbol)
  if rawLatest and price > 0 then
    local latest = cjson.decode(rawLatest)
    local pending = latest.pendingEvents or {}
    local remaining = {}
    for _, eventId in ipairs(pending) do
      local rawEvaluation = redis.call("HGET", evaluationKey, eventId)
      if rawEvaluation then
        local evaluation = cjson.decode(rawEvaluation)
        local detectedAt = tonumber(evaluation.detectedAt or 0)
        local detectedPrice = tonumber(evaluation.detectedPrice or 0)
        local complete = true
        if detectedAt > 0 and detectedPrice > 0 then
          for _, horizon in ipairs(horizons) do
            local label = horizon[1]
            if now - detectedAt >= horizon[2] and evaluation[label] == nil then
              local change = (price / detectedPrice - 1) * 100
              evaluation[label] = change
              redis.call("HINCRBY", evaluationKey, label .. "_count", 1)
              if change > 0 then redis.call("HINCRBY", evaluationKey, label .. "_positive", 1) end
              redis.call("HINCRBYFLOAT", evaluationKey, label .. "_sum", change)
            end
            if evaluation[label] == nil then complete = false end
          end
          redis.call("HSET", evaluationKey, eventId, cjson.encode(evaluation))
          if not complete then table.insert(remaining, eventId) end
        end
      end
    end
    latest.pendingEvents = remaining
    redis.call("HSET", latestKey, symbol, cjson.encode(latest))
    if #remaining == 0 then redis.call("SREM", pendingKey, symbol) end
  end
end
redis.call("EXPIRE", latestKey, ttl)
redis.call("EXPIRE", eventsKey, ttl)
redis.call("EXPIRE", evaluationKey, ttl)
redis.call("EXPIRE", pendingKey, ttl)
return written
`;

export type ScannerPriceSnapshot = { symbol: string; price: number };
export async function saveScannerEvents(events: ScannerEventInput[], checkedAt: string, prices: ScannerPriceSnapshot[] = []) {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now)) throw new Error("Invalid scanner event timestamp");
  const valid = events.filter(event => /^[A-Z0-9]{2,30}USDT$/.test(event.symbol));
  const snapshots = prices.filter(item => /^[A-Z0-9]{2,30}USDT$/.test(item.symbol) && Number.isFinite(item.price) && item.price > 0);
  const args: (string | number)[] = [now, EVENT_TTL_SECONDS, valid.length];
  for (const event of valid) args.push(event.symbol, JSON.stringify(event));
  // Only symbols with unfinished outcome measurements need a fresh price.
  // Avoid touching every scanned market on every collection cycle.
  const pendingSymbols = await redis.smembers<string[]>(PENDING_KEY);
  const priceBySymbol = new Map(snapshots.map(item => [item.symbol, item.price]));
  const pendingPrices = (pendingSymbols ?? [])
    .filter(symbol => priceBySymbol.has(symbol))
    .map(symbol => ({ symbol, price: priceBySymbol.get(symbol)! }));
  args.push(pendingPrices.length);
  for (const item of pendingPrices) args.push(item.symbol, item.price);
  if (!valid.length && !pendingPrices.length) return { observed: 0, eventsWritten: 0, pricesUpdated: 0 };
  const written = await redis.eval(SAVE_EVENTS_SCRIPT, [LATEST_KEY, EVENTS_KEY, EVALUATION_KEY, PENDING_KEY], args);
  return { observed: valid.length, eventsWritten: Number(written ?? 0), pricesUpdated: pendingPrices.length };
}

export type ScannerEvaluationSummary = Record<"m15" | "m30" | "h1" | "h3", { samples: number; positive: number; winRate: number | null; averageReturn: number | null }>;
export async function getScannerEvaluationSummary(): Promise<ScannerEvaluationSummary> {
  const script = `
    local key = KEYS[1]
    local result = {}
    for _, label in ipairs({"m15", "m30", "h1", "h3"}) do
      result[label] = {
        samples = tonumber(redis.call("HGET", key, label .. "_count") or 0),
        positive = tonumber(redis.call("HGET", key, label .. "_positive") or 0),
        sum = tonumber(redis.call("HGET", key, label .. "_sum") or 0)
      }
    end
    return cjson.encode(result)
  `;
  const raw: unknown = await redis.eval(script, [EVALUATION_KEY], []);
  const data = decodeRedisResult<Record<string, { samples: number; positive: number; sum: number }>>(raw) ?? {};
  const result = {} as ScannerEvaluationSummary;
  for (const label of ["m15", "m30", "h1", "h3"] as const) {
    const item = data[label] ?? { samples: 0, positive: 0, sum: 0 };
    result[label] = {
      samples: item.samples,
      positive: item.positive,
      winRate: item.samples ? item.positive / item.samples * 100 : null,
      averageReturn: item.samples ? item.sum / item.samples : null,
    };
  }
  return result;
}

export async function getScannerEvents(limit = 100): Promise<ScannerEvent[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const script = `local rows = redis.call("ZREVRANGE", KEYS[1], 0, tonumber(ARGV[1]) - 1); return cjson.encode(rows)`;
  const raw: unknown = await redis.eval(script, [EVENTS_KEY], [safeLimit]);
  const decoded: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  const rows = Array.isArray(decoded) ? decoded : [];
  return rows.map((row: unknown) => {
    const item = typeof row === "string" ? JSON.parse(row) : row as Record<string, unknown>;
    return { ...item, eventAt: new Date(Number(item.eventAt)).toISOString(), firstSeenAt: new Date(Number(item.firstSeenAt)).toISOString(), lastSeenAt: new Date(Number(item.lastSeenAt)).toISOString() } as ScannerEvent;
  });
}
