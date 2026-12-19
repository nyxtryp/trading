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
  const script = `
    local key = KEYS[1]
    local rows = redis.call("HGETALL", key)
    local symbols = math.floor(#rows / 2)
    local total = 0
    local ready = 0
    local minCount = nil
    local maxCount = 0
    local oldest = nil
    local newest = nil
    for i = 2, #rows, 2 do
      local samples = cjson.decode(rows[i])
      local n = #samples
      total = total + n
      if n >= 24 then ready = ready + 1 end
      if minCount == nil or n < minCount then minCount = n end
      if n > maxCount then maxCount = n end
      for _, sample in ipairs(samples) do
        local ts = tonumber(sample[1])
        if oldest == nil or ts < oldest then oldest = ts end
        if newest == nil or ts > newest then newest = ts end
      end
    end
    return cjson.encode({
      symbols = symbols,
      samples = total,
      readySymbols = ready,
      minSamplesPerSymbol = minCount or 0,
      maxSamplesPerSymbol = maxCount,
      oldestSampleAt = oldest,
      newestSampleAt = newest
    })
  `;
  const result: unknown = await redis.eval(script, [KEY], []);
  const summary = decodeRedisResult<{
    symbols: number; samples: number; readySymbols: number;
    minSamplesPerSymbol: number; maxSamplesPerSymbol: number;
    oldestSampleAt: number | null; newestSampleAt: number | null;
  }>(result);
  return summary ? {
    ...summary,
    oldestSampleAt: summary.oldestSampleAt == null ? null : new Date(Number(summary.oldestSampleAt)).toISOString(),
    newestSampleAt: summary.newestSampleAt == null ? null : new Date(Number(summary.newestSampleAt)).toISOString(),
  } : { symbols: 0, samples: 0, readySymbols: 0, minSamplesPerSymbol: 0, maxSamplesPerSymbol: 0, oldestSampleAt: null, newestSampleAt: null };
}

const LATEST_KEY = "coins:scanner:latest:v1";
const EVENTS_KEY = "coins:scanner:events:v1";
const EVENT_TTL_SECONDS = 35 * 24 * 60 * 60;
const SAVE_EVENTS_SCRIPT = `
local latestKey = KEYS[1]
local eventsKey = KEYS[2]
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
redis.call("EXPIRE", latestKey, ttl)
redis.call("EXPIRE", eventsKey, ttl)
return written
`;

export async function saveScannerEvents(events: ScannerEventInput[], checkedAt: string) {
  const now = Date.parse(checkedAt);
  if (!Number.isFinite(now)) throw new Error("Invalid scanner event timestamp");
  const valid = events.filter(event => /^[A-Z0-9]{2,30}USDT$/.test(event.symbol));
  const args: (string | number)[] = [now, EVENT_TTL_SECONDS, valid.length];
  for (const event of valid) args.push(event.symbol, JSON.stringify(event));
  if (!valid.length) return { observed: 0, eventsWritten: 0 };
  const written = await redis.eval(SAVE_EVENTS_SCRIPT, [LATEST_KEY, EVENTS_KEY], args);
  return { observed: valid.length, eventsWritten: Number(written ?? 0) };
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
