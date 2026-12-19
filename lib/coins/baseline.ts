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

const SAVE_SCRIPT = `
local key = KEYS[1]
local cutoff = tonumber(ARGV[1])
local bucket = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local count = tonumber(ARGV[4])
local pos = 5
for i = 1, count do
  local symbol = ARGV[pos]
  local row = {
    bucket,
    tonumber(ARGV[pos + 1]),
    tonumber(ARGV[pos + 2]),
    tonumber(ARGV[pos + 3]),
    tonumber(ARGV[pos + 4]),
    tonumber(ARGV[pos + 5]),
    tonumber(ARGV[pos + 6]),
    tonumber(ARGV[pos + 7])
  }
  local raw = redis.call("HGET", key, symbol)
  local rows = raw and cjson.decode(raw) or {}
  local kept = {}
  for _, old in ipairs(rows) do
    if tonumber(old[1]) >= cutoff then table.insert(kept, old) end
  end
  if #kept == 0 or tonumber(kept[#kept][1]) ~= bucket then
    table.insert(kept, row)
  end
  redis.call("HSET", key, symbol, cjson.encode(kept))
  pos = pos + 8
end
redis.call("EXPIRE", key, ttl)
return count
`;

const STATS_SCRIPT = `
local key = KEYS[1]
local cutoff = tonumber(ARGV[1])
local bucket = tonumber(ARGV[2])
local count = tonumber(ARGV[3])
local pos = 4
local result = {}
local function median(values)
  table.sort(values)
  local n = #values
  if n == 0 then return 0 end
  if n % 2 == 1 then return values[(n + 1) / 2] end
  return (values[n / 2] + values[n / 2 + 1]) / 2
end
for i = 1, count do
  local symbol = ARGV[pos]
  local current = {
    tonumber(ARGV[pos + 1]),
    tonumber(ARGV[pos + 2]),
    tonumber(ARGV[pos + 3]),
    tonumber(ARGV[pos + 4]),
    tonumber(ARGV[pos + 5]),
    tonumber(ARGV[pos + 6]),
    tonumber(ARGV[pos + 7])
  }
  local raw = redis.call("HGET", key, symbol)
  local rows = raw and cjson.decode(raw) or {}
  local columns = {{}, {}, {}, {}, {}, {}}
  for _, row in ipairs(rows) do
    if tonumber(row[1]) >= cutoff and tonumber(row[1]) < bucket then
      for col = 1, 4 do table.insert(columns[col], tonumber(row[col + 1])) end
      if tonumber(row[6]) >= 0 then table.insert(columns[5], tonumber(row[6])) end
      table.insert(columns[6], tonumber(row[7]))
    end
  end
  local n = #columns[1]
  local m1 = median(columns[1])
  local m5 = median(columns[2])
  local m15 = median(columns[3])
  local sustained = median(columns[4])
  local oi = median(columns[5])
  local buy = median(columns[6])
  local r1 = m1 > 0 and current[1] / m1 or cjson.null
  local r5 = m5 > 0 and current[2] / m5 or cjson.null
  local r15 = m15 > 0 and current[3] / m15 or cjson.null
  local score = 0
  local signals = {}
  if n >= 24 then
    if m1 > 0 and current[1] / m1 >= 2.2 and current[1] >= 1.5 then
      score = score + 4
      table.insert(signals, string.format("Объём 1m в %.1f× выше собственной нормы за %d замеров", current[1] / m1, n))
    end
    if m5 > 0 and current[2] / m5 >= 2 and current[2] >= 1.4 then
      score = score + 5
      table.insert(signals, string.format("Объём 5m в %.1f× выше собственной нормы", current[2] / m5))
    end
    if m15 > 0 and current[3] / m15 >= 1.8 and current[3] >= 1.3 then
      score = score + 4
      table.insert(signals, string.format("Объём 15m в %.1f× выше собственной нормы", current[3] / m15))
    end
    if sustained > 0 and current[4] >= sustained * 1.8 and current[4] >= 1.2 then
      score = score + 4
      table.insert(signals, "Устойчивый разгон объёма необычен для этой монеты")
    end
    if current[5] >= math.max(0.8, oi + 0.5) and current[7] > 0 then
      score = score + 3
      table.insert(signals, "Приток OI сильнее собственной 7-дневной нормы при росте цены")
    end
    if current[6] >= math.max(0.56, buy + 0.04) then
      score = score + 3
      table.insert(signals, "Покупательская активность выше собственной нормы")
    end
  end
  result[symbol] = {
    count = n,
    score = math.min(20, score),
    relativeVolume1m = r1,
    relativeVolume5m = r5,
    relativeVolume15m = r15,
    signals = signals
  }
  pos = pos + 8
end
return cjson.encode(result)
`;

export async function saveBaselineSamples(samples: BaselineSample[], checkedAt: string) {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now) || !samples.length) throw new Error("No valid baseline samples to save");
  const bucket = Math.floor(now / INTERVAL_MS) * INTERVAL_MS;
  const cutoff = now - WINDOW_MS;
  const args: (string | number)[] = [cutoff, bucket, TTL_SECONDS, 0];
  for (const sample of samples) {
    if (!/^[A-Z0-9]{2,30}USDT$/.test(sample.symbol)) continue;
    args.push(
      sample.symbol,
      Number(sample.volume1m.toFixed(3)),
      Number(sample.volume5m.toFixed(3)),
      Number(sample.volume15m.toFixed(3)),
      Number(sample.sustainedVolume.toFixed(3)),
      sample.oiChange1h === null ? -999 : Number(sample.oiChange1h.toFixed(3)),
      Number(sample.takerBuyRatio.toFixed(4)),
      Number(sample.change1h.toFixed(3)),
    );
  }
  const count = (args.length - 4) / 8;
  args[3] = count;
  if (!count) throw new Error("No valid symbols in baseline sample");
  // Keep each Lua execution small. The previous single script decoded and rewrote
  // hundreds of 7-day arrays in one Redis invocation and regularly hit Upstash's
  // script execution limit.
  const rows = args.slice(4);
  const batchSize = 20;
  for (let offset = 0; offset < rows.length; offset += batchSize * 8) {
    const batch = rows.slice(offset, offset + batchSize * 8);
    await redis.eval(SAVE_SCRIPT, [KEY], [cutoff, bucket, TTL_SECONDS, batch.length / 8, ...batch]);
  }
  return { symbols: count, batches: Math.ceil(count / batchSize), bucket: new Date(bucket).toISOString() };
}

export async function calculateBaselineStats(samples: BaselineSample[], checkedAt: string): Promise<Record<string, BaselineStats>> {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now)) throw new Error("Invalid checkedAt");
  const bucket = Math.floor(now / INTERVAL_MS) * INTERVAL_MS;
  const cutoff = now - WINDOW_MS;
  const args: (string | number)[] = [cutoff, bucket, 0];
  for (const sample of samples) {
    if (!/^[A-Z0-9]{2,30}USDT$/.test(sample.symbol)) continue;
    args.push(
      sample.symbol,
      Number(sample.volume1m.toFixed(3)),
      Number(sample.volume5m.toFixed(3)),
      Number(sample.volume15m.toFixed(3)),
      Number(sample.sustainedVolume.toFixed(3)),
      sample.oiChange1h === null ? -999 : Number(sample.oiChange1h.toFixed(3)),
      Number(sample.takerBuyRatio.toFixed(4)),
      Number(sample.change1h.toFixed(3)),
    );
  }
  const count = (args.length - 3) / 8;
  if (!count) return {};
  const rows = args.slice(3);
  const combined: Record<string, BaselineStats> = {};
  const batchSize = 20;
  for (let offset = 0; offset < rows.length; offset += batchSize * 8) {
    const batch = rows.slice(offset, offset + batchSize * 8);
    const rawResult: unknown = await redis.eval(STATS_SCRIPT, [KEY], [cutoff, bucket, batch.length / 8, ...batch]);
    Object.assign(combined, decodeRedisResult<Record<string, BaselineStats>>(rawResult) ?? {});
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
const EVENT_TTL_SECONDS = 35 * 24 * 60 * 60;
const SAVE_EVENTS_SCRIPT = `
local latestKey = KEYS[1]
local eventsKey = KEYS[2]
local evaluationKey = KEYS[3]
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
  -- Finalize the previous signal before a material change starts a new event.
  if old and tonumber(old.lastEventMs or 0) > 0 and oldEventPrice > 0 then
    local oldAt = tonumber(old.lastEventMs)
    local oldId = symbol .. ":" .. tostring(oldAt)
    local rawOldEvaluation = redis.call("HGET", evaluationKey, oldId)
    if rawOldEvaluation then
      local oldEvaluation = cjson.decode(rawOldEvaluation)
      for _, horizon in ipairs({{"m15", 900000}, {"m30", 1800000}, {"h1", 3600000}, {"h3", 10800000}}) do
        local label = horizon[1]
        if now - oldAt >= horizon[2] and oldEvaluation[label] == nil then
          local change = (newPrice / oldEventPrice - 1) * 100
          oldEvaluation[label] = change
          redis.call("HINCRBY", evaluationKey, label .. "_count", 1)
          if change > 0 then redis.call("HINCRBY", evaluationKey, label .. "_positive", 1) end
          redis.call("HINCRBYFLOAT", evaluationKey, label .. "_sum", change)
        end
      end
      redis.call("HSET", evaluationKey, oldId, cjson.encode(oldEvaluation))
    end
  end
  local priceDeltaPct = oldEventPrice > 0 and math.abs(newPrice / oldEventPrice - 1) * 100 or 0
  local shouldLog = not sameEpisode or old.lastEventStage ~= incoming.stage or scoreDelta >= 8 or priceDeltaPct >= 1
  incoming.firstSeenMs = firstSeen
  incoming.lastSeenMs = now
  incoming.lastEventMs = (shouldLog and now or (old and tonumber(old.lastEventMs or now) or now))
  incoming.lastEventScore = shouldLog and tonumber(incoming.score or 0) or (old and tonumber(old.lastEventScore or old.score or 0) or tonumber(incoming.score or 0))
  incoming.lastEventPrice = shouldLog and newPrice or (old and tonumber(old.lastEventPrice or old.price or 0) or newPrice)
  incoming.lastEventStage = shouldLog and incoming.stage or (old and old.lastEventStage or incoming.stage)
  if shouldLog then
    incoming.evaluation = {}
    redis.call("HSET", evaluationKey, symbol .. ":" .. tostring(now), cjson.encode({
      symbol = symbol, detectedAt = now, detectedPrice = newPrice,
      score = tonumber(incoming.score or 0), stage = incoming.stage
    }))
  else
    incoming.evaluation = old and old.evaluation or {}
  end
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
    local detectedAt = tonumber(latest.lastEventMs or 0)
    local detectedPrice = tonumber(latest.lastEventPrice or latest.price or 0)
    if detectedAt > 0 and detectedPrice > 0 then
      local eventId = symbol .. ":" .. tostring(detectedAt)
      local rawEvaluation = redis.call("HGET", evaluationKey, eventId)
      if rawEvaluation then
        local evaluation = cjson.decode(rawEvaluation)
        for _, horizon in ipairs(horizons) do
          local label = horizon[1]
          if now - detectedAt >= horizon[2] and evaluation[label] == nil then
            local change = (price / detectedPrice - 1) * 100
            evaluation[label] = change
            redis.call("HINCRBY", evaluationKey, label .. "_count", 1)
            if change > 0 then redis.call("HINCRBY", evaluationKey, label .. "_positive", 1) end
            redis.call("HINCRBYFLOAT", evaluationKey, label .. "_sum", change)
          end
        end
        redis.call("HSET", evaluationKey, eventId, cjson.encode(evaluation))
      end
    end
  end
end
redis.call("EXPIRE", latestKey, ttl)
redis.call("EXPIRE", eventsKey, ttl)
redis.call("EXPIRE", evaluationKey, ttl)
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
  args.push(snapshots.length);
  for (const item of snapshots) args.push(item.symbol, item.price);
  if (!valid.length && !snapshots.length) return { observed: 0, eventsWritten: 0, pricesUpdated: 0 };
  const written = await redis.eval(SAVE_EVENTS_SCRIPT, [LATEST_KEY, EVENTS_KEY, EVALUATION_KEY], args);
  return { observed: valid.length, eventsWritten: Number(written ?? 0), pricesUpdated: snapshots.length };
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
