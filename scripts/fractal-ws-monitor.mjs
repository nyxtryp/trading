const API = "https://fapi.binance.com";
const WS = "wss://fstream.binance.com/ws";
const SCAN_URL = "https://www.aicfa.ru/api/telegram/scan";
const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"];
const EXCLUDED = new Set(["PAXGUSDT","XAUTUSDT","USDCUSDT","FDUSDUSDT","TUSDUSDT","USDPUSDT","DAIUSDT","USDEUSDT","USDSUSDT","USTCUSDT"]);
const RUN_FOR_MS = 4 * 60 * 60 * 1000 + 50 * 60 * 1000;
const startedAt = Date.now();
const barsByStream = new Map();
const lastClosedByStream = new Map();
const triggered = new Set();
let socket;
let stopping = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const num = value => Number(value);

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Binance HTTP ${response.status}: ${url}`);
  return response.json();
}

async function getUniverse() {
  const [exchange, tickers] = await Promise.all([
    getJson(API + "/fapi/v1/exchangeInfo"),
    getJson(API + "/fapi/v1/ticker/24hr"),
  ]);
  const allowed = new Set(exchange.symbols
    .filter(s => s.quoteAsset === "USDT" && s.contractType === "PERPETUAL" && s.status === "TRADING")
    .map(s => s.symbol));
  return tickers
    .filter(t => allowed.has(t.symbol) && !EXCLUDED.has(t.symbol) && num(t.quoteVolume) >= 100000)
    .sort((a, b) => num(b.quoteVolume) - num(a.quoteVolume))
    .slice(0, 100)
    .map(t => t.symbol);
}

function normalizeKline(k) {
  return {
    t: num(k[0]), o: num(k[1]), h: num(k[2]), l: num(k[3]),
    c: num(k[4]), T: num(k[6]),
  };
}

async function warmup(symbols) {
  const jobs = [];
  for (const symbol of symbols) for (const tf of TIMEFRAMES) jobs.push({ symbol, tf });
  let cursor = 0;
  await Promise.all(Array.from({ length: 20 }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      try {
        const data = await getJson(API + `/fapi/v1/klines?symbol=${job.symbol}&interval=${job.tf}&limit=2`);
        barsByStream.set(job.symbol + "|" + job.tf, data.map(normalizeKline));
        if (data.length) lastClosedByStream.set(job.symbol + "|" + job.tf, num(data[data.length - 1][0]));
      } catch (error) {
        console.error("Warmup failed", job.symbol, job.tf, String(error));
      }
    }
  }));
  console.log(`Warmup complete: ${jobs.length} symbol/timeframe pairs`);
}

function hasConfirmedCandidate(left, pivot, right) {
  const range = pivot.h - pivot.l;
  if (!(range > 0)) return false;
  const upperWick = (pivot.h - Math.max(pivot.o, pivot.c)) / range;
  const lowerWick = (Math.min(pivot.o, pivot.c) - pivot.l) / range;
  const low = pivot.l < left.l && pivot.l < right.l &&
    pivot.c > pivot.o && right.c > right.o && lowerWick >= 0.35;
  const high = pivot.h > left.h && pivot.h > right.h &&
    pivot.c < pivot.o && right.c < right.o && upperWick >= 0.35;
  return low || high;
}

async function notifyCandidate(symbol, timeframe, rightOpenTime) {
  const key = [symbol, timeframe, rightOpenTime].join("_");
  if (triggered.has(key)) return;
  triggered.add(key);
  try {
    const response = await fetch(SCAN_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ symbol, timeframe }),
      signal: AbortSignal.timeout(65000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`Vercel HTTP ${response.status}: ${body.slice(0, 500)}`);
    console.log("Candidate checked", symbol, timeframe, body.slice(0, 800));
  } catch (error) {
    console.error("Candidate check failed", symbol, timeframe, String(error));
  }
}

function handleMessage(raw) {
  let message;
  try { message = JSON.parse(raw); } catch { return; }
  const data = message.data ?? message;
  const k = data.k;
  if (!k || !k.x) return;
  const symbol = data.s || k.s;
  const timeframe = k.i;
  if (!symbol || !TIMEFRAMES.includes(timeframe)) return;
  const streamKey = symbol + "|" + timeframe;
  const openTime = num(k.t);
  if (lastClosedByStream.get(streamKey) === openTime) return;
  lastClosedByStream.set(streamKey, openTime);

  const bar = { t: openTime, o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c), T: num(k.T) };
  const bars = barsByStream.get(streamKey) ?? [];
  bars.push(bar);
  while (bars.length > 3) bars.shift();
  barsByStream.set(streamKey, bars);
  if (bars.length === 3 && hasConfirmedCandidate(bars[0], bars[1], bars[2])) {
    void notifyCandidate(symbol, timeframe, openTime);
  }
}

async function connect(symbols) {
  return new Promise((resolve, reject) => {
    socket = new WebSocket(WS);
    let settled = false;
    socket.addEventListener("open", () => {
      console.log("Binance WebSocket connected; subscribing", symbols.length * TIMEFRAMES.length, "streams");
      const streams = [];
      for (const symbol of symbols) for (const tf of TIMEFRAMES) streams.push(`${symbol.toLowerCase()}@kline_${tf}`);
      for (let i = 0; i < streams.length; i += 100) {
        socket.send(JSON.stringify({ method: "SUBSCRIBE", params: streams.slice(i, i + 100), id: i / 100 + 1 }));
      }
      if (!settled) { settled = true; resolve(); }
    });
    socket.addEventListener("message", event => handleMessage(event.data));
    socket.addEventListener("error", event => {
      console.error("Binance WebSocket error", String(event.message ?? "socket error"));
      if (!settled) { settled = true; reject(new Error("WebSocket connection failed")); }
    });
    socket.addEventListener("close", event => {
      console.log("Binance WebSocket closed", event.code, event.reason);
      if (!settled) { settled = true; reject(new Error("WebSocket closed during connect")); }
    });
  });
}

async function main() {
  const symbols = await getUniverse();
  console.log("Monitoring", symbols.length, "USDT perpetuals on", TIMEFRAMES.join(", "));
  await warmup(symbols);
  while (!stopping && Date.now() - startedAt < RUN_FOR_MS) {
    try {
      await connect(symbols);
      while (!stopping && socket && socket.readyState === WebSocket.OPEN && Date.now() - startedAt < RUN_FOR_MS) {
        await sleep(1000);
      }
    } catch (error) {
      console.error("WebSocket reconnect:", String(error));
    }
    try { socket?.close(); } catch {}
    if (!stopping && Date.now() - startedAt < RUN_FOR_MS) {
      await sleep(3000);
      await warmup(symbols);
    }
  }
  try { socket?.close(); } catch {}
  console.log("Monitor window finished; scheduled workflow will start the next window.");
}

process.on("SIGTERM", () => { stopping = true; try { socket?.close(); } catch {} });
process.on("SIGINT", () => { stopping = true; try { socket?.close(); } catch {} });
main().catch(error => { console.error(error); process.exitCode = 1; });
