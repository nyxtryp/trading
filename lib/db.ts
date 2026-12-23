import { get, list, put } from "@vercel/blob";

export type AppSettings = {
  initial_capital: number;
  daily_rate: number;
  duration_days: number;
  start_date: string;
};

export type ClosedTrade = {
  id: string;
  traded_at: string;
  pnl: number;
  symbol: string | null;
  note: string | null;
};

export type ManualAdjustment = {
  id: string;
  day: number;
  amount: number;
  created_at: string;
};

export type AppData = {
  settings: AppSettings | null;
  trades: ClosedTrade[];
  adjustments: ManualAdjustment[];
};

const LEGACY_PATH = "trading-180-days/state.json";
const SETTINGS_PATH = "trading-180-days/settings.json";
const TRADES_PREFIX = "trading-180-days/trades/";
const ADJUSTMENTS_PREFIX = "trading-180-days/adjustments/";

function blobToken(): string {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN_NOT_CONFIGURED");
  return token;
}

async function readJsonBlob<T>(pathname: string): Promise<T | null> {
  const blob = await get(pathname, { access: "private", token: blobToken() });
  if (!blob) return null;
  const raw = await new Response(blob.stream).text();
  return JSON.parse(raw) as T;
}

async function listTradeBlobs(): Promise<ClosedTrade[]> {
  const found: ClosedTrade[] = [];
  let cursor: string | undefined;

  do {
    const page = await list({ prefix: TRADES_PREFIX, limit: 1000, cursor, token: blobToken() });
    for (const blob of page.blobs) {
      const trade = await readJsonBlob<ClosedTrade>(blob.pathname);
      if (trade && typeof trade.id === "string") found.push(trade);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);

  return found;
}

async function listAdjustmentBlobs(): Promise<ManualAdjustment[]> {
  const found: ManualAdjustment[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: ADJUSTMENTS_PREFIX, limit: 1000, cursor, token: blobToken() });
    for (const blob of page.blobs) {
      const item = await readJsonBlob<ManualAdjustment>(blob.pathname);
      if (item && typeof item.id === "string") found.push(item);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return found;
}

export async function readAppData(): Promise<AppData> {
  const legacy = await readJsonBlob<Partial<AppData>>(LEGACY_PATH);
  const separateSettings = await readJsonBlob<AppSettings>(SETTINGS_PATH);
  const separateTrades = await listTradeBlobs();
  const adjustments = await listAdjustmentBlobs();

  return {
    settings: separateSettings ?? legacy?.settings ?? null,
    trades: [...(Array.isArray(legacy?.trades) ? legacy.trades : []), ...separateTrades],
    adjustments,
  };
}

export async function initializeSettings(settings: AppSettings): Promise<boolean> {
  const existing = await readJsonBlob<AppSettings>(SETTINGS_PATH);
  if (existing) return false;

  try {
    // No overwrite: concurrent start requests cannot replace the first settings blob.
    await put(SETTINGS_PATH, JSON.stringify(settings), {
      access: "private",
      token: blobToken(),
      addRandomSuffix: false,
      contentType: "application/json",
    });
    return true;
  } catch (error) {
    // A competing request may have created the immutable settings blob first.
    const afterRace = await readJsonBlob<AppSettings>(SETTINGS_PATH);
    if (afterRace) return false;
    throw error;
  }
}

export async function appendTrade(trade: ClosedTrade): Promise<void> {
  // Each closed trade gets its own immutable blob, preventing read-modify-write data loss.
  await put(`${TRADES_PREFIX}${trade.id}.json`, JSON.stringify(trade), {
    access: "private",
    token: blobToken(),
    addRandomSuffix: false,
    contentType: "application/json",
  });
}

export async function appendAdjustment(adjustment: ManualAdjustment): Promise<void> {
  await put(`${ADJUSTMENTS_PREFIX}${adjustment.id}.json`, JSON.stringify(adjustment), {
    access: "private",
    addRandomSuffix: false,
    contentType: "application/json",
  });
}
