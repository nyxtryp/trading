import { get, put } from "@vercel/blob";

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

export type AppData = {
  settings: AppSettings | null;
  trades: ClosedTrade[];
};

const DATA_PATH = "trading-180-days/state.json";

export async function readAppData(): Promise<AppData> {
  const blob = await get(DATA_PATH, { access: "private" });
  if (!blob) return { settings: null, trades: [] };
  const raw = await new Response(blob.stream).text();
  const parsed = JSON.parse(raw) as Partial<AppData>;
  return {
    settings: parsed.settings ?? null,
    trades: Array.isArray(parsed.trades) ? parsed.trades : [],
  };
}

export async function writeAppData(data: AppData): Promise<void> {
  await put(DATA_PATH, JSON.stringify(data), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}