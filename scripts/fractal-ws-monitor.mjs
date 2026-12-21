const SCAN_URL = "https://www.aicfa.ru/api/telegram/scan";
const RUN_FOR_MS = 4 * 60 * 60 * 1000 + 50 * 60 * 1000;
const POLL_MS = 1_000;
const startedAt = Date.now();
const lastRun = new Map();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function dueTimeframes(now) {
  const d = new Date(now);
  const minute = d.getUTCMinutes();
  const hour = d.getUTCHours();
  const due = [];
  if (minute % 5 === 0) due.push("5m");
  if (minute % 15 === 0) due.push("15m");
  if (minute === 0) due.push("1h");
  if (minute === 0 && hour % 4 === 0) due.push("4h");
  if (minute === 0 && hour === 0) due.push("1d");
  return due.map(timeframe => {
    const key = timeframe === "1d" ? d.toISOString().slice(0, 10)
      : timeframe === "4h" ? d.toISOString().slice(0, 13) + "-" + Math.floor(hour / 4)
      : timeframe === "1h" ? d.toISOString().slice(0, 13)
      : timeframe === "15m" ? d.toISOString().slice(0, 15) + "-" + Math.floor(minute / 15)
      : timeframe === "5m" ? d.toISOString().slice(0, 15) + "-" + Math.floor(minute / 5)
      : d.toISOString().slice(0, 15) + "-" + Math.floor(minute / 5);
    return { timeframe, key };
  }).filter(item => lastRun.get(item.timeframe) !== item.key);
}

async function scan(timeframe) {
  const response = await fetch(SCAN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ timeframe }),
    signal: AbortSignal.timeout(65000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Vercel HTTP ${response.status}: ${body.slice(0, 600)}`);
  let result;
  try { result = JSON.parse(body); } catch { result = { response: body.slice(0, 300) }; }
  if (result.skipped) throw new Error("Unexpected skipped scan: " + result.skipped);
  console.log(new Date().toISOString(), timeframe, JSON.stringify({
    ok: result.ok, scannedSymbols: result.scannedSymbols,
    freshSignals: result.freshSignals, messagesSent: result.messagesSent,
    failedMessages: result.failedMessages, errors: result.errors,
  }));
}

async function main() {
  console.log("AICFA fast polling monitor started. Binance requests are made from Vercel, not GitHub.");
  while (Date.now() - startedAt < RUN_FOR_MS) {
    const loopStartedAt = Date.now();
    const due = dueTimeframes(Date.now());
    await Promise.all(due.map(async item => {
      try {
        await scan(item.timeframe);
        lastRun.set(item.timeframe, item.key);
      } catch (error) {
        console.error(new Date().toISOString(), item.timeframe, "scan failed:", String(error));
      }
    }));
    // Keep a fixed start-to-start cadence instead of adding scan duration
    // to the ten-second polling interval.
    await sleep(Math.max(0, POLL_MS - (Date.now() - loopStartedAt)));
  }
  console.log("Polling window finished; the next scheduled GitHub run will continue monitoring.");
}

main().catch(error => {
  console.error("Fatal monitor error:", error);
  process.exitCode = 1;
});
